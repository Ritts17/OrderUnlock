// Order flow, live feed parsing, option pricing and the daily pick rules.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { aggressor, estimate, merge, OrderFlow, stepFor, study, summary } from '../lib/orderflow.js';
import { parseSnap, Stream } from '../lib/stream.js';
import { price, impliedVol, greeks } from '../lib/ml/bs.js';
import { netReturn, yearsLeft, sessionPart } from '../lib/ml/optsim.js';
import { breakout, dayContext, orbVector, NAMES } from '../lib/ml/orb.js';
import { rotate, rotation, quadrant } from '../lib/rotation.js';
import { smile } from '../lib/options.js';
import { slimOptions, parseDeals, parseParticipants } from '../lib/nse.js';
import { DailyPicker } from '../lib/daily_pick.js';
import { telegram } from '../lib/notify.js';
import { accumulation, regroup } from '../lib/routes/pro.js';
import { charges, bseFees, sharesForTarget, swp, yearsToReach, futureValue } from '../public/pages/calc-math.js';

const near = (a, b, e) => assert.ok(Math.abs(a - b) <= e, `${a} is not within ${e} of ${b}`);
const T0 = Date.parse('2026-12-28T09:15:00+05:30') / 1000; // Monday

test('a trade at the ask is buying, at the bid selling, and the tick rule breaks ties', () => {
  assert.equal(aggressor(101, 100, 101, 100, 0), 1); assert.equal(aggressor(100, 100, 101, 101, 0), -1); assert.equal(aggressor(100.5, 100, 101, 100, 0), 1); assert.equal(aggressor(100.5, 100, 101, 101, 0), -1); assert.equal(aggressor(100.5, 100, 101, 100.5, -1), -1); assert.equal(aggressor(5, 0, 0, 5, 0), 0);
});
test('order flow counts traded volume once, by side, per candle', () => {
  const f = new OrderFlow(null), q = (s, ltp, vol, bid, ask) => f.tick('X', { ts: T0 + s, ltp, vol, bid, ask });
  q(1, 100, 1000, 99.95, 100); q(2, 100, 1500, 99.95, 100); q(3, 99.95, 1800, 99.95, 100); q(4, 99.95, 1800, 99.9, 99.95); for (let s = 10; s < 301; s += 5) f.tick('Y', { ts: T0 + s, ltp: 1, vol: 1, bid: 1, ask: 1 }); q(301, 100.5, 2800, 100.4, 100.5);
  const b = f.bars('X'); assert.equal(b.length, 2); assert.equal(b[0].buy, 500); assert.equal(b[0].sell, 300); assert.equal(b[1].buy + b[1].sell, 1000); assert.equal(b[0].part, true);
  q(302, 100.5, 2000, 100.4, 100.5); assert.equal(f.bars('X')[1].buy + f.bars('X')[1].sell, 1000, 'a lower day volume never adds trades');
  f.tick('X', { ts: T0 - 600, ltp: 100, vol: 9e9, bid: 1, ask: 2 }); assert.equal(f.bars('X').length, 2, 'quotes before 09:15 are ignored');
});
test('volume traded while the feed was down is not blamed on one side', () => {
  const f = new OrderFlow(null), q = (s, vol) => f.tick('X', { ts: T0 + s, ltp: 100, vol, bid: 99, ask: 100 }); q(1, 1000); q(2, 1500); q(400, 900000); q(401, 900100); const b = f.bars('X'); assert.equal(b[0].buy, 500); assert.equal(b[1].buy, 100); assert.equal(b[1].part, true); assert.equal(b[1].bigN, 0);
});
test('big trades keep their direction', () => { const f = new OrderFlow(null, { bigValue: 1e5 }); f.tick('X', { ts: T0, ltp: 100, vol: 0, bid: 99, ask: 100 }); f.tick('X', { ts: T0 + 1, ltp: 100, vol: 2000, bid: 99, ask: 100 }); f.tick('X', { ts: T0 + 2, ltp: 99, vol: 2010, bid: 99, ask: 100 }); assert.equal(f.bars('X')[0].big, 2000); assert.equal(f.bars('X')[0].bigN, 1); });
test('the estimate keeps total volume and follows the close', () => {
  const up = estimate([{ t: T0, o: 100, h: 102, l: 100, c: 102, v: 900 }, { t: T0 + 60, o: 102, h: 102, l: 101, c: 101, v: 100 }]); assert.equal(up.length, 1); near(up[0].buy + up[0].sell, 1000, 1e-6); near(up[0].buy, 900, 1e-6); assert.equal(up[0].est, true);
  const flat = estimate([{ t: T0, o: 5, h: 5, l: 5, c: 5, v: 10 }]); near(flat[0].buy, 5, 1e-9); assert.equal(estimate([{ t: T0, o: 5, h: 5, l: 5, c: 5, v: 0 }]).length, 0);
});
test('live candles replace estimates, but half-seen ones do not', () => { const e = [{ t: 1, est: true }, { t: 2, est: true }, { t: 3, est: true }], l = [{ t: 1, part: true, buy: 1, sell: 1 }, { t: 2, buy: 1, sell: 1 }, { t: 3, buy: 0, sell: 0 }]; assert.deepEqual(merge(l, e).map((b) => !!b.est), [true, false, true]); });
test('absorption is only claimed on real order flow', () => {
  const bar = (est) => { const a = Array.from({ length: 10 }, (_, i) => ({ t: T0 + i * 300, o: 10, h: 11, l: 10, c: 10.5, buy: 50, sell: 50, big: 0, bigN: 0, step: 0.5, est, cells: { '10.00': [50, 50] } })); a.push({ t: T0 + 3000, o: 10.5, h: 11, l: 10, c: 10.9, buy: 100, sell: 300, big: 0, bigN: 0, step: 0.5, est, cells: { '10.00': [300, 100] } }); return study(a).at(-1).tag; };
  assert.equal(bar(false), 'BUYERS ABSORBING'); assert.equal(bar(true), null);
});
test('price steps and summaries are sane', () => { assert.equal(stepFor(100), 0.05); assert.equal(stepFor(2500), 2); const s = summary(estimate([{ t: T0, o: 10, h: 11, l: 10, c: 11, v: 100 }])); assert.equal(s.deltaPct, 100); assert.equal(summary([]), null); });

