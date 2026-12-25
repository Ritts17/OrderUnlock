// Order flow: recording from snapshots, longer candles, value area and every signal.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { aggregate, aggressor, bookFlow, coveredBlocks, estimate, merge, OrderFlow, stepFor, walk } from '../lib/orderflow.js';
import { profile, SIGNALS, study, summary, valueArea, zones } from '../lib/flow_signals.js';
import { index, nearFuture } from '../lib/instruments.js';
import { score } from '../scripts/check-orderflow.js';

const near = (a, b, e = 1e-6) => assert.ok(Math.abs(a - b) <= e, `${a} is not within ${e} of ${b}`);
const T0 = Date.parse('2026-12-28T09:15:00+05:30') / 1000; // Monday
const book = (bid, ask, qty = 100) => ({ bid, ask, bids: [0, 1, 2, 3, 4].map((i) => [+(bid - i * 0.05).toFixed(2), qty]), asks: [0, 1, 2, 3, 4].map((i) => [+(ask + i * 0.05).toFixed(2), qty]) });

test('a trade at the ask is buying, at the bid selling, and the tick rule breaks ties', () => {
  assert.equal(aggressor(101, 100, 101, 100, 0), 1); assert.equal(aggressor(100, 100, 101, 101, 0), -1); assert.equal(aggressor(100.5, 100, 101, 100, 0), 1); assert.equal(aggressor(100.5, 100, 101, 101, 0), -1); assert.equal(aggressor(100.5, 100, 101, 100.5, -1), -1); assert.equal(aggressor(5, 0, 0, 5, 0), 0);
});
test('order flow counts traded volume once, by side, per candle', () => {
  const f = new OrderFlow(null), q = (s, ltp, vol, bid, ask) => f.tick('X', { ts: T0 + s, ltp, vol, bid, ask });
  q(1, 100, 1000, 99.95, 100); q(2, 100, 1500, 99.95, 100); q(3, 99.95, 1800, 99.95, 100); q(4, 99.95, 1800, 99.9, 99.95); for (let s = 10; s < 301; s += 5) f.tick('Y', { ts: T0 + s, ltp: 1, vol: 1, bid: 1, ask: 1 }); q(301, 100.5, 2800, 100.4, 100.5);
  const b = f.bars('X'); assert.equal(b.length, 2); assert.equal(b[0].buy, 500); assert.equal(b[0].sell, 300); assert.equal(b[0].dx, 500); assert.equal(b[0].dn, 0); assert.equal(b[1].buy + b[1].sell, 1000); assert.equal(b[0].part, true);
  q(302, 100.5, 2000, 100.4, 100.5); assert.equal(f.bars('X')[1].buy + f.bars('X')[1].sell, 1000, 'a lower day volume never adds trades');
  f.tick('X', { ts: T0 - 600, ltp: 100, vol: 9e9, bid: 1, ask: 2 }); assert.equal(f.bars('X').length, 2, 'late quotes from before 09:15 are ignored');
});
test('the pre-open auction sets the starting volume, so the 09:15 candle is complete', () => { const f = new OrderFlow(null), q = (s, vol) => f.tick('X', { ts: T0 + s, ltp: 100, vol, bid: 99, ask: 100 }); q(-5, 7000); q(1, 7300); const [b] = f.bars('X'); assert.equal(b.part, false); assert.equal(b.buy, 300); });
test('volume traded while the feed was down is not blamed on one side', () => {
  const f = new OrderFlow(null), q = (s, vol) => f.tick('X', { ts: T0 + s, ltp: 100, vol, bid: 99, ask: 100 }); q(1, 1000); q(2, 1500); q(400, 900000); q(401, 900100); const b = f.bars('X'); assert.equal(b[0].buy, 500); assert.equal(b[1].buy, 100); assert.equal(b[1].part, true); assert.equal(b[1].bigN, 0);
});
test('big trades keep their direction', () => { const f = new OrderFlow(null, { bigValue: 1e5 }); f.tick('X', { ts: T0, ltp: 100, vol: 0, bid: 99, ask: 100 }); f.tick('X', { ts: T0 + 1, ltp: 100, vol: 2000, bid: 99, ask: 100 }); f.tick('X', { ts: T0 + 2, ltp: 99, vol: 2010, bid: 99, ask: 100 }); assert.equal(f.bars('X')[0].big, 2000); assert.equal(f.bars('X')[0].bigN, 1); });
test('a price jump is laid over the waiting orders it consumed', () => {
  const p = { ltp: 100, ...book(99.95, 100) }, w = walk(p, { ltp: 100.1, ltq: 40 }, 260, 1); assert.deepEqual(w.prints, [[100, 100], [100.05, 100], [100.1, 60]]); assert.equal(w.levels, 3); assert.equal(w.need, 200);
  const small = walk(p, { ltp: 100.1, ltq: 40 }, 60, 1); assert.equal(small.prints.reduce((a, x) => a + x[1], 0), 60, 'never more than what traded'); assert.deepEqual(walk({ ltp: 100 }, { ltp: 99, ltq: 5 }, 9, -1).prints, [[99, 9]]);
});
test('sweeps need three prices, real volume and a quick move', () => {
  const run = ({ gap = 0.5, vol = 400, to = 100.1 } = {}) => { const f = new OrderFlow(null); let v = 0; for (let i = 0; i < 30; i++) f.tick('X', { ts: T0 + i * 0.5, ltp: 100, ltq: 10, vol: (v += 10), ...book(99.95, 100) }); f.tick('X', { ts: T0 + 14.5 + gap, ltp: to, ltq: 40, vol: v + vol, ...book(to, +(to + 0.05).toFixed(2)) }); return f.bars('X')[0].sw; };
  assert.deepEqual(run(), [[1, 100, 100.1, 400]]); assert.equal(run({ gap: 3 }).length, 0); assert.equal(run({ vol: 60 }).length, 0, 'orders were withdrawn, not filled'); assert.equal(run({ to: 100.05 }).length, 0);
});
test('a price that keeps absorbing far more than it shows is a hidden order', () => {
  const run = (shown) => { const f = new OrderFlow(null, { bigValue: 1e5 }); for (let i = 0; i <= 40; i++) f.tick('X', { ts: T0 + i, ltp: 99.95, ltq: 50, vol: i * 50, ...book(99.95, 100, shown) }); return f.bars('X')[0].ice; };
  const [[d, px, q]] = run(100); assert.equal(d, 1, 'a hidden buyer is bullish'); assert.equal(px, 99.95); assert.equal(q, 2000); assert.equal(run(5000).length, 0);
});
test('book pressure follows Cont, Kukanov and Stoikov', () => {
  const s = (b, bq, a, aq) => ({ bids: [[b, bq]], asks: [[a, aq]] }); assert.equal(bookFlow(s(10, 100, 11, 100), s(10, 150, 11, 100)), 50); assert.equal(bookFlow(s(10, 100, 11, 100), s(10.5, 30, 11, 100)), 30); assert.equal(bookFlow(s(10, 100, 11, 100), s(9.5, 30, 11, 100)), -100); assert.equal(bookFlow(s(10, 100, 11, 100), s(10, 100, 10.5, 40)), -40); assert.equal(bookFlow({}, s(1, 1, 2, 1)), 0);
});
test('simulated trades: the side rule in use is the best tested, and sweep alerts are mostly real', () => { const r = score({ rate: 3, every: 0.5 }, 3); assert.ok(r.err['quote rule (used)'] < 5, JSON.stringify(r)); assert.ok(r.err['quote rule (used)'] < r.err['bulk volume']); assert.ok(r.side > 75); assert.ok(r.sweepsRight > 90); });

