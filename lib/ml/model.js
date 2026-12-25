// Smart Picks model = average of two ridge regressions that predict net % per trade:
//   prior  - trained on ~2 years of hourly NSE bars (many market regimes, coarse detail)
//   signal - trained on every plan this engine would have triggered on 5-minute bars
// The score is relative (z): how much better than a typical signal, not a promise of profit.
import { Moments, linear } from './ridge.js';

export const COST = 0.08;          // % of trade value, round trip: STT, exchange, stamp, GST, brokerage, slippage
export const STOP_ATR = 0.5;       // Smart Pick stop, in daily ATRs
export const PICK_Z = 1;           // chosen on development days before looking at the holdout
export const L2 = { prior: 3000, signal: 2000 };
export const clipNet = (v) => Math.max(-3, Math.min(4, v));

const round = (a) => a.map((v) => +v.toPrecision(7));
export function fitModel(priorM, signalM, signalPriorM) {
  const part = (fitOn, scaleOn, l2) => { const f = fitOn.fit(l2), s = scaleOn.spread(f); return { w: round(f.w), b: +f.b.toPrecision(7), mean: +s.mean.toPrecision(7), sd: +s.sd.toPrecision(7) }; };
  return { prior: part(priorM, signalPriorM, L2.prior), signal: part(signalM, signalM, L2.signal) };
}
export function scoreZ(model, px, sx) {
  const z = (m, x) => (linear(m, x) - m.mean) / m.sd;
  return (z(model.prior, px) + z(model.signal, sx)) / 2;
}
// Per-feature contribution to z, used for the "why" chips.
export function explain(model, names, px, sx, signalM) {
  const out = new Map();
  const add = (m, x, n, mu) => m.w.forEach((w, i) => { if (/×/.test(n[i])) return; out.set(n[i], (out.get(n[i]) || 0) + (w * (x[i] - mu[i])) / m.sd / 2); });
  add(model.prior, px, names.prior, signalM.priorMean); add(model.signal, sx, names.signal, signalM.signalMean);
  return [...out].sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));
}

export function summarise(trades) { // [{ day, net }]
  if (!trades.length) return { n: 0 };
  const by = new Map();
  for (const t of trades) { const a = by.get(t.day) || [0, 0]; a[0] += t.net; a[1]++; by.set(t.day, a); }
  const d = [...by.values()].map(([s, n]) => s / n), mu = d.reduce((a, b) => a + b, 0) / d.length;
  const sd = Math.sqrt(d.reduce((a, b) => a + (b - mu) ** 2, 0) / Math.max(1, d.length - 1));
  const win = trades.filter((t) => t.net > 0), gain = win.reduce((s, t) => s + t.net, 0), loss = trades.reduce((s, t) => s + Math.min(0, t.net), 0);
  return {
    n: trades.length, days: d.length, winRate: +((100 * win.length) / trades.length).toFixed(1),
    avgNet: +(trades.reduce((s, t) => s + t.net, 0) / trades.length).toFixed(3), profitFactor: loss ? +(gain / -loss).toFixed(2) : null,
    dayAvg: +mu.toFixed(3), t: d.length > 1 && sd ? +((mu / sd) * Math.sqrt(d.length)).toFixed(2) : null,
  };
}
export { Moments };