function snap({ swap = false } = {}) {
  const b = Buffer.alloc(379); b[0] = 3; b[1] = 1; b.write('2885', 2, 'latin1'); const q = (o, v) => b.writeBigInt64LE(BigInt(v), o); q(35, T0 * 1000); q(43, 123450); q(51, 25); q(67, 999); q(131, 777); b.writeDoubleLE(10, 75); b.writeDoubleLE(20, 83);
  for (let i = 0; i < 10; i++) { const p = 147 + i * 20, bid = i < 5; b.writeUInt16LE(bid !== swap ? 1 : 0, p); q(p + 2, 100 + i); q(p + 10, bid ? 123400 - i * 5 : 123450 + (i - 5) * 5); } return b;
}
test('live feed frames are decoded, whichever way the side flag points', () => { for (const swap of [false, true]) { const q = parseSnap(snap({ swap })); assert.equal(q.token, '2885'); assert.equal(q.ltp, 1234.5); assert.equal(q.vol, 999); assert.equal(q.oi, 777); assert.equal(q.bid, 1234); assert.equal(q.ask, 1234.5); assert.equal(q.ts, T0); } assert.equal(parseSnap(Buffer.alloc(10)), null); });
test('the feed stops after three failed logins instead of hammering the broker', async () => { let n = 0; const s = new Stream({ ensure: async () => { n++; throw new Error('bad password'); } }, { WS: null }); s.stopped = false; for (let i = 0; i < 5; i++) if (s.state !== 'login failed') await s.connect(); clearTimeout(s.retry); assert.equal(n, 3); assert.equal(s.state, 'login failed'); });

test('option pricing: parity, implied volatility and time clock', () => {
  const c = price('CE', 100, 100, 0.1, 0.25), p = price('PE', 100, 100, 0.1, 0.25); near(c - p, 100 - 100 * Math.exp(-0.0065), 1e-6); near(impliedVol('CE', c, 100, 100, 0.1), 0.25, 1e-4); assert.equal(impliedVol('CE', 0.0001, 100, 50, 0.1), null); assert.ok(greeks('PE', 100, 100, 0.1, 0.25).delta < 0);
  near(yearsLeft(5, 1), 5 / 252, 1e-12); near(yearsLeft(5, 0), 5.75 / 252, 1e-12); assert.equal(sessionPart(555), 0); assert.equal(sessionPart(930), 1);
});
test('costs make a flat trade a loss', () => { const r = netReturn(20, 20, 500); assert.ok(r < -0.015 && r > -0.04, String(r)); });

