// Trains the Smart Picks model and measures it honestly.   node scripts/train-model.js [--offline]
// Writes DATA_DIR/ml_model.json (used by the app). Safe to run while the app is running.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { SECTOR_MAP } from '../lib/universe.js';
import { refresh, readBars } from '../lib/ml/history.js';
import { replayStock, session, groupDays, tradeOutcome, SQUARE_OFF } from '../lib/ml/replay.js';
import { dailyContext, measure, priorVector, signalVector, istDay, istMinute, PRIOR_NAMES, SIGNAL_NAMES } from '../lib/ml/features.js';
import { Moments, fitModel, scoreZ, summarise, clipNet, COST, STOP_ATR, PICK_Z } from '../lib/ml/model.js';
import { analyze } from '../lib/engine.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = process.env.DATA_DIR || path.join(ROOT, 'data');
const ML = path.join(DATA, 'ml'), CACHE = path.join(ML, 'cache'), SAMPLES = path.join(ML, 'samples');
const NIFTY = '^NSEI', iso = (d) => new Date(d * 86400000).toISOString().slice(0, 10);
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };

// ---- market-wide numbers per 5-minute bar: NIFTY and sector averages
function buildMarket(syms) {
  const market = new Map(), nifty = groupDays(session(readBars(CACHE, NIFTY, '5m') || []));
  let prev = null;
  for (const [, bars] of nifty) {
    if (prev) for (const k of bars) market.set(k.t, { nifty: { chg: (k.c / prev - 1) * 100, fromOpen: (k.c / bars[0].o - 1) * 100 }, sector: {}, n: {} });
    prev = bars.at(-1).c;
  }
  for (const s of syms) {
    let pc = null; const sec = SECTOR_MAP[s] || 'Others';
    for (const [, bars] of groupDays(session(readBars(CACHE, s, '5m') || []))) {
      if (pc) for (const k of bars) { const m = market.get(k.t); if (m) { m.sector[sec] = (m.sector[sec] || 0) + (k.c / pc - 1) * 100; m.n[sec] = (m.n[sec] || 0) + 1; } }
      pc = bars.at(-1).c;
    }
  }
  for (const m of market.values()) { for (const s in m.sector) m.sector[s] /= m.n[s]; delete m.n; }
  return market;
}

// ---- prior: two years of hourly bars, decisions after the 2nd and 3rd hour, both directions
function priorDays(syms) {
  const out = new Map(), nifty = groupDays(session(readBars(CACHE, NIFTY, '1h') || [])), nd = [...nifty.keys()];
  for (const s of syms) {
    const h = readBars(CACHE, s, '1h'), daily = readBars(CACHE, s, '1d'); if (!h || !daily) continue;
    const g = groupDays(session(h)), days = [...g.keys()].filter((d) => g.get(d).length >= 6);
    for (let q = 14; q < days.length; q++) {
      const d = days[q], b = g.get(d), n = nifty.get(d), np = nifty.get(nd[nd.indexOf(d) - 1]); if (!n || n.length < 6 || !np) continue;
      const ctx = dailyContext(daily, d); if (!ctx || Math.abs(b[0].o / ctx.pdc - 1) > 0.15) continue; // skip splits
      for (const hh of [2, 3]) {
        const seen = b.slice(0, hh), k = seen.at(-1), entry = b[hh].o, hi = Math.max(...seen.map((x) => x.h)), lo = Math.min(...seen.map((x) => x.l));
        let avg = 0; for (let z = q - 14; z < q; z++) avg += g.get(days[z]).slice(0, hh).reduce((a, x) => a + x.v, 0) / 14;
        const vol = seen.reduce((a, x) => a + x.v, 0), pos = (k.c - lo) / (hi - lo || 1), nc = (n[hh - 1].c / np.at(-1).c - 1) * 100, chg = (k.c / ctx.pdc - 1) * 100;
        for (const dir of [1, -1]) {
          const x = priorVector({ fo: ((k.c - b[0].o) / ctx.atr) * dir, chgA: ((k.c - ctx.pdc) / ctx.atr) * dir, gap: (b[0].o / ctx.pdc - 1) * 100 * dir, rvs: avg ? vol / avg : 1,
            pos: dir > 0 ? pos : 1 - pos, rng: (hi - lo) / ctx.atr, rs: (chg - nc) * dir, nfo: (n[hh - 1].c / n[0].o - 1) * 100 * dir, r5: ctx.r5 * dir, r20: ctx.r20 * dir, atrd: (ctx.atr / entry) * 100, dir });
          const { net } = tradeOutcome({ entry, dir, risk: ctx.atr * STOP_ATR, bars: b.slice(hh, 6), t1: 99, t2: 99 }); // hourly bars can't order targets
          if (!out.has(d)) out.set(d, new Moments(PRIOR_NAMES.length));
          out.get(d).add(x, clipNet(net));
        }
      }
    }
  }
  return out;
}

