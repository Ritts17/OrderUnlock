import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs';
import { Moments, linear } from '../lib/ml/ridge.js';
import { fitModel, scoreZ, summarise, COST } from '../lib/ml/model.js';
import { SelfLearningModel } from '../lib/ml_picker.js';
import { tradeOutcome } from '../lib/ml/replay.js';
import { PRIOR_NAMES, SIGNAL_NAMES, completeDaily, dailyContext, istDay } from '../lib/ml/features.js';
const near = (a, b, e = 1e-6) => assert.ok(Math.abs(a - b) <= e, `${a} is not close to ${b}`);
let seed = 7; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; };

test('ridge recovers a planted rule, and merging days equals fitting them together', () => {
  const a = new Moments(3), b = new Moments(3), all = new Moments(3);
  for (let i = 0; i < 4000; i++) { const x = [rnd(), rnd() * 5, rnd()], y = 2 * x[0] - 0.3 * x[1] + 1; (i % 2 ? a : b).add(x, y); all.add(x, y); }
  const f = a.merge(Moments.from(JSON.parse(JSON.stringify(b)))).fit(1e-6), g = all.fit(1e-6);
  [2, -0.3, 0].forEach((w, i) => near(f.w[i], w, 1e-4)); near(f.b, 1, 1e-4); near(linear(f, [1, 1, 1]), linear(g, [1, 1, 1]), 1e-4);
});
test('scores are centred with unit spread', () => {
  const m = new Moments(2), xs = Array.from({ length: 3000 }, () => [rnd(), rnd()]); xs.forEach((x) => m.add(x, x[0] + rnd()));
  const model = fitModel(m, m, m), z = xs.map((x) => scoreZ(model, x, x)), mu = z.reduce((a, b) => a + b, 0) / z.length;
  near(mu, 0, 0.01); near(Math.sqrt(z.reduce((a, b) => a + (b - mu) ** 2, 0) / z.length), 1, 0.02);
});
test('trade outcome: stop, both targets, breakeven stop and time exit', () => {
  const go = (bars, dir = 1) => tradeOutcome({ entry: 100, dir, risk: 1, bars: bars.map(([h, l, c]) => ({ h, l, c: c ?? l })) });
  assert.equal(go([[100.5, 98.9]]).r, -1); near(go([[100.5, 98.9]]).net, -1 - COST);
  assert.equal(go([[101.6, 100.2], [103.1, 101]]).r, 2.25); assert.equal(go([[101.6, 100.2], [101, 99.9]]).r, 0.75); assert.equal(go([[100.4, 99.6, 100.4]]).r > 0.39, true);
  assert.equal(go([[104, 98.5]]).r, -1, 'when one bar touches both, assume the stop came first'); assert.equal(go([[99.5, 98.4], [99, 96.9]], -1).r, 2.25);
});
test('summary', () => { const s = summarise([{ day: 1, net: 1 }, { day: 1, net: -0.5 }, { day: 2, net: 1 }]); assert.equal(s.winRate, 66.7); assert.equal(s.profitFactor, 4); assert.equal(s.days, 2); assert.deepEqual(summarise([]), { n: 0 }); });
test('daily context never looks at the day being scored', () => {
  const T = (d) => d * 86400 + 13500, bars = Array.from({ length: 40 }, (_, i) => ({ t: T(20000 + i), o: 100, h: 101, l: 99, c: 100, v: 1 }));
  const day = istDay(T(20039)), a = dailyContext(bars, day); bars[39] = { ...bars[39], h: 999, l: 1, c: 500 }; assert.deepEqual(dailyContext(bars, day), a);
  const c = [{ t: T(20040), o: 5, h: 7, l: 4, c: 6, v: 1 }, { t: T(20040) + 300, o: 6, h: 9, l: 6, c: 8, v: 2 }], full = completeDaily(bars, c, istDay(T(20041))); assert.equal(full.length, 41); assert.equal(full.at(-1).h, 9); assert.equal(full.at(-1).c, 8); assert.equal(completeDaily(bars, c, istDay(T(20040))).length, 40);
});
test('bundled model matches the code', () => {
  const m = JSON.parse(fs.readFileSync(new URL('../lib/ml/model-default.json', import.meta.url))), x = m.model || m;
  assert.equal(x.prior.w.length, PRIOR_NAMES.length); assert.equal(x.signal.w.length, SIGNAL_NAMES.length); assert.ok([...x.prior.w, ...x.signal.w].every(Number.isFinite));
});
test('live scoring: bounded score, levels on the right side, picks only at the entry', () => {
  const m = new SelfLearningModel('/nonexistent'), day = Math.floor(Date.parse('2026-12-23T03:45:00Z') / 1000); assert.equal(m.status().ready, true);
  const candles = []; for (const d of [3, 2, 1, 0]) for (let i = 0; i < (d ? 75 : 24); i++) { const c = 100 + (d ? 0 : i * 0.08); candles.push({ t: day - d * 86400 + i * 300, o: c, h: c + 0.1, l: c - 0.1, c: c + 0.05, v: d ? 1000 : 4000 }); }
  const daily = { atr: 2, pdh: 101, pdl: 99, pdc: 100, r5: 1, r20: 2, high52: 120, low52: 80 }, price = candles.at(-1).c;
  const go = (side, state) => m.scoreTrade({ analysis: { atr: 0.3, vwap: 101, ema20: 101, ema50: 100, score: 70, rvol: 3, dvwap: 0.8, structure: 'bull', bias: 'bull', zone: { top: 100, bot: 99 } }, plan: { side, state, setup: 'ORB LONG', kind: 'breakout', entry: price, stop: price - 0.4, conf: 80, riskPerShare: 0.4 }, candles, quote: { price, prevClose: 100 }, daily, nifty: { chg: 0.1, fromOpen: 0.1 }, now: day + 24 * 300 });
  const b = go('BUY', 'TRIGGERED'), s = go('SELL', 'TRIGGERED');
  for (const r of [b, s]) { assert.ok(Number.isFinite(r.z)); assert.ok(r.score >= 1 && r.score <= 99); assert.equal(r.levels.risk, 1); }
  assert.ok(b.levels.stop < price && b.levels.t2 > b.levels.t1 && s.levels.stop > price); assert.ok(b.z > s.z, 'with the move beats against it'); assert.equal(go('BUY', 'ARMED').pick, false);
});