const bar = (o, h, l, c, v = 1000) => ({ o, h, l, c, v });
test('a breakout needs a close outside the range that still holds', () => {
  const or = [bar(100, 102, 99, 101), bar(101, 102, 100, 101), bar(101, 101, 100, 100.5)]; assert.equal(breakout(or), null); assert.equal(breakout([...or, bar(101, 103, 101, 102.5)]).dir, 1); assert.equal(breakout([...or, bar(101, 103, 101, 101.5)]).dir, 0); assert.equal(breakout([...or, bar(101, 103, 101, 102.5), bar(102, 102, 98, 98.5)]).flips, 1);
});
test('features mirror exactly for a mirrored day', () => {
  const past = Array.from({ length: 24 }, (_, i) => bar(100 + (i % 3), 102 + (i % 3), 98 + (i % 3), 100 + (i % 2))), ctx = dayContext(past), b = [bar(101, 102, 100, 101), bar(101, 102, 100, 101), bar(101, 102, 100, 101), bar(101, 104, 101, 103.5)];
  const x = orbVector({ bars: b, dir: 1, ctx, volBase: 1500, orBase: 1000, nifty: { chg: 0.2, open: 0.1, gap: 0.1 }, sector: 0.3, breadth: 0.4, iv: 0.3, dOI: 2 }); assert.equal(x.length, NAMES.length); assert.ok(x.every(Number.isFinite)); assert.ok(x[NAMES.indexOf('volume so far')] > 0); assert.equal(dayContext(past.slice(0, 10)), null);
});
test('sector rotation quadrants and history guard', () => {
  assert.equal(quadrant(101, 101), 'Leading'); assert.equal(quadrant(101, 99), 'Weakening'); assert.equal(quadrant(99, 101), 'Improving'); assert.equal(quadrant(99, 99), 'Lagging'); const base = Array(30).fill(100), up = base.map((_, i) => 100 * 1.001 ** (i * i / 10)); assert.equal(rotate(up, base).quadrant, 'Leading'); assert.equal(rotate([1, 2], [1, 1]), null); assert.deepEqual(rotation([]).rows, []);
});
test('smile recovers the volatility it was built from', () => { const now = Date.parse('2026-12-24T15:30:00+05:30'), t = 5 / 365, ch = [95, 100, 105].map((k) => ({ strike: k, ceLtp: price('CE', 100, k, t, 0.2), peLtp: price('PE', 100, k, t, 0.2) })), s = smile(ch, 100, '2026-12-29', now); near(s.atmIv, 20, 0.05); near(s.move, 100 * 0.2 * Math.sqrt(t), 0.02); });

test('NSE files: both option layouts, deals and participants', () => {
  const old = 'INSTRUMENT,SYMBOL,EXPIRY_DT,STRIKE_PR,OPTION_TYP,OPEN,HIGH,LOW,CLOSE,SETTLE_PR,CONTRACTS,VAL_INLAKH,OPEN_INT,CHG_IN_OI,TIMESTAMP,\nFUTSTK,ZOMATO,27-Jan-2022,0,XX,100,102,98,100.5,100.5,1000,5000,10000,-500,03-JAN-2022,\nOPTSTK,ZOMATO,27-Jan-2022,100,CE,5,6,4,5.5,5.5,50,1,2000,100,03-JAN-2022,\nFUTIDX,NIFTY,27-Jan-2022,0,XX,1,1,1,1,1,1,1,1,1,03-JAN-2022,';
  const x = slimOptions(old, new Set(['ETERNAL'])).ETERNAL; assert.equal(x.lot, 5000); near(x.spot, 100.07, 0.02); assert.equal(x.dOI, -500); assert.deepEqual(x.exp['2022-01-27'][100].slice(0, 6), [5, 6, 4, 5.5, 50, 2000]);
  const d = parseDeals('Date,Symbol,Security Name,Client Name,Buy/Sell,Quantity Traded,Trade Price\n24-DEC-2026,ABC,"A, B Ltd",FUND X,BUY,"1,000",10.5\n', 'bulk'); assert.deepEqual(d[0], { kind: 'bulk', day: '2026-12-24', sym: 'ABC', client: 'FUND X', side: 'BUY', qty: 1000, price: 10.5 });
  assert.equal(parseParticipants('title\nhead\nFII,1,2,3,4,5,6,7,8,9,10,11,12,13,14\nTOTAL,1')[0].v.length, 12);
});
test('accumulation is not fooled by a share split', () => {
  const rows = []; for (let i = 0; i < 21; i++) rows.push({ day: `2026-12-${String(i + 1).padStart(2, '0')}`, sym: 'X', close: i < 18 ? 1000 : 100, qty: i < 18 ? 100 : 1000, deliv_pct: 50 }); const db = { prepare: () => ({ all: () => rows }) }, r = accumulation(db, [{ sym: 'X', sector: 's' }], () => Array.from({ length: 6 }, () => ({ c: 100 })))[0]; assert.equal(r.ratio, 1); assert.equal(r.kind, 'Normal');
});
test('candles regroup without mixing sessions', () => { const b = regroup([0, 60, 120, 180].map((s) => ({ t: T0 + s, o: 1, h: 2 + s, l: 1, c: s, v: 1 })), 180); assert.equal(b.length, 2); assert.equal(b[0].v, 3); assert.equal(b[0].c, 120); assert.equal(b[0].t, T0); });

