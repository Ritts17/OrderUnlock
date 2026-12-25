import test from 'node:test'; import assert from 'node:assert/strict';
import zlib from 'node:zlib'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { maxPain, summarise } from '../lib/options.js';
import { pivots } from '../lib/levels.js';
import { SCREENS, screen } from '../lib/screener.js';
import { detect } from '../lib/momentum.js';
import { isoDate, parseBan, parseDelivery, parseFo, unzipFirst } from '../lib/nse.js';
import { openDb } from '../lib/db.js';
import { cleanTrade, makeExtraRoutes } from '../lib/routes/extra.js';
import { Journal } from '../lib/journal.js';
import { buildPlan } from '../lib/plans.js';
import { charges, cagr, average, swp, turnover, payoff, payoffStats } from '../public/pages/calc-math.js';
const near = (a, b, e = 0.01) => assert.ok(Math.abs(a - b) <= e, `${a} is not close to ${b}`);
const row = (strike, ceOi, peOi, x = {}) => ({ strike, ceOi, peOi, ceLtp: 1, peLtp: 1, ceChg: 0, peChg: 0, ...x });

test('max pain and PCR', () => {
  // At 100: calls 0, puts 10*50 = 500. At 110: calls 50*10 = 500, puts 0. At 105: calls 250, puts 250. At 100 with fewer puts wins.
  assert.equal(maxPain([row(100, 50, 0), row(110, 0, 20)]), 100);
  const s = summarise([row(90, 0, 40), row(100, 10, 10, { ceLtp: 4, peLtp: 3 }), row(110, 100, 5)], 101);
  assert.equal(s.atm, 100); assert.equal(s.pcr, 0.5); assert.equal(s.straddle, 7); assert.equal(s.resistance, 110); assert.equal(s.support, 90);
  assert.equal(summarise([], 100), null);
});
test('pivots', () => { const p = pivots({ h: 110, l: 90, c: 100 }); assert.equal(p.classic.p, 100); assert.equal(p.classic.r1, 110); assert.equal(p.classic.s2, 80); near(p.fibonacci.r1, 107.64); near(p.camarilla.r3, 105.5); assert.equal(p.cpr.widthPct, 0); });
test('screener has the 13 presets and is safe with odd names', () => {
  assert.equal(Object.keys(SCREENS).length, 13);
  const rows = [{ sym: 'A', price: 99, prev: 97, chg: 2, rvol: 2 }, { sym: 'B', price: 50, prev: 51, chg: -2, rvol: 1 }], ctx = new Map([['A', { high52: 100, low52: 50, open: 98, buildup: 'LONG BUILD-UP', deliv: 65, delivAvg: 40 }]]);
  const syms = (n) => screen(n, rows, ctx).map((r) => r.sym);
  for (const n of ['near-52-week-high', 'gap-up', 'long-build-up', 'high-delivery', 'delivery-spikes', 'volume-shockers', 'top-gainers']) assert.deepEqual(syms(n), ['A'], n);
  assert.deepEqual(syms('top-losers'), ['B']); assert.deepEqual(syms('near-52-week-low'), []); assert.equal(screen('__proto__', rows, ctx), null);
});
test('radar flags closed candles only', () => {
  const now = Math.floor(Date.parse('2026-12-23T05:30:00Z') / 1000), day = 86400, c = []; // 11:00 IST
  for (const d of [1, 0]) for (let i = 0; i < 21; i++) c.push({ t: now - d * day - (21 - i) * 300, o: 100, h: 100.1, l: 99.9, c: 100, v: 1000 });
  assert.deepEqual(detect(c, now), []);
  Object.assign(c.at(-1), { c: 101, h: 101, v: 4000 }); assert.deepEqual(detect(c, now).map((e) => e.kind + e.dir), ['EARLYUP', 'BREAKOUTUP', 'SURGEUP']);
  assert.deepEqual(detect(c, now - 10), [], 'the candle is still open');
});
test('NSE files', () => {
  assert.equal(isoDate('08-Nov-2026'), '2026-11-08');
  assert.deepEqual(parseBan('Securities in Ban For Trade Date 24-DEC-2026:\n1,SAIL\n2,RBLBANK\n'), { date: '2026-12-24', list: ['SAIL', 'RBLBANK'] });
  assert.deepEqual(parseDelivery('SYMBOL, SERIES, CLOSE_PRICE, TTL_TRD_QNTY, DELIV_PER\nA, EQ, 10, 500, 61.5\nB, BE, 1, 1, 1\nC, EQ, 1, 1, -\n'), [{ sym: 'A', close: 10, qty: 500, pct: 61.5 }]);
  const f = parseFo('TradDt,FinInstrmTp,TckrSymb,XpryDt,StrkPric,OptnTp,ClsPric,PrvsClsgPric,UndrlygPric,OpnIntrst,ChngInOpnIntrst,TtlTradgVol,NewBrdLotQty\n2026-12-24,STF,A,2026-12-29,,,10,9,10,100,5,7,500\n2026-12-24,STO,A,2026-12-29,10,CE,1,1,10,30,2,3,500\n2026-12-24,STO,A,2026-12-29,10,PE,2,1,10,40,1,3,500\n');
  assert.equal(f.day, '2026-12-24'); assert.equal(f.futures.A[0].lot, 500); assert.equal(f.chains.A.expiries['2026-12-29'][0].peOi, 40);
  const body = zlib.deflateRawSync(Buffer.from('hello')), l = Buffer.alloc(30), cd = Buffer.alloc(46), e = Buffer.alloc(22); cd.writeUInt16LE(8, 10); cd.writeUInt32LE(body.length, 20); e.writeUInt32LE(0x06054b50, 0); e.writeUInt32LE(30 + body.length, 16);
  assert.equal(unzipFirst(Buffer.concat([l, body, cd, e])).toString(), 'hello'); assert.throws(() => unzipFirst(Buffer.from('nope')));
});
test('watchlist and trades API', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ou-')), db = openDb(dir); t.after(() => { db.close(); fs.rmSync(dir, { recursive: true }); });
  const handle = makeExtraRoutes({ db, market: { ctx: new Map(), daily: new Map(), candles: () => [] }, getState: () => ({ stocks: [] }), known: (s) => s === 'TCS' });
  const call = async (method, url, body, type = 'application/json') => { let code, out; await handle({ method, headers: { 'content-type': type }, async *[Symbol.asyncIterator]() { if (body) yield JSON.stringify(body); } }, { writeHead: (c) => { code = c; }, end: (s) => { out = JSON.parse(s); } }, new URL(url, 'http://x')); return [code, out]; };
  assert.deepEqual(await call('PUT', '/api/watchlist', { symbols: ['TCS', 'NOPE', 'TCS'] }), [200, ['TCS']]);
  assert.equal((await call('PUT', '/api/watchlist', { symbols: [] }, 'text/plain'))[0], 415);
  const good = { sym: 'tcs', side: 'BUY', qty: 5, entry: 100, opened: '2026-12-24' };
  assert.equal((await call('POST', '/api/trades', { ...good, qty: -1 }))[0], 400); const [, [a]] = await call('POST', '/api/trades', good); assert.equal(a.sym, 'TCS'); assert.equal(a.exit, null);
  const [, [b]] = await call('PUT', `/api/trades/${a.id}`, { ...good, exit: 110, closed: '2026-12-24' }); assert.equal(b.exit, 110);
  assert.equal((await call('PUT', '/api/trades/999', good))[0], 404); assert.deepEqual(await call('DELETE', `/api/trades/${a.id}`), [200, []]);
  assert.ok(cleanTrade(null, () => true).error);
});
test('journal rejects paths in the date', (t) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ou-')); t.after(() => fs.rmSync(dir, { recursive: true })); assert.equal(new Journal(dir).getDay('../../package'), null); });
test('no plan triggers on yesterday’s candles before the first bar of the day', () => {
  const day = Math.floor(Date.parse('2026-12-23T03:45:00Z') / 1000), c = Array.from({ length: 40 }, (_, i) => ({ t: day + i * 300, o: 100, h: 100.3, l: 99.8, c: 100.1, v: 1000 }));
  const a = { atr: 0.5, vwap: 100, chg: 0.1, dvwap: 0.1, score: 70, bias: 'bull', structure: 'bull', rvol: 2, zone: { top: 100.1, bot: 99.8 }, R: [102, 103, 104], S: [99, 98, 97] };
  const state = (now) => buildPlan(a, c, { price: 100.1, prevClose: 100 }, null, now).plan.state;
  assert.equal(state(day + 40 * 300), 'TRIGGERED'); // same day: the plan is live
  assert.equal(state(day + 86400 + 60), 'WAIT'); // 09:16 next day, the feed still shows yesterday
});
test('calculators', () => {
  const c = charges('intraday', { buy: 1000, sell: 1010, qty: 100 }); assert.equal(c.brokerage, 40); near(c.stt, 25.25); near(c.stamp, 3); near(c.net, c.gross - c.total); near(c.exchange, 6.17);
  near(charges('options', { buy: 100, sell: 120, qty: 65 }).stt, 11.7); near(charges('futures', { buy: 100, sell: 100, qty: 1000 }).stt, 50); assert.equal(charges('delivery', { buy: 100, sell: 100, qty: 10 }).stt, 2);
  near(cagr(100, 200, 10), 7.177); assert.equal(average([{ qty: 50, price: 1200 }, { qty: 50, price: 1000 }]).avg, 1100);
  assert.deepEqual(turnover([10, -4]), { turnover: 14, net: 6, profits: 10, losses: -4 });
  assert.equal(swp(1200, 100, 0, 2).months, 12); assert.equal(swp(1200, 100, 0, 1).withdrawn, 1200); near(swp(1000, 0, 10, 1).balance, 1100);
});
test('option payoff', () => {
  const CE = (side, strike, premium) => ({ type: 'CE', side, strike, premium, qty: 1 }), PE = (side, strike, premium) => ({ type: 'PE', side, strike, premium, qty: 1 });
  assert.deepEqual(payoffStats([CE(1, 100, 5)]), { maxProfit: Infinity, maxLoss: -5, breakevens: [105] }); assert.deepEqual(payoffStats([CE(-1, 100, 5)]).maxLoss, -Infinity);
  assert.deepEqual(payoffStats([CE(1, 100, 5), PE(1, 100, 5)]).breakevens, [90, 110]); assert.deepEqual(payoffStats([CE(1, 100, 5), CE(-1, 110, 2)]), { maxProfit: 7, maxLoss: -3, breakevens: [103] });
  assert.equal(payoffStats([PE(1, 100, 5)]).maxProfit, 95); assert.equal(payoff([{ type: 'FUT', side: -1, strike: 100, premium: 0, qty: 2 }], 90), 20);
  assert.deepEqual(payoffStats([{ type: 'FUT', side: 1, strike: 100, premium: 0, qty: 1 }]).breakevens, [100]);
});