test('longer candles add up, and the highest and lowest delta follow the running total', () => {
  const f = new OrderFlow(null), q = (s, ltp, vol) => f.tick('X', { ts: T0 + s, ltp, vol, bid: 99.95, ask: 100 }); q(-1, 100, 0); q(0, 100, 0); let v = 0; const go = (s, ltp, n) => q(s, ltp, (v += n)); for (let i = 1; i <= 5; i++) go(i * 10, 100, 100); for (let i = 6; i <= 12; i++) go(i * 10, 99.95, 200);
  const one = f.bars('X'), three = aggregate(one, 3); assert.equal(one.length, 3); assert.equal(three.length, 1); const b = three[0]; assert.equal(b.t, T0); assert.equal(b.buy, 500); assert.equal(b.sell, 1400); assert.equal(b.dx, 500); assert.equal(b.dn, -900); assert.equal(one[0].cells.length, 3, 'the 1-minute candles are left alone'); const tall = aggregate(one, 15)[0]; near(tall.step, one[0].step * 2); near(tall.buy + tall.sell, 1900); near(study([tall])[0].rows.reduce((a, r) => a + r.s + r.b, 0), 1900); near(study(three)[0].rows.reduce((a, r) => a + r.s + r.b, 0), 1900);
});
test('sessions survive a restart, compress after the close, and lose no volume', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-')); try {
    const f = new OrderFlow(dir), q = (g, s, vol) => g.tick('X', { ts: T0 + s, ltp: 100, vol, ...book(99.95, 100) }); q(f, -5, 0); for (let i = 0; i <= 200; i += 5) q(f, i, i * 10); await f.save(true);
    const g = new OrderFlow(dir); assert.deepEqual(g.bars('X'), f.bars('X')); assert.ok(g.covered.has(T0 + 60)); g.archive(); await g.chain; assert.deepEqual(fs.readdirSync(dir).sort(), ['bars-2026-12-28.json.gz', 'flow-2026-12-28.ndjson.gz']);
    const h = new OrderFlow(dir); assert.equal(h.bars('X').reduce((a, b) => a + b.buy + b.sell, 0), 2000); assert.equal(new OrderFlow(dir, { name: 'fut' }).bars('X').length, 0); h.tick('X', { ts: T0 + 86400, ltp: 100, vol: 5, bid: 99, ask: 100 }); assert.equal(h.day, '2026-12-29'); assert.equal(h.bars('X').length, 1);
  } finally { fs.rmSync(dir, { recursive: true }); }
});
test('feed quality reports the measured delay', () => { const f = new OrderFlow(null); for (let i = 1; i < 60; i++) f.tick('X', { ts: T0 + i, ltp: 100, vol: i, bid: 99, ask: 100 }, (T0 + i + 0.4) * 1000); const r = f.quality((T0 + 60) * 1000); near(r.lag, 0.4, 0.01); near(r.every, 1, 0.01); near(r.perSec, 1, 0.11); assert.equal(new OrderFlow(null).quality().lag, null); });