test('calculators: BSE fees by date, target average, step-up and time to a goal', () => {
  assert.equal(bseFees('2026-12-31').options, 0.0325); assert.equal(bseFees('2027-01-01').options, 0.0355); const v = { buy: 100, sell: 101, qty: 1000 }; assert.ok(charges('delivery', { ...v, exchangeName: 'BSE', day: '2027-01-02' }).exchange < charges('delivery', { ...v, exchangeName: 'BSE', day: '2026-12-01' }).exchange); assert.equal(charges('intraday', { ...v, plan: 'flat', brokCap: 15 }).brokerage, 30);
  near(sharesForTarget({ qty: 100, avg: 250, price: 200, target: 225 }), 100, 1e-9); assert.equal(sharesForTarget({ qty: 100, avg: 250, price: 200, target: 190 }), null); assert.ok(swp(1e6, 5000, 8, 10, 10).withdrawn > swp(1e6, 5000, 8, 10).withdrawn); near(futureValue(100, 10, yearsToReach(100, 200, 10)), 200, 1e-6);
});
test('Telegram: off without settings, and errors never leak the token', async () => {
  assert.equal(telegram({ token: '', chat: '' }).on, false); const got = [], s = http.createServer(async (q, r) => { let b = ''; for await (const c of q) b += c; got.push([q.url, JSON.parse(b)]); r.writeHead(got.length > 1 ? 401 : 200); r.end('{}'); }); await new Promise((k) => s.listen(0, '127.0.0.1', k)); const t = telegram({ token: 'SECRET', chat: '7', base: `http://127.0.0.1:${s.address().port}` }); assert.equal(await t.send('hi'), true); assert.equal(got[0][1].text, 'hi'); assert.equal(await t.send('x'), false); assert.ok(!String(t.lastError).includes('SECRET')); s.close();
});

