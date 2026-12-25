// Reads recorded footprints: delta, value area, imbalances, VWAP, session profile, and the order-flow signals.
//
// `kind` says where each signal's rule comes from:
//   rule  a published rule, used as written
//   scale a published rule, with contract counts turned into shares of the candle (NSE volumes differ per stock)
//   own   the original vendor describes the idea but not the formula, so the rule here is OrderUnlock's
// Sources: Valtos, Trading Order Flow and Hidden Trade Opportunities (orderflows.com); GoCharting Orderflows Trader
// guide; TradingView volume footprint guide; TradeDevils footprint developer guide (default settings).
import { dayOf, levelOf } from './orderflow.js';

export const IMBALANCE = 3, STACK = 3, EXHAUST = 30, DEFEND = 0.699, SEQUENCE = 5, VALUE = 0.7;
export const SIGNALS = {
  stack: ['Stacked imbalance', 'rule', 'Three or more imbalances on neighbouring prices, in the candle’s direction. The zone is drawn until price trades through it.'],
  multi: ['Multiple imbalances', 'rule', 'Three or more imbalances in one direction, spread through the candle instead of stacked.'],
  sweep: ['Market sweep', 'scale', 'Three or more waiting prices taken at once, with enough volume to have filled them. Found from the live five-level order book.'],
  exhaust: ['Exhaustion print', 'scale', 'Almost nothing traded at the very end of the candle: the next price did at least 30 times more. The last buyer or seller may be in.'],
  defend: ['Price defended', 'rule', 'More traded at the very end of the candle than at the next price (ratio 0.699 or less), and price turned away.'],
  zero: ['Zero print', 'rule', 'No two-way trade next to the end of the candle: price left too fast for the other side to act.'],
  thin: ['Thin prints', 'scale', 'Two or more prices inside the body with under 5% of the usual volume. A sign of fast, one-way movement.'],
  trapped: ['Imbalance reversal', 'rule', 'Buyers rushed in at the high of a candle that closed down, or sellers at the low of one that closed up, and the other side then took over. They are likely trapped.'],
  inverse: ['Inverse imbalance', 'scale', 'Two or more neighbouring imbalances against the candle’s direction. That side pushed and lost.'],
  divergence: ['Delta divergence', 'scale', 'The candle rose on net selling, or fell on net buying: someone patient absorbed the pressure.'],
  turn: ['Turn at an extreme', 'rule', 'A new low for the last five candles, but net buying and a higher close. Or the reverse at a high.'],
  value: ['Engulfing value area', 'rule', 'The price range holding 70% of this candle’s volume covers the whole of the last candle’s.'],
  extreme: ['Delta at its extreme', 'scale', 'Net buying or selling finished within 5% of its strongest point in the candle, on at least average volume.'],
  tail: ['Delta tail', 'own', 'Net buying or selling was strong, then fully reversed before the candle ended.'],
  sequence: ['Sequencing', 'rule', 'Buyers took larger and larger volume at five or more rising prices, or sellers at falling ones.'],
  weak: ['Market weakness', 'own', 'Three lower lows in a row, each with less net selling. Or three higher highs, each with less net buying.'],
  poc: ['Prominent POC', 'own', 'The busiest price sits at a five-candle low or high, with at least 2.5 times the usual volume, and price moved away.'],
  sling: ['POC slingshot', 'own', 'The busiest price is at one end, and the candle closed at the other end, beyond the last candle.'],
  absorb: ['Absorption', 'own', 'Heavy one-sided volume in the last fifth of the candle’s range, yet price closed well away from it.'],
  iceberg: ['Hidden order', 'own', 'One price traded at least five times what was showing there, and still held.'],
};

// Every price from high to low, including the ones that did not trade.
function ladder(b) {
  const at = new Map(), c = b.cells; let hi = -Infinity, lo = Infinity; for (let i = 0; i < c.length; i += 3) { at.set(c[i], [c[i + 1], c[i + 2]]); hi = Math.max(hi, c[i]); lo = Math.min(lo, c[i]); }
  if (hi - lo > 600) return [...at].sort((x, y) => y[0] - x[0]).map(([k, [s, a]]) => ({ p: +(k * b.step).toFixed(2), s, b: a })); // broken data must not build a huge table
  const out = []; for (let k = hi; k >= lo; k--) { const [s, a] = at.get(k) || [0, 0]; out.push({ p: +(k * b.step).toFixed(2), s, b: a }); } return out;
}

