// Endpoints for the market tools, watchlist and personal trade log. Returns false when the path is not handled here.
import { screen, SCREENS } from '../screener.js';
import { pivots } from '../levels.js';
import { summarise, smile } from '../options.js';
import { completeDaily, istDay } from '../ml/features.js';

const send = (res, code, body) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); return true; };
async function body(req, max = 16384) { let s = ''; for await (const c of req) { s += c; if (s.length > max) throw new Error('too large'); } return JSON.parse(s || '{}'); }
const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));

// Validates a trade; returns { error } or { row }.
export function cleanTrade(t, known) {
  t ??= {};
  const sym = String(t.sym || '').trim().toUpperCase(), pos = (v) => Number.isFinite(+v) && +v > 0;
  if (!known(sym)) return { error: 'Unknown symbol' };
  if (t.side !== 'BUY' && t.side !== 'SELL') return { error: 'Side must be BUY or SELL' };
  if (!pos(t.qty) || !pos(t.entry)) return { error: 'Quantity and entry must be above zero' };
  if (!isDate(t.opened)) return { error: 'Entry date is required' };
  const closed = t.exit != null && t.exit !== ''; if (closed && !pos(t.exit)) return { error: 'Exit must be above zero' };
  if (closed && t.closed && !isDate(t.closed)) return { error: 'Exit date is not valid' };
  return { row: { sym, side: t.side, qty: +t.qty, entry: +t.entry, exit: closed ? +t.exit : null, opened: t.opened, closed: closed ? t.closed || new Date(Date.now() + 19800000).toISOString().slice(0, 10) : null, note: String(t.note || '').slice(0, 500) } };
}

export function makeExtraRoutes({ db, market, getState, known }) {
  const user = 'owner';
  const watch = () => db.prepare('SELECT sym FROM watchlist WHERE user = ? ORDER BY sym').all(user).map((r) => r.sym);
  const trades = () => db.prepare('SELECT * FROM trades WHERE user = ? ORDER BY opened DESC, id DESC').all(user);
  return async function handle(req, res, url) {
    const [, api, name, rawArg] = url.pathname.split('/'); if (api !== 'api') return false;
    let arg; try { arg = decodeURIComponent(rawArg || ''); } catch { return send(res, 400, { error: 'bad path' }); }
    const write = req.method !== 'GET';
    // A JSON content type forces a CORS preflight, so other websites cannot write to this server.
    if (write && ['watchlist', 'trades'].includes(name) && !req.headers['content-type']?.startsWith('application/json')) return send(res, 415, { error: 'JSON only' });

    if (name === 'screener') {
      if (!arg) return send(res, 200, Object.entries(SCREENS).map(([id, s]) => ({ id, label: s.label, note: s.note, count: screen(id, getState().stocks, market.ctx).length })));
      const rows = screen(arg, getState().stocks, market.ctx); return send(res, rows ? 200 : 404, rows || { error: 'unknown screen' });
    }
    if (name === 'fo') return send(res, 200, { day: market.fo?.day || null, ban: market.ban, stocks: getState().stocks.map((r) => { const { dailyCtx, ...x } = market.ctx.get(r.sym) || {}; return { sym: r.sym, name: r.name, sector: r.sector, price: r.price, chg: r.chg, ...x }; }), indices: market.fo ? Object.fromEntries(['NIFTY', 'BANKNIFTY', 'FINNIFTY', 'MIDCPNIFTY', 'NIFTYNXT50'].filter((i) => market.fo.futures[i]).map((i) => [i, { futures: market.fo.futures[i], expiries: Object.keys(market.fo.chains[i]?.expiries || {}) }])) : {} });
    if (name === 'options') {
      const c = market.fo && Object.hasOwn(market.fo.chains, arg) ? market.fo.chains[arg] : null; if (!c) return send(res, 404, { error: 'No option chain for this symbol yet' });
      const expiries = Object.keys(c.expiries), want = url.searchParams.get('expiry'), e = expiries.includes(want) ? want : expiries.find((x) => x > market.fo.day) || expiries.at(-1);
      return send(res, 200, { sym: arg, day: market.fo.day, spot: c.spot, lot: c.lot, expiry: e, expiries, summary: summarise(c.expiries[e], c.spot), smile: smile(c.expiries[e], c.spot, e, Date.parse(`${market.fo.day}T15:30:00+05:30`)), chain: c.expiries[e], history: db.prepare('SELECT * FROM chain WHERE idx = ? ORDER BY ts').all(arg), symbols: arg === 'NIFTY' ? Object.keys(market.fo.chains) : undefined });
    }
    if (name === 'pivots') { const k = market.lastDay({ NIFTY: '^NSEI', BANKNIFTY: '^NSEBANK' }[arg] || arg); return k ? send(res, 200, { sym: arg, day: new Date(istDay(k.t) * 86400000).toISOString().slice(0, 10), bar: { o: k.o, h: k.h, l: k.l, c: k.c }, recent: market.recentDays({ NIFTY: '^NSEI', BANKNIFTY: '^NSEBANK' }[arg] || arg, Math.min(60, Math.max(1, Number(url.searchParams.get('days')) || 10))), ...pivots(k) }) : send(res, 404, { error: 'No daily bars yet' }); }
    if (name === 'flows') return send(res, 200, db.prepare('SELECT * FROM flows ORDER BY day DESC, who LIMIT 120').all());
    if (name === 'vix') return send(res, 200, completeDaily(market.daily.get('^INDIAVIX'), market.candles('^INDIAVIX'), istDay(Date.now() / 1000)).slice(-250).map((k) => ({ t: k.t, c: k.c, h: k.h, l: k.l })));
    if (name === 'global') return market.global().then((r) => send(res, 200, r), (e) => send(res, 503, { error: e.message }));
    if (name === 'calendar') return send(res, 200, { holidays: market.holidays, errors: market.errors });
    if (name === 'radar') return send(res, 200, db.prepare('SELECT * FROM radar WHERE day = (SELECT max(day) FROM radar) ORDER BY first_at DESC, sym').all());

    if (name === 'watchlist') {
      if (req.method === 'PUT') {
        const b = await body(req).catch(() => null); if (!Array.isArray(b?.symbols)) return send(res, 400, { error: 'symbols[] required' });
        const list = [...new Set(b.symbols.map(String))].filter(known).slice(0, 250), add = db.prepare('INSERT OR IGNORE INTO watchlist VALUES (?,?)');
        db.prepare('DELETE FROM watchlist WHERE user = ?').run(user); for (const s of list) add.run(user, s);
      }
      return send(res, 200, watch());
    }
    if (name === 'trades') {
      if (req.method === 'POST' || req.method === 'PUT') {
        const { row: t, error } = cleanTrade(await body(req).catch(() => null), known); if (error) return send(res, 400, { error });
        if (req.method === 'POST') db.prepare('INSERT INTO trades (user, sym, side, qty, entry, exit, opened, closed, note) VALUES (?,?,?,?,?,?,?,?,?)').run(user, t.sym, t.side, t.qty, t.entry, t.exit, t.opened, t.closed, t.note);
        else if (!db.prepare('UPDATE trades SET sym=?, side=?, qty=?, entry=?, exit=?, opened=?, closed=?, note=? WHERE id=? AND user=?').run(t.sym, t.side, t.qty, t.entry, t.exit, t.opened, t.closed, t.note, Number(arg), user).changes) return send(res, 404, { error: 'No such trade' });
      } else if (req.method === 'DELETE') db.prepare('DELETE FROM trades WHERE id=? AND user=?').run(Number(arg), user);
      return send(res, 200, trades());
    }
    return false;
  };
}