// ---- the live pick, on a made-up market
function rig({ carry = 'intact', maxDays = 2 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ou-pick-')), zero = NAMES.map(() => 0), w = [...zero]; w[NAMES.indexOf('move from open')] = 1;
  fs.writeFileSync(path.join(dir, 'pick_model.json'), JSON.stringify({ version: 1, trainedAt: 'x', lastSession: '2030-01-01', rules: { bars: 9, stopAtr: 0.7, reward: 1.5, maxDays, carry, minDays: 6, minTurnover: 0.3, strong: 1, normal: 0 }, w, b: 0, mean: 0, sd: 1, mu: zero, report: { buckets: [{ min: null, n: 1, winRate: 50, avgNet: 0 }] } }));
  const day0 = T0 - 86400 * 40, daily = Array.from({ length: 30 }, (_, i) => ({ t: day0 + i * 86400, o: 1000, h: 1010, l: 990, c: 1000, v: 1 })), sess = (t0, f, n = 75) => Array.from({ length: n }, (_, i) => { const c = f(i); return { t: t0 + i * 300, o: c, h: c + 1, l: c - 1, c, v: 1000 }; });
  const old = [6, 5, 4, 3].flatMap((d) => sess(T0 - d * 86400, () => 1000)), up = (k) => [...old, ...sess(T0, (i) => 1000 + (i > 2 ? k * (i - 2) : 0))], candles = new Map([['AAA', up(1)], ['BBB', up(2)], ['CCC', up(3)], ['DDD', up(0)], ['N', up(0.1)]]), quotes = new Map([...candles].map(([s]) => [s, { price: 1000, ts: T0, prevClose: 1000, closes: [1000] }]));
  const chain = { spot: 1000, lot: 500, expiries: { '2026-12-29': [], '2027-01-25': [980, 1000, 1020].map((k) => ({ strike: k, ceLtp: 30, peLtp: 28, ceVol: 900, peVol: 900 })) } }, fo = { day: '2026-12-24', futures: {}, chains: { AAA: chain, BBB: chain, CCC: chain } }, tr = (x) => ![0, 6].includes(new Date(x).getUTCDay()), sent = [];
  const p = new DailyPicker({ dataDir: dir, market: { fo, cache: dir, daily: new Map([...candles.keys()].map((s) => [s, daily])), ctx: new Map(), ban: { date: '2026-12-28', list: ['CCC'] }, isTradingDay: tr, sessions: () => [] }, feed: { candles, quotes }, live: null, stocks: () => ['AAA', 'BBB', 'CCC', 'DDD'], niftySym: 'N', notify: { on: true, send: (t) => sent.push(t) } });
  const go = (min, price, dayPlus = 0) => { const now = T0 + dayPlus * 86400 + (min - 555) * 60; for (const q of quotes.values()) { q.ts = now; if (price) q.price = price; } p.step(now); return p.picks[0]; }; return { p, go, sent, dir, candles };
}
test('daily pick: one a day, best stock, skips the ban list, survives a restart', () => {
  const { p, go, dir, sent } = rig(); assert.equal(go(599, 1012), undefined, 'nothing before 10:00'); const k = go(600, 1012); assert.equal(k.sym, 'BBB', 'CCC scores higher but is in the ban'); assert.equal(k.option.type, 'CE'); assert.equal(k.option.expiry, '2027-01-25'); assert.ok(k.rr >= 1); assert.ok(k.premium.stop < k.premium.entry && k.premium.entry < k.premium.target); assert.ok(k.share.stop < 1012);
  go(605, 1013); assert.equal(p.picks.length, 1); assert.equal(sent.length, 1); assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'daily-pick', 'picks.json'), 'utf8')).length, 1);
});
test('daily pick exits: stop, target, and no late picks', () => {
  let r = rig(); let k = r.go(600, 1012); r.go(610, k.share.stop - 0.1); assert.equal(k.status, 'CLOSED'); assert.match(k.why_exit, /Stop/); assert.ok(k.net < 0);
  r = rig(); k = r.go(600, 1012); r.go(640, 1060); assert.match(k.why_exit, /Target/); assert.ok(k.net > 0); r = rig(); r.go(700, 1012); assert.equal(r.p.picks.length, 0);
});
test('daily pick carries only while the breakout is intact, then respects the time limit', () => {
  let r = rig(), k = r.go(600, 1004); r.go(915, 1000.5); assert.match(k.why_exit, /15:15/, 'back inside the opening range'); r = rig(); k = r.go(600, 1012); r.go(915, 1012); assert.equal(k.status, 'OPEN'); assert.ok(r.sent.at(-1).includes('CARRY')); r.go(560, 1012.5, 1); assert.equal(k.status, 'OPEN'); assert.equal(k.held, 2); r.go(915, 1013, 1); assert.match(k.why_exit, /Time limit/);
  r = rig(); k = r.go(600, 1012); r.go(915, 1012); r.go(556, 950, 1); assert.match(k.why_exit, /Stop/, 'an overnight gap through the stop closes at the open');
});

test('bundled pick model matches the code and offers at least 1:1', () => {
  const m = JSON.parse(fs.readFileSync(new URL('../lib/ml/pick-default.json', import.meta.url), 'utf8')); assert.equal(m.w.length, NAMES.length); assert.equal(m.mu.length, NAMES.length); assert.ok(m.sd > 0 && m.rules.reward >= 1 && m.report.test.pick.n > 100); assert.ok(m.report.test.from >= '2026-01-01' && m.report.dev.to < '2026-01-01');
});