// Smallest price range around the busiest price that holds 70% of volume, growing toward the busier neighbour.
export function valueArea(rows, share = VALUE) {
  if (!rows.length) return null; const v = rows.map((r) => r.s + r.b), total = v.reduce((a, x) => a + x, 0); let i = v.indexOf(Math.max(...v)), j = i, sum = v[i]; const poc = i;
  while (sum < total * share && (i > 0 || j < v.length - 1)) { const up = i > 0 ? v[i - 1] : -1, dn = j < v.length - 1 ? v[j + 1] : -1; if (up >= dn) sum += v[--i]; else sum += v[++j]; }
  return { poc: rows[poc].p, vah: rows[i].p, val: rows[j].p };
}

// Buyers at a price are compared with sellers one step below, sellers with buyers one step above.
function markImbalances(rows, v) {
  const floor = (v / Math.max(4, rows.length)) * 0.5, up = [], dn = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i], below = rows[i + 1], above = rows[i - 1];
    if (below && r.b > floor && r.b >= IMBALANCE * Math.max(1, below.s)) { r.im = 1; up.push(i); }
    if (above && r.s > floor && r.s >= IMBALANCE * Math.max(1, above.b) && (!r.im || r.s > r.b)) { if (r.im) up.pop(); r.im = -1; dn.push(i); }
  }
  return { up, dn };
}
const runs = (idx) => { const out = []; for (const i of idx) { const l = out.at(-1); if (l && l[1] === i - 1) l[1] = i; else out.push([i, i]); } return out; };
const longest = (idx) => runs(idx).reduce((a, r) => (!a || r[1] - r[0] > a[1] - a[0] ? r : a), null);

// All signals for candle i, given the finished ones before it. Each is { k, d } with d = +1 bullish, -1 bearish.
function signals(b, r, before) {
  const { rows, v, delta, im } = r, out = [], n = rows.length, dir = Math.sign(b.c - b.o), avg = v / n, pos = b.h > b.l ? (b.c - b.l) / (b.h - b.l) : 0.5, on = (k, d, x = {}) => out.push({ k, d, ...x });
  const lows = before.slice(-5), prev = before.at(-1), newLow = lows.length >= 3 && b.l <= Math.min(...lows.map((x) => x.l)), newHigh = lows.length >= 3 && b.h >= Math.max(...lows.map((x) => x.h));
  for (const d of [1, -1]) { const s = b.sw.filter((x) => x[0] === d); if (s.length) on('sweep', d, { n: s.length, lo: Math.min(...s.map((x) => Math.min(x[1], x[2]))), hi: Math.max(...s.map((x) => Math.max(x[1], x[2]))) }); }
  for (const d of [1, -1]) { const s = b.ice.filter((x) => x[0] === d).sort((x, y) => y[2] - x[2])[0]; if (s) on('iceberg', d, { p: s[1], q: Math.round(s[2]) }); }
  if (n >= 4) {
    const with_ = dir > 0 ? im.up : im.dn, against = dir > 0 ? im.dn : im.up, st = longest(with_);
    if (dir && st && st[1] - st[0] + 1 >= STACK) on('stack', dir, { hi: rows[st[0]].p, lo: rows[st[1]].p }); else if (dir && with_.length >= 3) on('multi', dir, { n: with_.length });
    const inv = dir && longest(against); if (inv && inv[1] - inv[0] + 1 >= 2) on('inverse', dir, { hi: rows[inv[0]].p, lo: rows[inv[1]].p });
    // Buyers at the top two prices of a falling candle (or sellers at the bottom two of a rising one), with the other side active in the body.
    if (dir < 0 && im.up.some((i) => i <= 1) && im.dn.length) on('trapped', -1); if (dir > 0 && im.dn.some((i) => i >= n - 2) && im.up.length) on('trapped', 1);
    // Orderflows ratio: second price ÷ last price, on the side that was pushing. 113 at the low and 78 next to it = 0.69.
    if (dir) { const e = dir > 0 ? rows[n - 1].s : rows[0].b, s = dir > 0 ? rows[n - 2].s : rows[1].b; if (e >= 1) { const ratio = s / e; r.ratio = +ratio.toFixed(2); if (ratio >= EXHAUST && s >= avg * 0.4) on('exhaust', dir); else if (s === 0 && e >= avg * 0.25) on('zero', dir); else if (ratio > 0 && ratio <= DEFEND && e >= avg * 0.75) on('defend', dir); } }
    const top = Math.max(b.o, b.c), bot = Math.min(b.o, b.c), thin = rows.filter((x, i) => i > 0 && i < n - 1 && x.p < top && x.p > bot && x.s + x.b <= avg * 0.05); if (dir && thin.length >= 2) on('thin', dir, { n: thin.length });
    // Volume growing price by price: buyers on the way up, sellers on the way down.
    let u = 1, d = 1, bu = 1, bd = 1; for (let i = n - 2; i >= 0; i--) { u = rows[i].b > rows[i + 1].b && rows[i + 1].b > 0 ? u + 1 : 1; bu = Math.max(bu, u); } for (let i = 1; i < n; i++) { d = rows[i].s > rows[i - 1].s && rows[i - 1].s > 0 ? d + 1 : 1; bd = Math.max(bd, d); }
    if (dir > 0 && bu >= SEQUENCE) on('sequence', 1, { n: bu }); if (dir < 0 && bd >= SEQUENCE) on('sequence', -1, { n: bd });
    const depth = Math.max(2, Math.ceil(n / 5)), low = rows.slice(-depth), high = rows.slice(0, depth), sum = (a, f) => a.reduce((t, x) => t + x[f], 0), ls = sum(low, 's'), lb = sum(low, 'b'), hs = sum(high, 's'), hb = sum(high, 'b');
    if (n >= 5 && ls + lb >= v * 0.35 && ls >= 0.65 * (ls + lb) && pos >= 0.6) on('absorb', 1); if (n >= 5 && hs + hb >= v * 0.35 && hb >= 0.65 * (hs + hb) && pos <= 0.4) on('absorb', -1);
    const pi = rows.findIndex((x) => x.p === r.poc), pv = rows[pi].s + rows[pi].b, third = Math.max(1, Math.floor(n / 3)), atLow = pi >= n - third, atHigh = pi < third;
    if (dir > 0 && atLow && pos >= 0.67 && prev && b.c > prev.h) on('sling', 1, { p: r.poc }); else if (dir < 0 && atHigh && pos <= 0.33 && prev && b.c < prev.l) on('sling', -1, { p: r.poc });
    else if (pv >= 2.5 * avg && atLow && newLow && dir > 0) on('poc', 1, { p: r.poc }); else if (pv >= 2.5 * avg && atHigh && newHigh && dir < 0) on('poc', -1, { p: r.poc });
    if (prev && !prev.est && dir && r.vah > prev.vah && r.val < prev.val) on('value', dir);
  }
  const share = v ? delta / v : 0;
  if (dir && Math.sign(delta) === -dir && Math.abs(share) >= 0.1) on('divergence', dir);
  if (newLow && delta > 0 && dir > 0) on('turn', 1); if (newHigh && delta < 0 && dir < 0) on('turn', -1);
  if (r.busy && share >= 0.2 && delta >= 0.95 * b.dx) on('extreme', 1); if (r.busy && share <= -0.2 && delta <= 0.95 * b.dn) on('extreme', -1);
  if (b.dn <= -0.15 * v && delta >= 0) on('tail', 1); if (b.dx >= 0.15 * v && delta <= 0) on('tail', -1);
  const l3 = [...before.slice(-2), { l: b.l, h: b.h, delta, est: false }];
  if (l3.length === 3 && l3.every((x) => !x.est)) { const [x, y, z] = l3; if (z.l < y.l && y.l < x.l && x.delta < y.delta && y.delta < z.delta && z.delta < 0) on('weak', 1); if (z.h > y.h && y.h > x.h && x.delta > y.delta && y.delta > z.delta && z.delta > 0) on('weak', -1); }
  return out;
}

