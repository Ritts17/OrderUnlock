// Replays the live engine over historical 5-minute bars, one stock at a time, and labels each
// plan it would have triggered. Entry = next bar's open. If a bar touches stop and target, it is a loss.
import { analyze } from '../engine.js';
import { buildPlan } from '../plans.js';
import { dailyContext, measure, priorVector, signalVector, istDay, istMinute } from './features.js';
import { COST, STOP_ATR } from './model.js';

export const SQUARE_OFF = 915; // 15:15 IST

// Half at 1.5R (stop then moves to entry), rest at 3R or 15:15. Returns net % after costs.
export function tradeOutcome({ entry, dir, risk, bars, t1 = 1.5, t2 = 3, cost = COST }) {
  let half = false, stop = -1, r = null;
  for (const b of bars) {
    const worst = (((dir > 0 ? b.l : b.h) - entry) * dir) / risk, best = (((dir > 0 ? b.h : b.l) - entry) * dir) / risk;
    if (worst <= stop) { r = half ? t1 / 2 : -1; break; }
    if (!half && best >= t1) { half = true; stop = 0; }
    if (half && best >= t2) { r = (t1 + t2) / 2; break; }
  }
  if (r == null) { const last = ((bars.at(-1).c - entry) * dir) / risk; r = half ? t1 / 2 + last / 2 : last; }
  return { r, net: r * (risk / entry) * 100 - cost };
}

export const session = (candles) => candles.filter((k) => istMinute(k.t) >= 555 && istMinute(k.t) < 930);
export function groupDays(candles) {
  const m = new Map();
  for (const k of candles) { const d = istDay(k.t); if (!m.has(d)) m.set(d, []); m.get(d).push(k); }
  return m;
}

// market.get(t) -> { nifty: { chg, fromOpen }, sector: { name: avgChg } } for the bar starting at t
export function replayStock({ sym, sector, candles, daily, market, days }) {
  const byDay = groupDays(session(candles)), all = [...byDay.keys()], out = [];
  for (const d of days) {
    const di = all.indexOf(d), bars = byDay.get(d);
    if (di < 4 || !bars || bars.length < 40) continue;
    const ctx = dailyContext(daily, d); if (!ctx) continue;
    const history = all.slice(di - 4, di).flatMap((x) => byDay.get(x)), prevClose = history.at(-1).c, seen = new Set();
    for (let j = 3; j < bars.length - 3; j++) {
      const k = bars[j], minute = istMinute(k.t) + 5; if (minute > 870) break;
      const mk = market.get(k.t); if (!mk) continue;
      const window = history.concat(bars.slice(0, j + 1)), quote = { price: k.c, prevClose };
      const a = analyze(sym, window, quote, null); if (!a) continue;
      const plan = buildPlan(a, window, quote, null, k.t + 299, sector, mk.sector[sector] ?? 0)?.plan;
      if (!plan || plan.state !== 'TRIGGERED' || plan.conf < 42 || seen.has(plan.setup)) continue;
      seen.add(plan.setup);
      const dir = plan.side === 'BUY' ? 1 : -1, entry = bars[j + 1].o;
      const future = bars.slice(j + 1).filter((b) => istMinute(b.t) < SQUARE_OFF); if (future.length < 2) continue;
      const m = measure({ candles: window, prevClose, price: k.c, daily: ctx, nifty: mk.nifty, dir }); if (!m) continue;
      out.push({
        day: d, t: k.t, sym, setup: plan.setup, conf: plan.conf,
        px: priorVector(m).map((v) => +v.toFixed(4)), sx: signalVector(m, { analysis: a, plan, atr: ctx.atr, minute: minute - 555 }).map((v) => +v.toFixed(4)),
        net: +tradeOutcome({ entry, dir, risk: ctx.atr * STOP_ATR, bars: future }).net.toFixed(4),
        old: oldScore(a, plan, mk.sector[sector] ?? 0) ? +tradeOutcome({ entry, dir, risk: Math.max(Math.abs(entry - plan.stop), entry * 0.0002), bars: future }).net.toFixed(4) : null,
      });
    }
  }
  return out;
}

// The previous hand-weighted picker (its formula and last saved weights), kept only as the yardstick to beat.
const OLD_W = { 'ORB LONG': 1.04, 'ORB SHORT': 1.08, 'OB PULLBACK LONG': 1.13, 'OB PULLBACK SHORT': 1.1, 'VWAP PULLBACK LONG': 1.09, 'VWAP PULLBACK SHORT': 1.05 };
function oldScore(a, plan, sectorAvg) {
  const aligned = sectorAvg !== 0 && (plan.side === 'BUY' ? sectorAvg > 0 : sectorAvg < 0), far = Math.abs(a.dvwap);
  const s = ((plan.conf / 100) * 0.35 + (Math.min(2, a.rvol) / 2) * 0.25 + (Math.min(100, Math.abs(a.score)) / 100) * 0.1) * 100 * OLD_W[plan.setup] * (aligned ? 1.15 : 0.95) * (far > 3 ? 0.8 : 1);
  return Math.round(s) >= 65 && plan.conf >= 50 && far <= 4;
}
