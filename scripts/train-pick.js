// Trains and backtests the daily option pick.   npm run train:pick
// Needs DATA_DIR/ml/b5 and DATA_DIR/ml/opt (npm run history). Writes DATA_DIR/pick_model.json.
//
// Honest by design:
//  - one decision a day at a fixed time, using only what was known then (yesterday's option file, bars so far)
//  - each block of 20 sessions is scored by a model trained only on earlier sessions
//  - the rules were chosen on sessions before TEST_FROM; sessions after it only measure
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SECTOR_MAP } from '../lib/universe.js';
import { History, netReturn, O, C, V } from '../lib/ml/optsim.js';
import { orbVector, breakout, dayContext, NAMES, OR_BARS } from '../lib/ml/orb.js';
import { Moments, linear } from '../lib/ml/ridge.js';

export const RULES = { bars: 9, stopAtr: 1, reward: 2, maxDays: 2, carry: 'intact', minDays: 6, minTurnover: 0.3, l2: 4500, strong: 2, normal: 1 };
export const TEST_FROM = '2026-01-01', LABEL_STOP = 0.5, STEP = 20, WARMUP = 120, TIMES = [4, 6, 9]; // the model learns from breakouts at 09:35, 09:45 and 10:00
const mean = (a) => a.reduce((x, y) => x + y, 0) / (a.length || 1);

export function candidates(H, T, minTurnover, minDays = 6) {
  const out = [], daily = H.syms.map(() => new Map()), dl = (s, d) => { const m = daily[s]; if (!m.has(d)) m.set(d, H.ok(s, d) ? H.daily(s, d) : null); return m.get(d); };
  for (let d = 25; d < H.D; d++) {
    if (!H.ok(0, d) || !H.ok(0, d - 1) || !H.chain(d - 1)) continue; const np = H.at(0, d - 1, 74, C), no = H.at(0, d, 0, O), nc = H.at(0, d, T - 1, C), nifty = { chg: (nc / np - 1) * 100, open: (nc / no - 1) * 100, gap: (no / np - 1) * 100 }, ctx = [], sec = new Map(), all = [];
    for (let s = 1; s < H.syms.length; s++) { if (!H.ok(s, d) || !H.ok(s, d - 1)) continue; const p = []; for (let q = d - 1; q >= 0 && p.length < 25; q--) { const k = dl(s, q); if (k) p.push(k); } p.reverse(); if (p.some((k, i) => i && Math.abs(k.o / p[i - 1].c - 1) > 0.18)) continue; const c = dayContext(p); if (!c || Math.abs(H.at(s, d, 0, O) / c.pdc - 1) > 0.18) continue; ctx[s] = c; const g = (H.at(s, d, T - 1, C) / c.pdc - 1) * 100, k = SECTOR_MAP[H.syms[s]] || 'x'; all.push(g); if (!sec.has(k)) sec.set(k, []); sec.get(k).push(g); }
    if (all.length < 8) continue; const mkt = mean(all), breadth = (all.filter((x) => x > 0).length / all.length) * 2 - 1;
    for (let s = 1; s < H.syms.length; s++) {
      if (!ctx[s]) continue; const b = H.bars(s, d, T), o = breakout(b); if (!o?.dir) continue; let vb = 0, ob = 0, n = 0; for (let q = d - 1; q > d - 25 && q >= 0 && n < 14; q--) { if (!H.ok(s, q)) continue; n++; for (let k = 1; k < T; k++) { const v = H.at(s, q, k, V); vb += v; if (k < OR_BARS) ob += v; } } if (n < 10) continue;
      const e = H.at(s, d, T, O), op = H.option(s, d, o.dir, e, { minDays }); if (!op || op.turnover < minTurnover) continue; const A = ctx[s].atr;
      let u = null; for (let k = T; k < 72; k++) { const w = ((o.dir > 0 ? H.at(s, d, k, 2) : H.at(s, d, k, 1)) - e) * o.dir; if (w <= -LABEL_STOP * A) { u = -LABEL_STOP; break; } } if (u == null) u = ((H.at(s, d, 71, C) - e) * o.dir) / A; // move to 15:15 in ATRs, with a stop
      if (d + 1 < H.D && H.ok(s, d + 1) && H.sameScale(op, s, d) && H.sameScale(op, s, d + 1)) u += 0.5 * Math.max(-1.2, Math.min(3, ((H.at(s, d + 1, 71, C) - e) * o.dir) / A)); else u = null; // plus half the move by 15:15 next day
      out.push({ d, s, dir: o.dir, atr: A, op, u, x: orbVector({ bars: b, dir: o.dir, ctx: ctx[s], volBase: vb / n, orBase: ob / n, nifty, sector: mean(sec.get(SECTOR_MAP[H.syms[s]] || 'x')) - mkt, breadth, iv: op.iv, dOI: op.dOI }) });
    }
  }
  return out;
}
// Learn who beats the other breakouts of the same day; whether the whole day is good is a separate, harder question.
export function byDay(c) { const m = new Map(); for (const x of c) { if (!m.has(x.d)) m.set(x.d, []); m.get(x.d).push(x); } for (const l of m.values()) { const k = l.filter((x) => x.u != null), a = mean(k.map((x) => x.u)); for (const x of k) x.y = x.u - a; } return m; }
export function fit(list, l2) { const M = new Moments(NAMES.length); for (const x of list) if (x.y != null) M.add(x.x, x.y); const f = M.fit(l2), s = M.spread(f); return { ...f, mean: s.mean, sd: s.sd, mu: Array.from(M.sx, (v) => v / M.n) }; }
// Scores each block of days with a model fitted on earlier days only (two days are left out, because the target looks one day ahead).
export function walk(days, train, l2) { const ks = [...days.keys()].sort((a, b) => a - b); for (let i = WARMUP; i < ks.length; i += STEP) { const m = fit(train.filter((x) => x.d < ks[i] - 2), l2); for (const d of ks.slice(i, i + STEP)) for (const x of days.get(d)) x.z = (linear(m, x.x) - m.mean) / m.sd; } return ks.slice(WARMUP); }