// Reads a run of candles, oldest first. Every result depends only on candles up to that point, so finished candles never change.
export function study(bars) {
  let cvd = 0, day = null, pv = 0, tv = 0; const vols = [], done = [];
  for (const b of bars) {
    if (dayOf(b.t) !== day) { day = dayOf(b.t); cvd = pv = tv = 0; vols.length = 0; }
    const v = b.buy + b.sell, delta = b.buy - b.sell, rows = ladder(b), va = valueArea(rows) || { poc: b.c, vah: b.c, val: b.c }, im = b.est ? { up: [], dn: [] } : markImbalances(rows, v); cvd += delta; tv += v;
    // A price row covers one step, so its middle stands for it, kept inside the candle.
    for (const r of rows) pv += (r.s + r.b) * Math.min(b.h, Math.max(b.l, r.p + b.step / 2));
    const avg = vols.length ? vols.reduce((a, x) => a + x, 0) / vols.length : v, heavy = v > avg * 1.5, share = v ? delta / v : 0, pos = b.h > b.l ? (b.c - b.l) / (b.h - b.l) : 0.5; vols.push(v); if (vols.length > 20) vols.shift();
    const same = done.slice(-5).filter((x) => dayOf(x.t) === day), r = { rows, v, delta, im, busy: v >= avg, ...va }, sig = b.est || !v ? [] : signals(b, r, same), has = (k, d) => sig.some((s) => s.k === k && s.d === d);
    let tag = null; // absorption needs one-sided aggression that failed to move price; an estimate cannot show that
    if (!b.est && ((heavy && share < -0.15 && pos > 0.6) || (heavy && has('absorb', 1)))) tag = 'BUYERS ABSORBING'; else if (!b.est && ((heavy && share > 0.15 && pos < 0.4) || (heavy && has('absorb', -1)))) tag = 'SELLERS ABSORBING';
    else if (heavy && share > 0.25 && pos > 0.6) tag = 'STRONG BUYING'; else if (heavy && share < -0.25 && pos < 0.4) tag = 'STRONG SELLING';
    for (const x of rows) { x.s = Math.round(x.s); x.b = Math.round(x.b); }
    const R = Math.round; done.push({ t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: R(v), buy: R(b.buy), sell: R(b.sell), delta: R(delta), dx: R(b.dx), dn: R(b.dn), cvd: R(cvd), vwap: tv ? +(pv / tv).toFixed(2) : b.c, ofi: R(b.ofi), sure: b.est || !v ? null : R((100 * b.sure) / v), n: b.n, big: R(b.big), bigN: b.bigN, est: b.est, part: !!b.part, step: b.step, ...va, ratio: r.ratio ?? null, heavy, tag, sig, rows });
  }
  return done;
}