test('the estimate keeps total volume and follows the close', () => {
  const up = estimate([{ t: T0, o: 100, h: 102, l: 100, c: 102, v: 900 }, { t: T0 + 60, o: 102, h: 102, l: 101, c: 101, v: 100 }]); assert.equal(up.length, 2); near(up[0].buy, 900); near(up[1].sell, 100); assert.equal(up[0].est, true);
  const flat = estimate([{ t: T0, o: 5, h: 5, l: 5, c: 5, v: 10 }]); near(flat[0].buy, 5); assert.equal(estimate([{ t: T0, o: 5, h: 5, l: 5, c: 5, v: 0 }]).length, 0);
});
test('live candles replace estimates, but half-seen ones do not', () => {
  const e = [1, 2, 3, 4].map((t) => ({ t, est: true })), l = [{ t: 1, part: true, buy: 1, sell: 1 }, { t: 2, buy: 1, sell: 1 }, { t: 3, buy: 0, sell: 0 }]; assert.deepEqual(merge(l, e).map((b) => !!b.est), [true, false, true, true]);
  assert.deepEqual(merge(l, e, new Set([1, 4])).map((b) => b.t), [1, 2, 3], 'a covered minute without trades stays empty'); assert.deepEqual([...coveredBlocks([0, 60, 120, 180, 240, 300], 5)], [0]);
});
test('value area holds 70% of volume around the busiest price', () => { const r = valueArea([[105, 5], [104, 10], [103, 50], [102, 20], [101, 10], [100, 5]].map(([p, v]) => ({ p, s: v / 2, b: v / 2 }))); assert.deepEqual(r, { poc: 103, vah: 103, val: 102 }); assert.equal(valueArea([]), null); });

