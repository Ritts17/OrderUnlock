// Opening-range breakout features for the daily option pick. The live app and the backtest both call this,
// so the model always sees the numbers it was trained on. Everything is known at decision time.
// Bars are one session of 5-minute candles from 09:15. "Signed" values are positive when they agree with the trade.
export const OR_BARS = 3; // 09:15-09:30
const clip = (v, lo, hi) => Math.max(lo, Math.min(hi, Number.isFinite(v) ? v : 0));

// Direction of a breakout that is still valid after `n` bars: a close outside the range, and price still outside.
export function breakout(bars, n = bars.length) {
  if (n <= OR_BARS || bars.length < n) return null; let hi = -Infinity, lo = Infinity;
  for (let i = 0; i < OR_BARS; i++) { hi = Math.max(hi, bars[i].h); lo = Math.min(lo, bars[i].l); }
  const c = bars[n - 1].c, dir = c > hi ? 1 : c < lo ? -1 : 0; let at = null, flips = 0, side = 0;
  for (let i = OR_BARS; i < n; i++) { const s = bars[i].c > hi ? 1 : bars[i].c < lo ? -1 : 0; if (s && s !== side) { if (side) flips++; side = s; at = i; } }
  return { dir, hi, lo, at, flips };
}
// Finished daily bars before today -> context
export function dayContext(past) {
  if (past.length < 22) return null; const n = past.length, last = past[n - 1]; let atr = 0;
  for (let i = n - 14; i < n; i++) atr += Math.max(past[i].h - past[i].l, Math.abs(past[i].h - past[i - 1].c), Math.abs(past[i].l - past[i - 1].c)) / 14;
  const w = past.slice(-20), rets = w.map((k, i) => Math.log(k.c / past[n - 21 + i].c)), rv = Math.sqrt(rets.reduce((a, r) => a + r * r, 0) / 20 * 252);
  return { atr, rv, pdc: last.c, pdh: last.h, pdl: last.l, r1: last.c / past[n - 2].c - 1, r5: last.c / past[n - 6].c - 1, r20: last.c / past[n - 21].c - 1, hi20: Math.max(...w.map((k) => k.h)), lo20: Math.min(...w.map((k) => k.l)), rng1: (last.h - last.l) / atr, pos1: (last.c - last.l) / (last.h - last.l || 1) };
}
export const NAMES = ['move from open', 'day change', 'gap', 'opening volume', 'volume so far', 'opening range size', 'distance past range', 'range position', 'against VWAP', 'against NIFTY', 'NIFTY trend', 'NIFTY gap',
  'sector', 'market breadth', '1-day trend', '5-day trend', '20-day trend', 'beyond yesterday', 'beyond 20 days', 'quiet yesterday', 'close yesterday', 'volatility', 'option IV vs moves', 'futures OI change', 'OI with trend', 'failed breaks', 'side',
  'move×volume', 'volume×range', 'NIFTY×volume', 'gap×move'];
// x: { bars (n so far), dir, ctx, volBase, orBase, nifty: { chg, open, gap }, sector, breadth, iv, dOI }  volumes skip the 09:15 bar, which Yahoo reports as 0
export function orbVector({ bars, dir, ctx, volBase, orBase, nifty, sector, breadth, iv, dOI }) {
  const n = bars.length, A = ctx.atr, c = bars[n - 1].c, o = bars[0].o; let h = -Infinity, l = Infinity, v = 0, orv = 0, pv = 0;
  for (let i = 0; i < n; i++) { const b = bars[i]; h = Math.max(h, b.h); l = Math.min(l, b.l); if (i) { v += b.v; pv += ((b.h + b.l + b.c) / 3) * b.v; if (i < OR_BARS) orv += b.v; } }
  const b = breakout(bars, n), lv = (x) => Math.log(clip(x || 1, 0.15, 12)), or = lv(orBase ? orv / orBase : 1), rv = lv(volBase ? v / volBase : 1), mv = clip(((c - o) / A) * dir, -2, 2), chg = (c / ctx.pdc - 1) * 100, pos = (c - l) / (h - l || 1), orw = clip((b.hi - b.lo) / A, 0, 2);
  const nt = clip(nifty.open * dir, -1.5, 1.5), gap = clip(((o - ctx.pdc) / A) * dir, -2, 2);
  return [mv, clip(((c - ctx.pdc) / A) * dir, -3, 3), gap, or, rv, orw, clip((dir > 0 ? c - b.hi : b.lo - c) / A, -0.5, 1), dir > 0 ? pos : 1 - pos, clip(((c - (v ? pv / v : c)) / A) * dir, -1, 1), clip((chg - nifty.chg) * dir, -6, 6), nt, clip(nifty.gap * dir, -2, 2),
    clip(sector * dir, -3, 3), clip(breadth * dir, -1, 1), clip(ctx.r1 * 100 * dir, -6, 6), clip(ctx.r5 * 100 * dir, -12, 12), clip(ctx.r20 * 100 * dir, -25, 25), clip((dir > 0 ? c - ctx.pdh : ctx.pdl - c) / A, -2, 2), clip((dir > 0 ? c - ctx.hi20 : ctx.lo20 - c) / A, -4, 2), clip(ctx.rng1, 0, 2.5), dir > 0 ? ctx.pos1 : 1 - ctx.pos1, clip((A / c) * 100, 0.8, 6), clip(iv && ctx.rv ? iv / ctx.rv : 1, 0.4, 2.5), clip(dOI || 0, -15, 15), clip((dOI || 0) * Math.sign(ctx.r1) * dir, -15, 15), clip(b.flips, 0, 3), dir * 0.5,
    mv * or, or * orw, nt * or, gap * mv];
}