// Zones left by stacked imbalances and sweeps that price has not traded through yet.
export function zones(studied) {
  const out = []; for (const b of studied) {
    for (const z of out) if (!z.end && (z.d > 0 ? b.l < z.lo : b.h > z.hi)) z.end = b.t; if (b.est) continue;
    for (const s of b.sig) if (s.k === 'stack' || s.k === 'sweep') out.push({ t: b.t, k: s.k, d: s.d, lo: s.lo, hi: +(s.hi + (s.k === 'stack' ? b.step : 0)).toFixed(2), end: null });
  }
  return out.filter((z) => !z.end).slice(-12);
}

// Volume by price for the whole session, with its busy and quiet prices.
export function profile(bars) {
  if (!bars.length) return null; const step = bars.at(-1).step, at = new Map(); for (const b of bars) for (let i = 0; i < b.cells.length; i += 3) { const k = levelOf(b.cells[i] * b.step, step), c = at.get(k) || [0, 0]; c[0] += b.cells[i + 1]; c[1] += b.cells[i + 2]; at.set(k, c); }
  const flat = []; for (const [k, [s, a]] of at) flat.push(k, s, a); let rows = ladder({ cells: flat, step }), size = step;
  if (rows.length > 60) { const m = Math.ceil(rows.length / 60), by = new Map(); size = step * m; for (const r of rows) { const k = levelOf(r.p, size), c = by.get(k) || { p: +(k * size).toFixed(2), s: 0, b: 0 }; c.s += r.s; c.b += r.b; by.set(k, c); } rows = [...by.values()]; }
  const v = rows.map((r) => r.s + r.b), sm = v.map((x, i) => ((v[i - 1] ?? x) + x + (v[i + 1] ?? x)) / 3), avg = v.reduce((a, x) => a + x, 0) / v.length, local = (i, up) => { for (let j = Math.max(0, i - 2); j <= Math.min(sm.length - 1, i + 2); j++) if (up ? sm[j] > sm[i] : sm[j] < sm[i]) return false; return true; };
  return { step: size, ...valueArea(rows), hvn: rows.filter((_, i) => sm[i] >= 1.5 * avg && local(i, true)).map((r) => r.p), lvn: rows.filter((_, i) => i > 1 && i < rows.length - 2 && sm[i] <= 0.5 * avg && local(i, false)).map((r) => r.p), rows: rows.map((r) => ({ p: r.p, s: Math.round(r.s), b: Math.round(r.b) })) };
}

// One line per stock for the board. `est` is the share of candles that are estimates.
// Signals count only once their candle has closed (`until`, in seconds).
export function summary(bars, until = Infinity) {
  const s = study(bars); if (!s.length) return null; const last = s.at(-1), sum = (a, f) => a.reduce((t, b) => t + f(b), 0), v = sum(s, (b) => b.v), tail = s.slice(-6), tv = sum(tail, (b) => b.v), tag = [...s].reverse().find((b) => b.tag);
  const sig = tail.filter((b) => b.t + 300 <= until).slice(-3).flatMap((b) => b.sig.map((x) => ({ t: b.t, k: x.k, d: x.d })));
  return { price: last.c, vwap: v ? last.vwap : null, v, deltaPct: v ? +((100 * last.cvd) / v).toFixed(1) : 0, recentPct: tv ? +((100 * sum(tail, (b) => b.delta)) / tv).toFixed(1) : 0, big: sum(s, (b) => b.big * b.c), bigN: sum(s, (b) => b.bigN), tag: tag ? { t: tag.t, tag: tag.tag } : null, sig, est: +(s.filter((b) => b.est).length / s.length).toFixed(2) };
}
