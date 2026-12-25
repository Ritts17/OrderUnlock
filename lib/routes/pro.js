// Endpoints for order flow, live options, sector rotation, pre-market, money flow and the daily option pick.
import { rotation } from '../rotation.js';
import { summarise, smile } from '../options.js';
import { aggregate, coveredBlocks, estimate, merge, dayOf } from '../orderflow.js';
import { profile, SIGNALS, study, summary, zones } from '../flow_signals.js';
import { nearFuture } from '../instruments.js';
import { fetchBars } from '../ml/history.js';
import { angelCandles } from '../ml/bars.js';
import { loadPreopen } from '../nse.js';
import { todayIso } from '../market.js';

const send = (res, code, body) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); return true; };
const iso = (t) => new Date((t + 19800) * 1000).toISOString().slice(0, 10);
export function regroup(bars, sec) { const out = []; for (const k of bars) { const t = Math.floor((k.t - 13500) / sec) * sec + 13500, b = out.at(-1); if (!b || b.t !== t) out.push({ ...k, t }); else { b.h = Math.max(b.h, k.h); b.l = Math.min(b.l, k.l); b.c = k.c; b.v += k.v; } } return out; } // 13500 = 09:15 IST in UTC

export function makeProRoutes({ db, market, getState, known, feed, flow, futflow, stream, futStream, live, session, turn, getIns, picker }) {
  const memo = new Map();
  const cached = (key, ms, fn) => { const c = memo.get(key); if (c && Date.now() - c.at < ms) return c.p; const p = fn(); memo.set(key, { at: Date.now(), p }); p.catch(() => memo.delete(key)); if (memo.size > 400) memo.delete(memo.keys().next().value); return p; };
  // Two sessions of 1-minute candles. Angel One has true opening volume; Yahoo is the fallback.
  const minutes = (sym, fut = false) => cached(`1m:${sym}:${fut}`, 55000, async () => {
    if (fut) { const f = nearFuture(getIns(), sym, todayIso()); if (!f || !session.valid) return []; return (await angelCandles(session, turn, { exchange: 'NFO', token: f.token, interval: 'ONE_MINUTE', from: `${market.sessions(2).at(-1) || todayIso()} 09:15`, to: `${todayIso()} 15:30` }).catch(() => null)) || []; }
    const tok = getIns()?.eq.get(sym);
    if (tok && session.valid) { const from = market.sessions(2).at(-1) || todayIso(); const r = await angelCandles(session, turn, { token: tok, interval: 'ONE_MINUTE', from: `${from} 09:15`, to: `${todayIso()} 15:30` }).catch(() => null); if (r?.length) return r; }
    return (await fetchBars(sym, '1m', '2d')) || [];
  });
  const num = (v, d) => { const n = Number(v); return Number.isFinite(n) ? n : d; };

  return async function handle(req, res, url) {
    const [, api, name, rawArg] = url.pathname.split('/'); if (api !== 'api') return false;
    let arg; try { arg = decodeURIComponent(rawArg || ''); } catch { return send(res, 400, { error: 'bad path' }); }

    if (name === 'daily-pick') {
      if (arg === 'example') return send(res, 200, (await picker.example().catch((e) => ({ error: e.message }))) || {});
      return send(res, 200, picker.view());
    }
    if (name === 'rotation') { const every = url.searchParams.get('every') === 'week' ? 'week' : 'day'; return send(res, 200, rotation(db.prepare('SELECT day, name, close FROM idx').all(), every)); }
    if (name === 'participants') { const m = new Map(); for (const r of db.prepare('SELECT * FROM partoi ORDER BY day').all()) { if (!m.has(r.day)) m.set(r.day, { day: r.day }); m.get(r.day)[r.who] = JSON.parse(r.json); } return send(res, 200, [...m.values()]); }
    if (name === 'deals') { const fo = db.prepare('SELECT * FROM deals ORDER BY day DESC, qty * price DESC LIMIT 1500').all(); return send(res, 200, fo.map((d) => ({ ...d, fo: known(d.sym) }))); }
    if (name === 'bans') return send(res, 200, { next: market.ban, history: db.prepare('SELECT * FROM bans ORDER BY day DESC LIMIT 15').all().map((r) => ({ day: r.day, list: JSON.parse(r.json) })) });
    if (name === 'mcap') return send(res, 200, market.mcap || { day: null, v: {} });
    if (name === 'delivery') { if (!known(arg)) return send(res, 404, { error: 'Unknown symbol' }); return send(res, 200, db.prepare('SELECT day, close, qty, deliv_pct pct FROM delivery WHERE sym = ? ORDER BY day DESC LIMIT 21').all(arg)); }
    if (name === 'accumulation') return send(res, 200, accumulation(db, getState().stocks, (x) => market.recentDays(x, 6)));
    if (name === 'premarket') { const p = await cached('pre', 30000, loadPreopen).catch((e) => ({ error: e.message, rows: [] })); return send(res, 200, { ...p, rows: p.rows.filter((r) => known(r.sym)) }); }

    if (name === 'live-chain') {
      if (arg !== 'NIFTY' && arg !== 'BANKNIFTY' && !known(arg)) return send(res, 404, { error: 'Unknown symbol' });
      const want = url.searchParams.get('expiry'), ex = live.expiries(arg, todayIso()), e = ex.includes(want) ? want : ex[0]; live.watch(arg, todayIso(), 15, e);
      const c = live.chain(arg); return send(res, 200, { state: stream.state, expiries: ex.slice(0, 4), expiry: e || null, chain: c, summary: c && summarise(c.rows, c.spot), smile: c && smile(c.rows, c.spot, c.expiry) });
    }
    if (name === 'oi-timeline') {
      const idx = arg === 'BANKNIFTY' ? 'BANKNIFTY' : 'NIFTY', days = db.prepare("SELECT DISTINCT date(ts + 19800, 'unixepoch') d FROM oisnap WHERE idx = ? ORDER BY d DESC LIMIT 20").all(idx).map((r) => r.d), day = days.includes(url.searchParams.get('day')) ? url.searchParams.get('day') : days[0], a = day ? Date.parse(`${day}T00:00:00+05:30`) / 1000 : 0;
      return send(res, 200, { idx, days, day: day || null, state: stream.state, rows: day ? db.prepare('SELECT * FROM oisnap WHERE idx = ? AND ts >= ? AND ts < ? ORDER BY ts').all(idx, a, a + 86400).map(({ json, ...r }) => ({ ...r, strikes: JSON.parse(json) })) : [] });
    }

    if (name === 'orderflow') {
      if (!arg) return send(res, 200, await cached('flowboard', 1500, async () => {
        const five = coveredBlocks(flow.covered, 5);
        return { state: stream.state, quality: stream.state === 'live' ? flow.quality() : null, signals: SIGNALS, rows: getState().stocks.map((r) => {
          const cs = feed.candles.get(r.sym) || [], d = cs.length ? dayOf(cs.at(-1).t) : 0, today = (list) => list.filter((b) => dayOf(b.t) === d), rec = today(flow.bars(r.sym)), s = summary(merge(aggregate(rec, 5), estimate(today(cs), rec[0]?.step), five), flow.heard || Infinity);
          if (!s) return null; const f = today(futflow.bars(r.sym)), fv = f.reduce((a, b) => a + b.buy + b.sell, 0);
          return { sym: r.sym, sector: r.sector, chg: r.chg, buildup: r.buildup || market.ctx.get(r.sym)?.buildup || null, day: iso(cs.at(-1).t), futPct: fv ? +((100 * f.reduce((a, b) => a + b.buy - b.sell, 0)) / fv).toFixed(1) : null, ...s };
        }).filter(Boolean) };
      }));
      if (!known(arg)) return send(res, 404, { error: 'Unknown symbol' });
      const iv = num(url.searchParams.get('iv'), 5), fut = url.searchParams.get('k') === 'fut', since = num(url.searchParams.get('since'), 0), book = fut ? futflow : flow, line = fut ? futStream : stream; if (![1, 3, 5, 15].includes(iv)) return send(res, 400, { error: 'iv must be 1, 3, 5 or 15' });
      const m = await minutes(arg, fut), rec = book.bars(arg), all = merge(rec, estimate(m, rec.at(-1)?.step), book.covered), day = all.length ? dayOf(all.at(-1).t) : 0, raw = aggregate(all.filter((b) => dayOf(b.t) === day), iv), bars = study(raw), last = bars.at(-1), c = fut && nearFuture(getIns(), arg, todayIso());
      if (last) last.open = book.heard > 0 && last.t + iv * 60 > book.heard && !last.est;
      const total = (f) => bars.reduce((a, b) => a + f(b), 0);
      return send(res, 200, { sym: arg, iv, k: fut ? 'fut' : 'eq', state: line.state, expiry: c?.e || null, lot: c?.lot || null, quality: line.state === 'live' ? book.quality() : null, day: bars[0] ? iso(bars[0].t) : null, count: bars.length, live: bars.filter((b) => !b.est).length,
        totals: { v: total((b) => b.v), cvd: last?.cvd || 0, big: total((b) => b.big * b.c), bigN: total((b) => b.bigN), ofi: total((b) => b.ofi) }, zones: zones(bars), profile: profile(raw), bars: since ? bars.filter((b) => b.t >= since) : bars,
        ...(since ? {} : { signals: SIGNALS, deals: db.prepare('SELECT * FROM deals WHERE sym = ? ORDER BY day DESC, qty DESC LIMIT 12').all(arg) }) });
    }
    if (name === 'candles') {
      if (!known(arg)) return send(res, 404, { error: 'Unknown symbol' }); const iv = num(url.searchParams.get('iv'), 5); if (![1, 3, 5, 15].includes(iv)) return send(res, 400, { error: 'interval must be 1, 3, 5 or 15' });
      const src = iv < 5 ? await minutes(arg) : feed.candles.get(arg) || [], bars = regroup(src.filter((k) => k.c != null).map(({ t, o, h, l, c, v }) => ({ t, o, h, l, c, v })), iv * 60), days = [...new Set(bars.map((k) => dayOf(k.t)))], keep = new Set(days.slice(-(iv === 15 ? 5 : iv === 5 ? 3 : 1)));
      return send(res, 200, { sym: arg, iv, bars: bars.filter((k) => keep.has(dayOf(k.t))), prev: feed.quotes.get(arg)?.prevClose ?? null, radar: db.prepare('SELECT kind, dir, first_at, price FROM radar WHERE sym = ? AND day = (SELECT max(day) FROM radar) ORDER BY first_at').all(arg) });
    }
    return false;
  };
}