export function summarise(t) {
  const n = t.length; if (!n) return { n: 0 }; const x = t.map((r) => r.net), w = x.filter((v) => v > 0), l = x.filter((v) => v <= 0), by = new Map(); for (const r of t) { if (!by.has(r.d)) by.set(r.d, []); by.get(r.d).push(r.net); } const q = [...by.values()].map(mean), m = mean(q), sd = Math.sqrt(mean(q.map((v) => (v - m) ** 2)));
  return { n, winRate: +((100 * w.length) / n).toFixed(1), avgNet: +(100 * mean(x)).toFixed(2), avgWin: +(100 * mean(w)).toFixed(1), avgLoss: +(100 * mean(l)).toFixed(1), profitFactor: +(w.reduce((a, b) => a + b, 0) / -(l.reduce((a, b) => a + b, 0) || -1e-9)).toFixed(2), t: +((m / (sd || 1)) * Math.sqrt(q.length)).toFixed(2) };
}
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
export function loadHistory(data) { const ml = path.join(data, 'ml'); let syms; try { syms = JSON.parse(fs.readFileSync(path.join(ml, 'liquid.json'), 'utf8')); } catch { syms = fs.readdirSync(path.join(ml, 'b5')).filter((f) => f.endsWith('.b5')).map((f) => f.slice(0, -3)).filter((s) => !['NIFTY', 'BANKNIFTY', 'VIX'].includes(s)); } return new History(ml, syms); }