// ---- your journal: score each real signal with a model that had not seen that day
function journalRows(market) {
  const dir = path.join(DATA, 'journal'), rows = [];
  for (const f of fs.existsSync(dir) ? fs.readdirSync(dir).filter((x) => /^\d{4}-\d\d-\d\d\.json$/.test(x)) : []) {
    for (const s of readJson(path.join(dir, f), {}).signals || []) {
      const t = Math.floor(s.context.timestamp / 1000), minute = istMinute(t), day = istDay(t); if (!s.outcome.closed) continue;
      const row = { day, minute, net: s.outcome.r * (s.risk / s.entry) * 100 - COST }; rows.push(row);
      if (minute < 570 || minute > 870) continue;
      const by = groupDays(session(readBars(CACHE, s.sym, '5m') || [])), all = [...by.keys()], di = all.indexOf(day); if (di < 4) continue;
      const now = by.get(day).filter((k) => k.t + 300 <= t); if (now.length < 3) continue;
      const mk = market.get(now.at(-1).t), ctx = dailyContext(readBars(CACHE, s.sym, '1d'), day); if (!mk || !ctx) continue;
      const hist = all.slice(di - 4, di).flatMap((x) => by.get(x)), candles = hist.concat(now), prevClose = hist.at(-1).c, side = s.side === 'BUY' ? 1 : -1;
      const a = analyze(s.sym, candles, { price: s.entry, prevClose }, null), m = a && measure({ candles, prevClose, price: s.entry, daily: ctx, nifty: mk.nifty, dir: side }); if (!m) continue;
      row.px = priorVector(m); row.sx = signalVector(m, { analysis: a, plan: { setup: s.setup, entry: s.entry, stop: s.stop }, atr: ctx.atr, minute: minute - 555 });
      const bars = by.get(day).filter((k) => k.t >= t && istMinute(k.t) < SQUARE_OFF); if (bars.length > 1) row.wide = tradeOutcome({ entry: s.entry, dir: side, risk: ctx.atr * STOP_ATR, bars }).net;
    }
  }
  return rows;
}

