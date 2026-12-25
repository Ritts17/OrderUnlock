// How well can order flow be read from snapshots? Simulates an order book where every trade's true side is known, shows
// the recorder only a snapshot every half second or second (like the Angel One feed), and compares.
// This is a simulation: it ranks methods and catches mistakes, but real NSE accuracy may differ.   node scripts/check-orderflow.js
import { aggressor, OrderFlow } from '../lib/orderflow.js';

const OPEN = Date.parse('2026-12-28T09:15:00+05:30') / 1000, TICK = 0.05, SECS = 3600;
const random = (s) => () => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

// rate: orders per second. every: seconds between snapshots. persist: chance that an order repeats the side of the last one.
export function simulate({ rate, every, seed, persist = 0.5 }) {
  const R = random(seed), exp = (m) => -Math.log(1 - R()) * m, size = () => Math.ceil(exp(200)) + 20, shots = [], sweeps = [];
  let asks = Array.from({ length: 12 }, (_, i) => [20001 + i, size()]), bids = Array.from({ length: 12 }, (_, i) => [20000 - i, size()]), px = 20000, ltq = 1, vol = 0, net = 0, last = 1, bias = 0, next = -300;
  const side = (b) => b.slice(0, 5).map(([k, q]) => [+(k * TICK).toFixed(2), q]), shot = (t) => { const a = side(asks), b = side(bids); shots.push({ ts: OPEN + t, ltp: +(px * TICK).toFixed(2), ltq, vol, asks: a, bids: b, ask: a[0][0], bid: b[0][0], net }); };
  shot(next); next = 0;
  for (let t = 0; t < SECS;) {
    t += exp(1 / rate); while (next <= t) { shot(next); next += every * (0.7 + 0.6 * R()); }
    if (R() < 0.02) bias = (R() - 0.5) * 0.5; const d = R() < persist ? last : R() < 0.5 + bias ? 1 : -1, book = d > 0 ? asks : bids, other = d > 0 ? bids : asks; last = d;
    let want = R() < 0.004 ? book.slice(0, 3 + Math.floor(R() * 2)).reduce((a, x) => a + x[1], 0) + 10 : Math.ceil(exp(60)), levels = 0;
    while (want > 0) { const [k, q] = book[0], v = Math.min(want, q); want -= v; vol += v; net += d * v; px = k; ltq = v; levels++; if (v === q) { book.shift(); while (book.length < 12) book.push([book.at(-1)[0] + d, size()]); } else book[0][1] -= v; }
    if (levels >= 3) sweeps.push([t, d]);
    if (R() < 0.7) while (Math.abs(book[0][0] - other[0][0]) > 1) other.unshift([other[0][0] + d, size()]); else while (Math.abs(book[0][0] - other[0][0]) > 1) book.unshift([book[0][0] - d, size()]);
    for (const a of [asks, bids]) { const i = Math.floor(R() * 5), n = Math.ceil(exp(60)); a[i][1] = R() < 0.5 ? a[i][1] + n : Math.max(1, a[i][1] - n); a.length = 12; }
  }
  return { shots, sweeps };
}

const normal = (x) => { const t = 1 / (1 + 0.2316419 * Math.abs(x)), p = 0.3989423 * Math.exp((-x * x) / 2) * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274)))); return x > 0 ? 1 - p : p; };
const METHODS = { // each returns net buying for one update of `dv` shares
  'quote rule (used)': (p, q, dv, s) => (s.last = aggressor(q.ltp, p.bid, p.ask, p.ltp, s.last)) * dv,
  'tick rule': (p, q, dv, s) => (s.last = Math.sign(q.ltp - p.ltp) || s.last) * dv,
  'bulk volume': (p, q, dv, s) => { s.sd = Math.sqrt(0.98 * (s.sd || TICK) ** 2 + 0.02 * (q.ltp - p.ltp) ** 2) || TICK; return (2 * normal((q.ltp - p.ltp) / s.sd) - 1) * dv; },
};
export function score(setup, seeds) {
  const err = Object.fromEntries(Object.keys(METHODS).map((k) => [k, 0])); let n = 0, right = 0, found = 0, real = 0, flagged = 0, good = 0;
  for (let seed = 1; seed <= seeds; seed++) {
    const { shots, sweeps } = simulate({ ...setup, seed }), st = Object.fromEntries(Object.keys(METHODS).map((k) => [k, { last: 0 }])), bins = [], flow = new OrderFlow(null);
    shots.forEach((q, i) => { flow.tick('X', q); const p = shots[i - 1], dv = p ? q.vol - p.vol : 0; if (dv <= 0) return; const b = (bins[Math.floor((q.ts - OPEN) / 300)] ??= { v: 0, net: 0, e: {} }); b.v += dv; b.net += q.net - p.net; for (const k in METHODS) b.e[k] = (b.e[k] || 0) + METHODS[k](p, q, dv, st[k]); });
    for (const b of bins) { if (!b?.v) continue; n++; for (const k in METHODS) err[k] += Math.abs(b.net - b.e[k]) / b.v; right += Math.sign(b.net) === Math.sign(b.e['quote rule (used)']); }
    const got = flow.bars('X').flatMap((b) => b.sw.map((s) => [b.t - OPEN, s[0]])), near = (g, s) => g[1] === s[1] && s[0] >= g[0] - 1.5 && s[0] < g[0] + 61; real += sweeps.length; flagged += got.length; found += sweeps.filter((s) => got.some((g) => near(g, s))).length; good += got.filter((g) => sweeps.some((s) => near(g, s))).length;
  }
  return { err: Object.fromEntries(Object.entries(err).map(([k, v]) => [k, (100 * v) / n])), side: (100 * right) / n, sweepsFound: (100 * found) / real, sweepsRight: (100 * good) / flagged };
}
if (import.meta.main) {
  console.log('Net buying per 5-minute candle: average error, in % of volume\n');
  for (const [rate, every] of [[0.3, 0.5], [1, 0.5], [3, 0.5], [3, 1], [10, 0.5], [10, 1]]) { const r = score({ rate, every }, 6); console.log(`${rate} orders/s, update every ${every} s:  ${Object.entries(r.err).map(([k, v]) => `${k} ${v.toFixed(1)}`).join('  ')}  | direction right ${r.side.toFixed(0)}%  | sweeps: ${r.sweepsFound.toFixed(0)}% found, ${r.sweepsRight.toFixed(0)}% of alerts real`); }
}