function main() {
  const DATA = process.env.DATA_DIR || path.join(ROOT, 'data'), t0 = Date.now(), H = loadHistory(DATA), R = RULES; if (H.D < 200 || H.syms.length < 30) { console.error('Not enough history. Run npm run history first.'); process.exit(1); }
  const sets = TIMES.map((T) => { const c = candidates(H, T, R.minTurnover, R.minDays); return { T, c, days: byDay(c) }; }), train = sets.flatMap((q) => q.c), days = sets.find((q) => q.T === R.bars).days, ks = walk(days, train, R.l2), top = (d) => days.get(d).reduce((a, x) => (x.z > a.z ? x : a));
  // Price every candidate once, day by day (option files are large), then reuse the results everywhere below.
  const go = (c, rules) => { const t = H.trade(c.s, c.d, R.bars, c.dir, c.atr, rules, c.op); return t && { ...t, d: c.d, s: c.s, dir: c.dir, z: c.z }; };
  for (const d of ks) for (const c of days.get(d)) { c.t = go(c, R); c.day1 = go(c, { ...R, maxDays: 1 }); }
  const part = (from, to) => ks.filter((d) => H.iso[d] >= from && H.iso[d] < to), test = part(TEST_FROM, '9'), dev = part('0', TEST_FROM), trades = (l, k = 't') => l.map((c) => c[k]).filter(Boolean), every = (l) => trades(l.flatMap((d) => days.get(d))), pickT = trades(test.map(top)), devT = trades(dev.map(top)), span = (l) => ({ from: H.iso[l[0]], to: H.iso[l.at(-1)] });
  let seed = 11; const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff, random = Array.from({ length: 20 }, () => trades(test.map((d) => { const l = days.get(d); return l[Math.floor(rnd() * l.length)]; }))).flat();
  const spread = [0.0025, 0.0075, 0.015].map((x) => ({ slip: x * 100, ...summarise([...dev, ...test].map(top).filter((c) => c.t).map((c) => ({ d: c.d, net: netReturn(c.t.entry, c.t.exit, c.op.lot, x) }))) }));
  let sum = 0, peak = 0, dd = 0; const equity = pickT.map((t) => { sum += t.net; peak = Math.max(peak, sum); dd = Math.min(dd, sum - peak); return [H.iso[t.d], +sum.toFixed(3)]; }), mm = new Map(); for (const t of pickT) { const k = H.iso[t.d].slice(0, 7); if (!mm.has(k)) mm.set(k, []); mm.get(k).push(t); }
  const ranked = ks.flatMap((d) => days.get(d).slice().sort((x, y) => y.z - x.z).slice(0, 3)).map((c) => c.t).filter(Boolean), edges = [-Infinity, 0, R.normal, 1.5, R.strong, Infinity], buckets = edges.slice(0, -1).map((lo, i) => ({ min: Number.isFinite(lo) ? lo : null, ...summarise(ranked.filter((t) => t.z >= lo && t.z < edges[i + 1])) })).filter((b) => b.n >= 15);
  const pick = summarise(pickT), sameDay = summarise(trades(test.map(top), 'day1')), proven = pick.avgNet > 0 && pick.t >= 2, a = summarise(devT), f = fit(train, R.l2), r7 = (x) => +x.toPrecision(7);
  const verdict = `On ${pick.n} unseen days in 2026 the pick won ${pick.winRate}% and ${pick.avgNet >= 0 ? 'made' : 'lost'} ${Math.abs(pick.avgNet)}% of the premium per trade on average, after costs. ${proven ? 'That is unlikely to be luck alone, but future markets can differ.' : pick.t <= -2 ? 'That is a clear loss: do not trade it with money.' : 'That is within the range of luck, so do not size up on it.'}`;
  const out = { version: 1, trainedAt: new Date().toISOString(), lastSession: H.iso.at(-1), rules: R, w: f.w.map(r7), b: r7(f.b), mean: r7(f.mean), sd: r7(f.sd), mu: f.mu.map(r7), report: {
    proven, verdict, stocks: H.syms.length - 1, costNote: 'brokerage, STT, exchange fees, GST and 0.75% slippage each way', buckets,
    test: { ...span(test), all: summarise(every(test)), pick, strong: summarise(pickT.filter((t) => t.z >= R.normal)), sameDay, random: { ...summarise(random), n: Math.round(random.length / 20) }, drawdown: +dd.toFixed(2), equity, months: [...mm].map(([month, t]) => ({ month, ...summarise(t) })), last: pickT.slice(-30).reverse().map((t) => ({ day: H.iso[t.d], sym: H.syms[t.s], strike: t.op.k, type: t.op.type, why: t.why, net: +(100 * t.net).toFixed(1), held: t.held })) },
    dev: { ...span(dev), all: summarise(every(dev)), pick: a }, whole: { ...span(ks), ...summarise([...devT, ...pickT]) }, spread,
    notes: [`${H.syms.length - 1} stocks with the most active options, from today’s F&O list, so stocks dropped from the list since are missing.`, 'Options are priced from the previous day’s real closing volatility. Against real 5-minute option prices the entry premium was within about 0.5% at the median, but single trades can differ by several percent.', 'If one 5-minute candle touches both stop and target, it counts as a loss. Overnight gaps are taken at the opening price.', 'The rules were chosen on sessions before 2026 only, after comparing 36 combinations of stop, target and holding time.'],
  } };
  const target = path.join(DATA, 'pick_model.json'); fs.writeFileSync(`${target}.tmp`, JSON.stringify(out)); fs.renameSync(`${target}.tmp`, target);
  const line = (n, s) => console.log(`  ${n.padEnd(26)} n=${s.n} win ${s.winRate}% net ${s.avgNet}% PF ${s.profitFactor} t ${s.t} W/L ${s.avgWin}/${s.avgLoss}`); for (const k of ['all', 'random', 'pick', 'strong', 'sameDay']) line(`test ${k}`, out.report.test[k]); line('dev all', out.report.dev.all); line('dev pick', a); console.log(verdict, `(${((Date.now() - t0) / 1000).toFixed(0)}s)`);
}
if (process.argv[1] === fileURLToPath(import.meta.url)) main();
