// OrderUnlock server: live NSE feed -> order block engine -> SSE stream (1s).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { INDICES, fetchAllStocks } from './lib/universe.js';
import { Feed } from './lib/feed.js';
import { analyze, seriesFor, profile } from './lib/engine.js';
import { OpenInterest } from './lib/oi.js';
import { buildPlan, sessionPhase, replayORB } from './lib/plans.js';
import { SignalTracker } from './lib/signals.js';
import { Journal } from './lib/journal.js';
import { SelfLearningModel } from './lib/ml_picker.js';
import { checkAndSyncUniverse } from './lib/sync_service.js';
import { Logos } from './lib/logos.js';
import { openDb } from './lib/db.js';
import { MarketData, todayIso } from './lib/market.js';
import { makeExtraRoutes } from './lib/routes/extra.js';
import { detect, record } from './lib/momentum.js';
import { makeProRoutes } from './lib/routes/pro.js';
import { OrderFlow } from './lib/orderflow.js';
import { Stream, EX } from './lib/stream.js';
import { LiveOptions } from './lib/live_options.js';
import { loadInstruments, nearFuture } from './lib/instruments.js';
import { pacer } from './lib/ml/bars.js';
import { DailyPicker } from './lib/daily_pick.js';
import { telegram } from './lib/notify.js';
import { completeDaily, dailyContext, istDay } from './lib/ml/features.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
// minimal .env loader (ANGEL_API_KEY, ANGEL_CLIENT_CODE, ANGEL_PASSWORD, ANGEL_TOTP_SECRET, PORT)
try {
  for (const line of fs.readFileSync(path.join(ROOT, '.env'), 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
} catch {}
const PORT = Number(process.env.PORT) || 4173;
const CONTENDERS = 24;

// All feed/OI instances are created inside the async init after the universe is fetched.
/** @type {Array<{sym:string,sector:string}>} */ let stocks;
/** @type {Map<string,string>} */               let sectorOf;
/** @type {import('./lib/feed.js').Feed} */      let feed;
/** @type {import('./lib/oi.js').OpenInterest}*/ let oi;
/** @type {import('./lib/signals.js').SignalTracker} */ let signals;
/** @type {import('./lib/journal.js').Journal} */       let journal;
/** @type {import('./lib/ml_picker.js').SelfLearningModel} */ let mlModel;
/** @type {import('./lib/logos.js').Logos} */   let logos;
/** @type {Map<string,any>} */                  let plans;
/** @type {MarketData} */                       let market;
/** @type {SignalTracker} */                    let smart;   // outcomes of the Smart Picks themselves
let extraRoutes = null, proRoutes = null;
/** @type {Stream} */ let stream; /** @type {OrderFlow} */ let orderflow; /** @type {Stream} */ let futStream; /** @type {OrderFlow} */ let futflow; /** @type {LiveOptions} */ let liveOptions; /** @type {DailyPicker} */ let picker;
let instruments = null; // Angel One tokens for shares and options
const VIX = '^INDIAVIX';

// ---- market clock (IST) -------------------------------------------------
function marketStatus(now = new Date()) {
  const ist = new Date(now.getTime() + (330 + now.getTimezoneOffset()) * 60000);
  const d = ist.getDay(), m = ist.getHours() * 60 + ist.getMinutes();
  if (d === 0 || d === 6 || market?.isHoliday(todayIso())) return 'closed';
  if (m >= 555 && m < 930) return 'open';
  if (m >= 540 && m < 555) return 'pre-open';
  return 'closed';
}

const phaseNow = () => (market?.isHoliday(todayIso()) ? { ...sessionPhase(), id: 'closed', label: 'Market holiday', tip: 'NSE is closed today.', canEnter: false } : sessionPhase());

// ---- state -------------------------------------------------------------
let state = { ts: 0, stocks: [] };
const analysis = new Map();

const downsample = (arr, step) => arr.filter((_, i) => i % step === 0 || i === arr.length - 1);

function rebuild() {
  const rows = [];
  for (const { sym, sector } of stocks) {
    const q = feed.quotes.get(sym);
    if (!q) continue;
    const o = oi.data.get(sym);
    const a = analyze(sym, feed.candles.get(sym), q, o);
    if (a) analysis.set(sym, a);
    const prev = analysis.get(sym);
    rows.push({
      sym, sector, name: feed.names.get(sym) || sym,
      price: q.price, prev: q.prevClose, chg: ((q.price - q.prevClose) / q.prevClose) * 100,
      tickDir: Math.sign(q.price - q.prevPrice),
      ...(o && o.oi != null ? { oi: o.oi, prevOI: o.prevOI, dOI: o.dOI, dOIpct: o.dOIpct, buildup: o.buildup, fut: o.fut, futChg: o.futChg, lot: oi.contracts.get(sym)?.lot } : {}),
      ...(prev ? {
        score: prev.score, bias: prev.bias, tag: prev.tag, pattern: prev.pattern, rule: prev.rule,
        zone: prev.zone, R: prev.R, S: prev.S, rr: prev.rr, stop: prev.stop, target: prev.target,
        vwap: prev.vwap, dvwap: prev.dvwap, rvol: prev.rvol, structure: prev.structure,
        dayHigh: prev.dayHigh, dayLow: prev.dayLow,
      } : { score: 0, bias: 'neutral' }),
    });
  }

  // Calculate sector momentum (average % change per sector)
  const sectorMomentum = new Map();
  for (const row of rows) {
    if (!sectorMomentum.has(row.sector)) {
      sectorMomentum.set(row.sector, { sum: 0, count: 0 });
    }
    const stat = sectorMomentum.get(row.sector);
    stat.sum += row.chg;
    stat.count += 1;
  }
  for (const [sector, stat] of sectorMomentum.entries()) {
    sectorMomentum.set(sector, stat.sum / stat.count);
  }

  // Build plans with sector momentum
  for (const row of rows) {
    const sectorAvg = sectorMomentum.get(row.sector) || 0;
    const pl = analysis.get(row.sym) ? buildPlan(analysis.get(row.sym), feed.candles.get(row.sym), feed.quotes.get(row.sym), oi.data.get(row.sym), Date.now() / 1000, row.sector, sectorAvg) : null;
    if (pl) {
      plans.set(row.sym, pl);
      row.plan = (({ setup, side, state, entry, stop, t1, t2, rr, conf, action }) => ({ setup, side, state, entry, stop, t1, t2, rr, conf, action }))(pl.plan);
    }
  }
  // Rank each side by conviction.
  const bulls = rows.filter((r) => r.score > 0).sort((a, b) => b.score - a.score);
  const bears = rows.filter((r) => r.score < 0).sort((a, b) => a.score - b.score);
  for (const r of rows) { r.status = 'HERD'; r.rank = null; r.side = null; }
  bulls.forEach((r, i) => { r.rank = i + 1; r.side = 'bull'; r.status = i === 0 ? 'TOP' : i < CONTENDERS ? 'CONTENDER' : 'HERD'; });
  bears.forEach((r, i) => { r.rank = i + 1; r.side = 'bear'; r.status = i === 0 ? 'TOP' : i < CONTENDERS ? 'CONTENDER' : 'HERD'; });
  for (const r of [...bulls.slice(0, CONTENDERS), ...bears.slice(0, CONTENDERS)]) {
    const cs = feed.candles.get(r.sym);
    if (cs) r.profile = profile(cs.slice(-75), 20);
  }

  // Score live plans with the Smart Picks model.
  const prevOf = (y, q) => market.indexPrev(y, istDay(q.ts)) || q.prevClose;
  const nq = feed.quotes.get(INDICES.NIFTY), nifty = nq?.closes.length ? { chg: (nq.price / prevOf(INDICES.NIFTY, nq) - 1) * 100, fromOpen: (nq.price / nq.closes[0] - 1) * 100 } : null;
  for (const row of rows) {
    if (row.plan?.state !== 'TRIGGERED' && row.plan?.state !== 'ARMED') continue;
    const candles = feed.candles.get(row.sym);
    row.ml = mlModel.scoreTrade({ analysis: analysis.get(row.sym), plan: row.plan, candles, quote: feed.quotes.get(row.sym), daily: dailyFor(row.sym, istDay(candles.at(-1).t)), nifty });
  }
  signals.update(rows);
  smart.update(rows.map((r) => (r.ml?.pick ? { sym: r.sym, price: r.price, ml: r.ml, plan: { setup: r.plan.setup, side: r.plan.side, state: 'TRIGGERED', conf: 100, stop: r.ml.levels.stop, t1: r.ml.levels.t1, t2: r.ml.levels.t2, riskPerShare: r.ml.levels.risk } } : { sym: r.sym, price: r.price })));

  const idx = {};
  for (const [name, y] of Object.entries(INDICES)) {
    const q = feed.quotes.get(y);
    if (q) { const p = prevOf(y, q); idx[name] = { price: q.price, chg: (q.price / p - 1) * 100 }; }
  }

  const vix = feed.quotes.get(VIX);

  // ---- journal: record signals + plans (throttled) ----------------------
  journal.recordSignals(signals.list, feed.quotes, idx, sectorOf);
  if (!rebuild._planTick) rebuild._planTick = 0;
  if (++rebuild._planTick % 60 === 0) {             // every ~60 s
    journal.recordPlans(rows, idx);
  }
  if (!rebuild._snapTick) rebuild._snapTick = 0;
  if (++rebuild._snapTick % 900 === 0) {             // every ~15 min
    journal.recordSnapshot(rows, idx);
  }

  state = {
    ts: Date.now(), market: marketStatus(), lastTick: feed.lastTick,
    asOf: Math.max(0, ...rows.map((r) => feed.quotes.get(r.sym).ts)) * 1000,
    counts: { total: rows.length, bull: bulls.length, bear: bears.length },
    oi: oi.status(), feed: stream?.status(), session: phaseNow(), signals: signals.summary(),
    indices: idx, vix: vix ? { price: vix.price, chg: (vix.price / prevOf(VIX, vix) - 1) * 100 } : null, stocks: rows,
  };
}

// Daily context per stock, computed once per session day.
const dailyCache = new Map();
function dailyFor(sym, day) {
  const bars = market.daily.get(sym), c = dailyCache.get(sym);
  if (c && c.day === day && c.bars === bars) return c.ctx;
  const ctx = dailyContext(completeDaily(bars, feed.candles.get(sym), day), day); dailyCache.set(sym, { day, bars, ctx }); return ctx;
}

function flowPayload() {
  const out = {};
  for (const { sym } of stocks) {
    const q = feed.quotes.get(sym);
    if (!q || !q.closes.length) continue;
    const t = downsample(q.times, 3), c = downsample(q.closes, 3);
    out[sym] = { t, p: c.map((v) => +(((v - q.prevClose) / q.prevClose) * 100).toFixed(3)) };
  }
  return out;
}

// ---- http ---------------------------------------------------------------
const clients = new Set();
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json' };

function json(res, body) {
  res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

const server = http.createServer((req, res) => {
  route(req, res).catch((e) => { console.warn('request failed:', e.message); if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json' }); res.end('{"error":"internal error"}'); });
});
async function route(req, res) {
  const url = new URL(req.url, 'http://x');
  if (extraRoutes && await extraRoutes(req, res, url)) return;
  if (proRoutes && await proRoutes(req, res, url)) return;
  if (url.pathname === '/api/stream') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
    res.write(`event: state\ndata: ${JSON.stringify(state)}\n\n`);
    res.write(`event: flow\ndata: ${JSON.stringify(flowPayload())}\n\n`);
    clients.add(res);
    req.on('close', () => clients.delete(res));
    return;
  }
  if (url.pathname === '/api/state') return json(res, state);
  if (url.pathname.startsWith('/logo/')) {
    const sym = decodeURIComponent(url.pathname.slice(6)).toUpperCase();
    logos.get(sym).then(({ type, body }) => { res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'public, max-age=604800' }); res.end(body); });
    return;
  }
  if (url.pathname === '/api/smart-picks') {
    const view = (r) => ({ sym: r.sym, name: r.name, sector: r.sector, price: r.price, chg: r.chg, plan: r.plan, ml: r.ml, similar: mlModel.similar(r.ml.z), ban: !!market.ctx.get(r.sym)?.ban });
    const picks = mlModel.getSmartPicks(state.stocks);
    const near = state.stocks.filter((r) => r.ml && !r.ml.pick && r.ml.z >= 0.5).sort((x, y) => y.ml.z - x.ml.z).slice(0, 10);
    const cost = mlModel.status().cost ?? 0;
    const today = smart.list.map((t) => ({ sym: t.sym, setup: t.setup, side: t.side, at: t.at, entry: t.entry, stop: t.stop, t1: t.t1, exit: t.exit, status: t.status, closed: !!t.closed, z: t.z, r: t.r, net: +(t.r * (t.risk / t.entry) * 100 - cost).toFixed(2) }));
    return json(res, { picks: picks.map(view), near: near.map(view), today, date: smart.date, model: mlModel.status(), session: phaseNow(), count: picks.length });
  }
  if (url.pathname === '/api/journal') {
    const date = url.searchParams.get('date') || journal.date;
    const day = journal.getDay(date);
    return json(res, { date, days: journal.listDays(), day, stats: journal.getStats() });
  }
  if (url.pathname === '/api/journal/export') {
    const rows = journal.exportTrainingData();
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify(rows, null, 2));
  }
  if (url.pathname === '/api/signals') {
    const replay = [];
    for (const { sym, sector } of stocks) {
      const a = analysis.get(sym), rp = a && replayORB(feed.candles.get(sym), a.atr);
      if (rp && rp.side) replay.push({ sym, sector, ...rp });
    }
    const done = replay.filter((x) => !/RUNNING/.test(x.outcome));
    const wins = done.filter((x) => x.r > 0).length;
    return json(res, {
      summary: signals.summary(), list: signals.list, session: phaseNow(),
      plans: state.stocks.filter((r) => r.plan).map((r) => ({ sym: r.sym, sector: r.sector, price: r.price, chg: r.chg, score: r.score, ...r.plan })),
      replay: replay.sort((x, y) => y.r - x.r),
      replaySummary: { trades: replay.length, closed: done.length, wins, losses: done.length - wins, winRate: done.length ? Math.round((wins / done.length) * 100) : null, totalR: +replay.reduce((t, x) => t + x.r, 0).toFixed(2), avgR: replay.length ? +(replay.reduce((t, x) => t + x.r, 0) / replay.length).toFixed(2) : 0 },
    });
  }
  if (url.pathname === '/api/oi/status') return json(res, oi.status());
  if (url.pathname === '/auth/angel/login') {
    oi.login()
      .then(() => { res.writeHead(302, { Location: '/#settings' }); res.end(); })
      .catch((e) => { res.writeHead(400, { 'Content-Type': 'text/plain' }); res.end(`Angel One login failed: ${e.message}`); });
    return;
  }
  if (url.pathname === '/auth/angel/logout') { oi.logout(); res.writeHead(302, { Location: '/' }); return res.end(); }
  if (url.pathname === '/api/flow') return json(res, flowPayload());
  if (url.pathname.startsWith('/api/stock/')) {
    const sym = decodeURIComponent(url.pathname.slice(11));
    const cs = feed.candles.get(sym), q = feed.quotes.get(sym);
    if (!cs || !q) { res.writeHead(404); return res.end('{}'); }
    return json(res, {
      sym, name: feed.names.get(sym) || sym, sector: sectorOf.get(sym),
      analysis: analysis.get(sym) || null,
      plan: plans.get(sym) || null,
      replay: analysis.get(sym) ? replayORB(cs, analysis.get(sym).atr) : null,
      series: seriesFor(cs, Number(url.searchParams.get('bars')) || 75),
      intraday: { t: q.times, c: q.closes, prev: q.prevClose },
    });
  }
  let file = path.join(ROOT, 'public', url.pathname === '/' ? 'index.html' : url.pathname);
  if (!file.startsWith(path.join(ROOT, 'public'))) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, buf) => {
    if (err) { // SPA fallback
      return fs.readFile(path.join(ROOT, 'public', 'index.html'), (_, b2) => { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(b2); });
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(buf);
  });
}