// rows from high to low as [sold, bought]; the candle opens at `o` and closes at `c`, both counted in rows from the bottom
const bar = (i, rows, o, c, x = {}) => { const n = rows.length, cells = []; let buy = 0, sell = 0; rows.forEach(([s, b], j) => { cells.push(100 + n - 1 - j, s, b); buy += b; sell += s; }); const d = buy - sell, at = (k) => 100 + (k ?? 0); return { t: T0 + i * 300, o: at(o), c: at(c), h: at(n - 1), l: 100, buy, sell, dx: Math.max(0, d), dn: Math.min(0, d), sure: 0, ofi: 0, n: 9, big: 0, bigN: 0, step: 1, est: false, part: false, cells, sw: [], ice: [], ...x }; };
const flat = (i, x) => bar(i, [[50, 50], [50, 50], [50, 50], [50, 50], [50, 50]], 2, 2, x), sig = (b, before = []) => study([...before, b]).at(-1).sig.map((s) => `${s.k}${s.d > 0 ? '+' : '-'}`);
const flip = (rows) => [...rows].reverse().map(([s, b]) => [b, s]);
test('each signal fires on its own pattern, and its mirror image fires the other way', () => {
  const both = (k, rows, o, c, before = () => [], x = () => ({})) => { const n = rows.length; assert.ok(sig(bar(6, rows, o, c, x(1)), before(1)).includes(`${k}+`), `${k} bullish: ${sig(bar(6, rows, o, c, x(1)), before(1))}`); assert.ok(sig(bar(6, flip(rows), n - 1 - o, n - 1 - c, x(-1)), before(-1)).includes(`${k}-`), `${k} bearish: ${sig(bar(6, flip(rows), n - 1 - o, n - 1 - c, x(-1)), before(-1))}`); };
  both('stack', [[10, 90], [10, 90], [10, 90], [10, 90], [50, 50]], 0, 4);
  both('multi', [[10, 90], [20, 20], [10, 90], [20, 20], [10, 90], [20, 20], [10, 10]], 0, 6);
  both('exhaust', [[50, 60], [60, 60], [60, 60], [60, 60], [1, 0]], 0, 4);
  both('defend', [[50, 60], [60, 60], [60, 60], [78, 60], [113, 0]], 0, 4);
  both('zero', [[50, 60], [60, 60], [60, 60], [0, 60], [60, 0]], 0, 4);
  both('thin', [[50, 60], [60, 60], [1, 1], [60, 60], [1, 1], [60, 60]], 0, 5);
  both('trapped', [[20, 90], [20, 90], [40, 60], [40, 20], [120, 10]], 1, 4);
  both('inverse', [[20, 90], [40, 20], [90, 20], [90, 10], [40, 20]], 0, 4);
  both('sequence', [[0, 99], [9, 80], [9, 60], [9, 40], [9, 20], [9, 5]], 0, 5);
  both('absorb', [[20, 30], [20, 20], [20, 20], [20, 30], [160, 20], [150, 10]], 2, 5);
  both('divergence', [[62, 50], [62, 50], [62, 50], [62, 50], [62, 50]], 0, 4);
  both('turn', [[40, 50], [40, 50], [40, 50], [40, 50], [40, 50]], 0, 4, () => [0, 1, 2].map((i) => flat(i)));
  both('value', [[60, 60], [60, 60], [60, 60], [60, 60], [60, 60], [60, 60]], 0, 5, () => [bar(5, [[1, 1], [1, 1], [90, 90], [1, 1], [1, 1], [1, 1]], 2, 2)]);
  both('extreme', [[40, 60], [40, 60], [40, 60], [40, 60]], 0, 3);
  both('tail', [[50, 55], [50, 55], [50, 55], [50, 55]], 0, 3, () => [], (d) => (d > 0 ? { dn: -100 } : { dx: 100 }));
  both('sweep', [[50, 50], [50, 50]], 0, 1, () => [], (d) => ({ sw: [[d, 100, 101, 500]] })); both('iceberg', [[50, 50], [50, 50]], 0, 1, () => [], (d) => ({ ice: [[d, 100, 5000]] }));
  both('sling', [[10, 20], [10, 20], [10, 20], [10, 20], [100, 90]], 1, 4, () => [flat(5, { h: 102, l: 102 })]);
  both('poc', [[10, 20], [10, 20], [10, 20], [10, 20], [100, 90]], 1, 3, () => [3, 4, 5].map((i) => flat(i)));
  both('weak', [[60, 50], [60, 50], [60, 50], [60, 50]], 2, 2, (d) => [[4, 90], [5, 60]].map(([i, q]) => flat(i, d > 0 ? { l: 100 + (6 - i) * 0.4, sell: 250 + q, buy: 250 } : { h: 103 - (6 - i) * 0.4, buy: 250 + q, sell: 250 })));
  assert.equal(Object.keys(SIGNALS).length, 20, 'a new signal needs a test above'); assert.deepEqual(sig(flat(6)), []);
});
test('signals and absorption are only claimed on real order flow', () => {
  const run = (est) => study([...Array.from({ length: 10 }, (_, i) => flat(i, { est })), bar(10, [[10, 60], [10, 60], [40, 40], [260, 20], [300, 20]], 2, 4, { est })]).at(-1); assert.equal(run(false).tag, 'BUYERS ABSORBING'); assert.equal(run(true).tag, null); assert.equal(run(true).sig.length, 0); assert.equal(run(true).sure, null);
});
test('finished candles never change when new ones arrive', () => { const list = Array.from({ length: 30 }, (_, i) => bar(i, Array.from({ length: 6 }, (_, j) => [(i * 37 + j * 11) % 90, (i * 53 + j * 29) % 90]), i % 6, (i * 5) % 6)), a = study(list); for (const n of [5, 17]) assert.deepEqual(study(list.slice(0, n)), a.slice(0, n)); });
test('stacked zones stay until price trades through them', () => { const s = bar(0, [[10, 90], [10, 90], [10, 90], [10, 90], [50, 50]], 0, 4), z = zones(study([s, flat(1, { l: 102 })])); assert.equal(z.length, 1); assert.equal(z[0].d, 1); assert.equal(z[0].lo, 102); assert.equal(zones(study([s, flat(1, { l: 100 })])).length, 0); });
test('session profile finds the busy and quiet prices, and VWAP sits inside the range', () => {
  const v = [5, 5, 30, 60, 30, 5, 1, 5, 40, 80, 40, 5], b = bar(0, v.map((x) => [x, x]), 0, 11), p = profile([b]); assert.equal(p.poc, 102); assert.deepEqual(p.hvn, [108, 102]); assert.deepEqual(p.lvn, [105]); const [s] = study([b]); assert.ok(s.vwap > s.l && s.vwap < s.h); assert.equal(profile([]), null);
  const wide = profile([bar(0, Array.from({ length: 400 }, () => [1, 2]), 0, 5)]); assert.ok(wide.rows.length <= 60); near(wide.rows.reduce((a, r) => a + r.s + r.b, 0), 1200);
});
test('price steps and summaries are sane', () => { assert.equal(stepFor(100), 0.05); assert.equal(stepFor(2500), 0.5); const s = summary(estimate([{ t: T0, o: 10, h: 11, l: 10, c: 11, v: 100 }])); assert.equal(s.deltaPct, 100); assert.equal(summary([]), null); const b = bar(0, [[10, 90], [10, 90], [10, 90], [10, 90], [50, 50]], 0, 4); assert.ok(summary([b], T0 + 300).sig.length); assert.equal(summary([b], T0 + 299).sig.length, 0, 'an open candle gives no signal'); });
test('the nearest unexpired future is used', () => { const x = (expiry, token) => ({ exch_seg: 'NFO', instrumenttype: 'FUTSTK', name: 'SBIN', symbol: 'S', expiry, token, lotsize: '750' }), ins = index([x('27JAN2027', '2'), x('29DEC2026', '1')], () => true); assert.equal(nearFuture(ins, 'SBIN', '2026-12-29').token, '1'); assert.equal(nearFuture(ins, 'SBIN', '2026-12-30').token, '2'); assert.equal(nearFuture(ins, 'TCS', '2026-12-30'), null); assert.equal(nearFuture(null, 'SBIN', '2026-12-30'), null); });