// Stocks where delivery ran above normal over the last five sessions while price rose (or fell).
export function accumulation(db, stocks, recent) {
  const by = new Map(); for (const r of db.prepare('SELECT * FROM delivery ORDER BY day').all()) { if (!by.has(r.sym)) by.set(r.sym, []); by.get(r.sym).push(r); }
  const out = []; for (const s of stocks) { const a = by.get(s.sym); if (!a || a.length < 12) continue; const five = a.slice(-5), old = a.slice(0, -5), dq = (r) => (r.qty * r.close * r.deliv_pct) / 100, base = old.reduce((t, r) => t + dq(r), 0) / old.length, now = five.reduce((t, r) => t + dq(r), 0) / 5, px = recent(s.sym); if (!base || px.length < 6) continue; // rupee value and adjusted prices, so splits do not distort it
    const chg = (px[0].c / px[5].c - 1) * 100, ratio = now / base; out.push({ sym: s.sym, sector: s.sector, ratio: +ratio.toFixed(2), chg: +chg.toFixed(2), pct: five.at(-1).deliv_pct, value: Math.round(five.reduce((t, r) => t + dq(r), 0) / 1e7), kind: ratio >= 1.2 && chg > 1 ? 'Accumulation' : ratio >= 1.2 && chg < -1 ? 'Distribution' : 'Normal' }); }
  return out.sort((x, y) => y.ratio - x.ratio);
}