function broadcast(event, data) {
  const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const c of clients) c.write(msg);
}

(async () => {
  console.log('OrderUnlock: loading NSE universe...');

  // Fetch live F&O universe from Angel scrip master (falls back to hardcoded on error).
  stocks = await fetchAllStocks();
  sectorOf = new Map(stocks.map((s) => [s.sym, s.sector]));
  console.log(`F&O universe: ${stocks.length} symbols`);

  const DATA = process.env.DATA_DIR || path.join(ROOT, 'data');
  fs.mkdirSync(DATA, { recursive: true });
  feed    = new Feed([...stocks.map((s) => s.sym), ...Object.values(INDICES), VIX]);
  signals = new SignalTracker(DATA);
  journal = new Journal(DATA);
  mlModel = new SelfLearningModel(DATA);
  smart   = new SignalTracker(path.join(DATA, 'smart'));
  const db = openDb(DATA);
  market  = new MarketData({ db, dataDir: DATA, symbols: stocks.map((s) => s.sym), candles: (s) => feed.candles.get(s) });
  market.loadDaily();
  extraRoutes = makeExtraRoutes({ db, market, getState: () => state, known: (s) => sectorOf.has(s) });
  logos   = new Logos(path.join(DATA, 'logos'));

  // Run initial background sync for fno-universe.json & last-sync.txt
  checkAndSyncUniverse(DATA);
  // Schedule daily sync check after market hours (every 6 hours)
  setInterval(() => checkAndSyncUniverse(DATA), 6 * 60 * 60 * 1000);
  plans   = new Map();
  oi      = new OpenInterest(stocks.map((s) => s.sym), {
    apiKey: process.env.ANGEL_API_KEY, clientCode: process.env.ANGEL_CLIENT_CODE,
    password: process.env.ANGEL_PASSWORD, totpSecret: process.env.ANGEL_TOTP_SECRET,
    tokenFile: path.join(ROOT, '.angel-session.json'),
  });

  // Live order feed (needs Angel One). It runs on trading days from 08:55 to 15:45.
  const known = (s) => sectorOf.has(s);
  stream = new Stream(oi.session); orderflow = new OrderFlow(path.join(DATA, 'flow'));
  // Futures use their own connection (Angel One allows three), so neither one carries too many instruments.
  futStream = new Stream(oi.session); futflow = new OrderFlow(path.join(DATA, 'flow'), { name: 'fut' });
  const spot = (s) => feed.quotes.get(INDICES[s] || s)?.price;
  liveOptions = new LiveOptions({ stream, db, getIns: () => instruments, spot, eod: () => market.fo });
  picker = new DailyPicker({ dataDir: DATA, db, market, feed, live: liveOptions, flow: orderflow, sectorOf: () => sectorOf, notify: telegram(), stocks: () => stocks.map((x) => x.sym), niftySym: INDICES.NIFTY });
  proRoutes = makeProRoutes({ db, market, getState: () => state, known, feed, flow: orderflow, futflow, stream, futStream, live: liveOptions, session: oi.session, turn: pacer(700), getIns: () => instruments, picker });
  const symOf = new Map(), futOf = new Map();
  stream.on((q) => { if (q.ex !== EX.NSE) return; const s = symOf.get(q.token); if (s) orderflow.tick(s, q, Date.now()); });
  futStream.on((q) => { const s = futOf.get(q.token); if (s) futflow.tick(s, q, Date.now()); });
  const watchFutures = () => { const near = [...(instruments?.fut.keys() || [])].map((s) => [nearFuture(instruments, s, todayIso()), s]).filter(([f]) => f); futOf.clear(); for (const [f, s] of near) futOf.set(f.token, s); futStream.subscribe('futures', EX.NFO, [...futOf.keys()]); };
  const loadIns = async () => { try { instruments = await loadInstruments(known); symOf.clear(); for (const [s, t] of instruments.eq) symOf.set(t, s); stream.subscribe('shares', EX.NSE, [...symOf.keys()]); watchFutures(); } catch (e) { console.warn('Instrument list:', e.message); setTimeout(loadIns, 5 * 60000); } };
  loadIns(); setInterval(loadIns, 12 * 3600000);

  const boot = await feed.bootstrap();
  console.log(`Live symbols: ${boot.live}. Dropped: ${boot.dropped.join(', ') || 'none'}`);
  feed.runSpark();
  feed.runCandles();
  oi.run().catch((e) => console.warn('OI feed stopped:', e.message));

  // Schedule periodic universe updates (every 6 hours).
  // Feed/OI can't be hot-swapped, so we just refresh stocks/sectorOf for the
  // rebuild() loop; newly added symbols get picked up on the next restart.
  setInterval(async () => {
    try {
      const next = await fetchAllStocks();
      stocks  = next;
      sectorOf = new Map(stocks.map((s) => [s.sym, s.sector]));
      console.log(`Universe refreshed: ${stocks.length} symbols`);
    } catch (e) {
      console.warn('Universe refresh failed:', e.message);
    }
  }, 6 * 60 * 60 * 1000);

  market.start();
  const learn = () => mlModel.maybeTrain({ isTradingDay: (d) => market.isTradingDay(d) });
  setTimeout(learn, 5 * 60000); setInterval(learn, 15 * 60000); // retrains itself after each session

  // Every minute: day-open context for the gap screens, and the momentum radar.
  const minute = () => {
    const live = marketStatus() === 'open';
    for (const { sym } of stocks) {
      const cs = feed.candles.get(sym), q = feed.quotes.get(sym); if (!cs?.length || !q) continue;
      const day = istDay(cs.at(-1).t), first = cs.find((k) => istDay(k.t) === day);
      market.ctx.set(sym, { ...market.ctx.get(sym), open: first.o });
      if (live) record(db, todayIso(), sym, detect(cs), q.price);
    }
  };
  minute(); setInterval(minute, 60000);

  let soon = null; const feedClock = () => {
    clearTimeout(soon);
    const d = new Date(Date.now() + 19800000), m = d.getUTCHours() * 60 + d.getUTCMinutes(), on = oi.configured && market.isTradingDay(todayIso()) && m >= 535 && m < 945;
    if (on) { stream.start(); if (stream.state === 'live') { watchFutures(); futStream.start(); } else if (futStream.stopped && stream.state === 'connecting') soon = setTimeout(feedClock, 2000); } // one login at a time
    else for (const s of [stream, futStream]) if (s.state !== 'off') s.stop();
    if (on && instruments) { for (const s of ['NIFTY', 'BANKNIFTY']) liveOptions.watch(s, todayIso()); if (marketStatus() === 'open') liveOptions.record(); }
    for (const f of [orderflow, futflow]) { if (m >= 935 || f.day < todayIso()) f.archive(); f.save(); }
  };
  feedClock(); setInterval(feedClock, 30000);
  setInterval(() => picker.step(), 5000);

  rebuild();
  setInterval(() => { rebuild(); broadcast('state', state); }, 1000);
  setInterval(() => broadcast('flow', flowPayload()), 15000);
  server.listen(PORT, process.env.HOST || '127.0.0.1', () => console.log(`OrderUnlock running -> http://localhost:${PORT}`));
})();