if (!isMainThread) {
  const { mine, syms, days } = workerData, market = buildMarket(syms), out = [];
  for (const s of mine) {
    const candles = readBars(CACHE, s, '5m'), daily = readBars(CACHE, s, '1d'); if (!candles || !daily) continue;
    out.push(...replayStock({ sym: s, sector: SECTOR_MAP[s] || 'Others', candles, daily, market, days }));
  }
  parentPort.postMessage(out);
} else {
  const t0 = Date.now(), log = (m) => console.log(`[train ${((Date.now() - t0) / 1000).toFixed(0)}s] ${m}`), offline = process.argv.includes('--offline');
  const uni = readJson(path.join(DATA, 'fno-universe.json'), {}).universe?.map((x) => x.symbol) || Object.keys(SECTOR_MAP);
  const syms = [...new Set(uni)].sort();
  fs.mkdirSync(SAMPLES, { recursive: true });
  if (!offline) {
    const names = [...syms, NIFTY];
    const failed = await refresh(CACHE, names.flatMap((s) => [[s, '5m', '60d'], [s, '1d', '5y']]), 6) + await refresh(CACHE, names.map((s) => [s, '1h', '730d']), 24 * 7);
    log(`history ready${failed ? `, ${failed} files unavailable (recent listings have no 2-year history)` : ''}`);
  }

  // Replay only sessions that have not been replayed before; today counts once it is over.
  const nowS = Date.now() / 1000, today = istDay(nowS), done = istMinute(nowS) >= 935;
  const have = [...groupDays(session(readBars(CACHE, NIFTY, '5m') || []))].filter(([d, b]) => b.length > 60 && (d < today || done)).map(([d]) => d).slice(4);
  const days = have.filter((d) => !fs.existsSync(path.join(SAMPLES, `${iso(d)}.json`)));
  if (days.length) {
    const n = Math.max(1, Math.min(10, os.availableParallelism() - 2)), rows = [];
    await Promise.all(Array.from({ length: n }, (_, k) => new Promise((ok, no) => {
      const w = new Worker(fileURLToPath(import.meta.url), { workerData: { syms, days, mine: syms.filter((_, i) => i % n === k) } });
      w.on('message', (m) => { for (const r of m) rows.push(r); }); w.on('error', no); w.on('exit', ok);
    })));
    for (const d of days) { const r = rows.filter((x) => x.day === d); if (r.length) fs.writeFileSync(path.join(SAMPLES, `${iso(d)}.json`), JSON.stringify(r)); }
    log(`replayed ${days.length} new sessions, ${rows.length} signals`);
  }
  const samples = new Map(fs.readdirSync(SAMPLES).filter((f) => f.endsWith('.json')).sort().map((f) => { const r = readJson(path.join(SAMPLES, f), []); return [r[0]?.day, r]; }).filter(([d]) => d));
  const prior = priorDays(syms); log(`prior: ${prior.size} sessions of hourly data`);
  if (samples.size < 25 || prior.size < 100) { console.error('Not enough history to train.'); process.exit(1); }

  // Models fitted only on sessions before `day`.
  const sDays = [...samples.keys()].sort((a, b) => a - b), sm = new Map(), spm = new Map();
  for (const d of sDays) { const a = new Moments(SIGNAL_NAMES.length), b = new Moments(PRIOR_NAMES.length); for (const s of samples.get(d)) { a.add(s.sx, clipNet(s.net)); b.add(s.px, clipNet(s.net)); } sm.set(d, a); spm.set(d, b); }
  const sum = (map, p, before) => { const m = new Moments(p); for (const [d, x] of map) if (d < before) m.merge(x); return m; };
  const fitBefore = (day) => { const S = sum(sm, SIGNAL_NAMES.length, day), P = sum(spm, PRIOR_NAMES.length, day); return { model: fitModel(sum(prior, PRIOR_NAMES.length, day), S, P), means: { priorMean: Array.from(P.sx, (v) => +(v / P.n).toFixed(5)), signalMean: Array.from(S.sx, (v) => +(v / S.n).toFixed(5)) } }; };

  // ---- walk-forward: refit weekly, always tested on later days
  const start = 15, oos = [], byDayModel = new Map();
  for (let i = start; i < sDays.length; i += 5) {
    const { model } = fitBefore(sDays[i]);
    for (const d of sDays.slice(i, i + 5)) { byDayModel.set(d, model); for (const s of samples.get(d)) oos.push({ day: d, net: s.net, old: s.old, z: scoreZ(model, s.px, s.sx) }); }
  }
  const picks = (r) => r.filter((x) => x.z >= PICK_Z), oldP = (r) => r.filter((x) => x.old != null).map((x) => ({ day: x.day, net: x.old }));
  const recent = sDays.slice(-17)[0], block = (r) => ({ from: iso(Math.min(...r.map((x) => x.day))), to: iso(Math.max(...r.map((x) => x.day))), all: summarise(r), picks: summarise(picks(r)), old: summarise(oldP(r)) });
  const edges = [-Infinity, 0, 0.5, 1, 1.5, Infinity];
  const buckets = edges.slice(0, -1).map((lo, i) => ({ min: Number.isFinite(lo) ? lo : null, ...summarise(oos.filter((x) => x.z >= lo && x.z < edges[i + 1])) }));

  // ---- journal check
  const jr = journalRows(buildMarket(syms)), scored = jr.filter((r) => r.px && byDayModel.has(r.day)).map((r) => ({ ...r, z: scoreZ(byDayModel.get(r.day), r.px, r.sx) })), top = scored.filter((r) => r.z >= PICK_Z);
  const journal = { all: summarise(jr), preOpen: summarise(jr.filter((r) => r.minute < 570)), scored: summarise(scored), picks: summarise(top), picksWideStop: summarise(top.filter((r) => r.wide != null).map((r) => ({ day: r.day, net: r.wide }))) };

  const { model, means } = fitBefore(Infinity), all = block(oos), last = block(oos.filter((x) => x.day >= recent));
  const proven = all.picks.dayAvg > 0 && all.picks.t >= 2 && last.picks.avgNet > 0;
  const out = { version: 2, trainedAt: new Date().toISOString(), sessions: sDays.length, signals: [...samples.values()].reduce((t, r) => t + r.length, 0), priorSessions: prior.size, lastSession: iso(sDays.at(-1)),
    pickZ: PICK_Z, cost: COST, stopAtr: STOP_ATR, model, means, report: { proven, walkForward: all, recent: last, buckets, journal } };
  const target = path.join(DATA, 'ml_model.json'); fs.writeFileSync(`${target}.tmp`, JSON.stringify(out)); fs.renameSync(`${target}.tmp`, target);
  const line = (n, s) => console.log(`  ${n.padEnd(34)} n=${String(s.n).padStart(5)}  win ${s.winRate}%  net ${s.avgNet}%/trade  PF ${s.profitFactor}  t(day) ${s.t}`);
  for (const [n, b] of [['walk-forward', all], ['last 17 sessions', last]]) { console.log(`${n} ${b.from} → ${b.to}`); line('all signals', b.all); line('previous picker', b.old); line('new picks', b.picks); }
  console.log('your journal'); for (const [k, v] of Object.entries(journal)) line(k, v);
  console.log(`edge proven after costs: ${proven ? 'YES' : 'NO'}`); log(`saved ${target}`);
}
