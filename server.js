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

const ROOT = path.dirname(fileURLToPath(import.meta.url));
// minimal .env loader (UPSTOX_API_KEY, UPSTOX_API_SECRET, UPSTOX_REDIRECT_URI, PORT)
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

// ---- market clock (IST) -------------------------------------------------
function marketStatus(now = new Date()) {
  const ist = new Date(now.getTime() + (330 + now.getTimezoneOffset()) * 60000);
  const d = ist.getDay(), m = ist.getHours() * 60 + ist.getMinutes();
  if (d === 0 || d === 6) return 'closed';
  if (m >= 555 && m < 930) return 'open';
  if (m >= 540 && m < 555) return 'pre-open';
  return 'closed';
}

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

  signals.update(rows);

  const idx = {};
  for (const [name, y] of Object.entries(INDICES)) {
    const q = feed.quotes.get(y);
    if (q) idx[name] = { price: q.price, chg: ((q.price - q.prevClose) / q.prevClose) * 100 };
  }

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
    oi: oi.status(), session: sessionPhase(), signals: signals.summary(),
    indices: idx, stocks: rows,
  };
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
  const url = new URL(req.url, 'http://x');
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
    // Compute sector momentum map from current state stocks
    const sectorMap = new Map();
    for (const r of (state.stocks || [])) {
      const cur = sectorMap.get(r.sector) || { sum: 0, count: 0 };
      cur.sum += r.chg;
      cur.count++;
      sectorMap.set(r.sector, cur);
    }
    const sectorMom = new Map();
    for (const [sec, cur] of sectorMap.entries()) {
      sectorMom.set(sec, cur.count ? cur.sum / cur.count : 0);
    }
    const picks = mlModel.getSmartPicks(state.stocks || [], sectorMom);
    return json(res, { picks, weights: mlModel.weights, count: picks.length });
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
      summary: signals.summary(), list: signals.list, session: sessionPhase(),
      plans: state.stocks.filter((r) => r.plan).map((r) => ({ sym: r.sym, sector: r.sector, price: r.price, chg: r.chg, score: r.score, ...r.plan })),
      replay: replay.sort((x, y) => y.r - x.r),
      replaySummary: { trades: replay.length, closed: done.length, wins, losses: done.length - wins, winRate: done.length ? Math.round((wins / done.length) * 100) : null, totalR: +replay.reduce((t, x) => t + x.r, 0).toFixed(2), avgR: replay.length ? +(replay.reduce((t, x) => t + x.r, 0) / replay.length).toFixed(2) : 0 },
    });
  }
  if (url.pathname === '/auth/upstox') {
    if (!oi.configured) { res.writeHead(400, { 'Content-Type': 'text/plain' }); return res.end('Add UPSTOX_API_KEY and UPSTOX_API_SECRET to .env, then restart.'); }
    res.writeHead(302, { Location: oi.authUrl() }); return res.end();
  }
  if (url.pathname === '/auth/upstox/callback') {
    const code = url.searchParams.get('code');
    oi.exchangeCode(code || '')
      .then(() => { res.writeHead(302, { Location: '/?upstox=connected' }); res.end(); })
      .catch((e) => { res.writeHead(400, { 'Content-Type': 'text/plain' }); res.end(`Upstox login failed: ${e.message}`); });
    return;
  }
  if (url.pathname === '/auth/upstox/logout') { oi.logout(); res.writeHead(302, { Location: '/' }); return res.end(); }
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
});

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

  const DATA = path.join(ROOT, 'data');
  fs.mkdirSync(DATA, { recursive: true });
  feed    = new Feed([...stocks.map((s) => s.sym), ...Object.values(INDICES)]);
  signals = new SignalTracker(DATA);
  journal = new Journal(DATA);
  mlModel = new SelfLearningModel(DATA);
  mlModel.train(); // Train on historical journal data on startup
  logos   = new Logos(path.join(DATA, 'logos'));

  // Run initial background sync for fno-universe.json & last-sync.txt
  checkAndSyncUniverse(DATA);
  // Schedule daily sync check after market hours (every 6 hours)
  setInterval(() => checkAndSyncUniverse(DATA), 6 * 60 * 60 * 1000);
  plans   = new Map();
  oi      = new OpenInterest(stocks.map((s) => s.sym), {
    apiKey: process.env.UPSTOX_API_KEY, apiSecret: process.env.UPSTOX_API_SECRET,
    redirectUri: process.env.UPSTOX_REDIRECT_URI || `http://localhost:${PORT}/auth/upstox/callback`,
    tokenFile: path.join(ROOT, '.upstox-token.json'),
  });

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

  rebuild();
  setInterval(() => { rebuild(); broadcast('state', state); }, 1000);
  setInterval(() => broadcast('flow', flowPayload()), 15000);
  server.listen(PORT, () => console.log(`OrderUnlock running -> http://localhost:${PORT}`));
})();