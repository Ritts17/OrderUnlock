// Daily market context: 52-week range, delivery, F&O lots and open interest, ban list, FII/DII,
// holidays and global cues. Refreshes in the background; every source may fail without
// affecting the live scanner, and the last good copy stays in SQLite.
import path from 'node:path';
import * as nse from './nse.js';
import { classify } from './oi.js';
import { summarise } from './options.js';
import { transaction } from './db.js';
import { ROTATION } from './rotation.js';
import { refresh, readBars } from './ml/history.js';
import { completeDaily, dailyContext, istDay, istMinute } from './ml/features.js';

const iso = (d) => new Date(d * 86400000).toISOString().slice(0, 10);
export const todayIso = () => iso(istDay(Date.now() / 1000));
const KEEP = new Set([...Object.keys(ROTATION), 'Nifty 50'].map((x) => x.toLowerCase()));
const EXTRA_BARS = ['^NSEI', '^NSEBANK', '^INDIAVIX'];
const GLOBAL = [['^GSPC', 'S&P 500', 'US'], ['^IXIC', 'Nasdaq', 'US'], ['^DJI', 'Dow Jones', 'US'], ['^FTSE', 'FTSE 100', 'Europe'], ['^N225', 'Nikkei 225', 'Asia'], ['^HSI', 'Hang Seng', 'Asia'],
  ['CL=F', 'Crude oil (WTI)', 'Commodities'], ['GC=F', 'Gold', 'Commodities'], ['INR=X', 'USD / INR', 'Currency']];

export class MarketData {
  constructor({ db, dataDir, symbols, candles = () => null }) {
    Object.assign(this, { db, symbols, candles, cache: path.join(dataDir, 'ml', 'cache'), ctx: new Map(), daily: new Map(), errors: {}, busy: false });
    this.fo = this.doc('fo'); this.ban = this.doc('ban') || { date: null, list: [] }; this.holidays = this.doc('holidays') || []; this.mcap = this.doc('mcap');
    this.rebuild();
  }
  doc(key) { const r = this.db.prepare('SELECT json FROM docs WHERE key = ?').get(key); return r ? JSON.parse(r.json) : null; }
  saveDoc(key, day, v) { this.db.prepare('INSERT OR REPLACE INTO docs VALUES (?,?,?)').run(key, day, JSON.stringify(v)); }

  isHoliday(d) { return this.holidays.some((h) => h.date === d); }
  isTradingDay(d) { const w = new Date(`${d}T00:00:00Z`).getUTCDay(); return w !== 0 && w !== 6 && !this.isHoliday(d); }
  // Most recent finished sessions, newest first.
  sessions(n) {
    const now = Date.now() / 1000, out = []; let d = istDay(now); if (istMinute(now) < 930) d--;
    for (let i = 0; out.length < n && i < n * 2 + 15; i++, d--) if (this.isTradingDay(iso(d))) out.push(iso(d));
    return out;
  }

  // One source failing never blocks the others.
  async step(name, fn) { try { await fn(); delete this.errors[name]; } catch (e) { this.errors[name] = e.message; console.warn(`[market] ${name}: ${e.message}`); } }

  async update() {
    if (this.busy) return; this.busy = true;
    try {
      await this.step('holidays', async () => { const h = await nse.loadHolidays(); if (h.length) { const y = h[0].date.slice(0, 4); this.holidays = [...this.holidays.filter((x) => x.date.slice(0, 4) !== y), ...h].sort((a, b) => a.date.localeCompare(b.date)); this.saveDoc('holidays', todayIso(), this.holidays); } });
      await Promise.all([
        this.step('ban list', async () => { const b = await nse.loadBan(); if (b) { this.ban = b; this.saveDoc('ban', b.date, b); } }),
        this.step('FII/DII', async () => { const put = this.db.prepare('INSERT OR REPLACE INTO flows VALUES (?,?,?,?,?)'); for (const f of await nse.loadFlows()) put.run(f.day, f.who, f.buy, f.sell, f.net); }),
        this.step('daily bars', async () => { await refresh(this.cache, [...this.symbols, ...EXTRA_BARS].map((s) => [s, '1d', '5y']), 6); this.loadDaily(); }),
      ]);
      this.rebuild();
      await this.step('F&O bhavcopy', () => this.updateFo());
      await Promise.all([
        this.step('delivery', () => this.updateDelivery()),
        this.step('sector indices', () => this.fill('idx', 115, nse.loadIndices, (put, d, rows) => { for (const r of rows) if (KEEP.has(r.name.toLowerCase())) put.run(d, r.name, r.open, r.high, r.low, r.close, r.chg); }, 7)),
        this.step('participant positions', () => this.fill('partoi', 40, nse.loadParticipants, (put, d, rows) => { for (const r of rows) put.run(d, r.who, JSON.stringify(r.v)); }, 3)),
        this.step('ban history', () => this.fill('bans', 15, nse.loadBanFor, (put, d, b) => put.run(d, JSON.stringify(b.list)), 2)),
        this.step('bulk and block deals', async () => { const put = this.db.prepare('INSERT OR IGNORE INTO deals VALUES (?,?,?,?,?,?,?)'); const rows = await nse.loadDeals(); transaction(this.db, () => { for (const r of rows) put.run(r.day, r.kind, r.sym, r.client, r.side, r.qty, r.price); }); }),
        this.step('market value', async () => { const d = this.sessions(1)[0]; if (this.mcap?.day === d) return; const m = await nse.loadMcap(d); if (m) { this.mcap = { day: d, v: Object.fromEntries(this.symbols.filter((s) => m[s]).map((s) => [s, m[s]])) }; this.saveDoc('mcap', d, this.mcap); } }),
      ]);
      this.rebuild();
    } finally { this.busy = false; }
  }

  loadDaily() { for (const s of [...this.symbols, ...EXTRA_BARS]) { const b = readBars(this.cache, s, '1d'); if (b?.length) this.daily.set(s, b); } }

  async updateFo() {
    const put = this.db.prepare('INSERT OR REPLACE INTO chain VALUES (?,?,?,?,?,?,?,?)'), have = this.db.prepare('SELECT 1 FROM chain WHERE ts = ?');
    let newest = true;
    for (const d of this.sessions(20)) {
      const ts = Date.parse(`${d}T10:00:00Z`) / 1000, isNew = newest && this.fo?.day !== d;
      if (have.get(ts) && !isNew) { newest = false; continue; }
      const fo = await nse.loadFo(d); if (!fo?.day) continue; // not published yet: keep looking further back
      if (newest) { this.fo = { ...fo, prevOi: undefined }; this.saveDoc('fo', d, fo); this.rebuild(); }
      newest = false;
      for (const idx of ['NIFTY', 'BANKNIFTY']) {
        const c = fo.chains[idx], e = c && Object.keys(c.expiries).find((x) => x > d) , s = e && summarise(c.expiries[e], c.spot);
        if (s) put.run(ts, idx, e, s.spot, s.pcr, s.maxPain, s.support, s.resistance);
      }
    }
  }
  async updateDelivery() {
    const have = this.db.prepare('SELECT 1 FROM delivery WHERE day = ? LIMIT 1'), put = this.db.prepare('INSERT OR REPLACE INTO delivery VALUES (?,?,?,?,?)');
    for (const d of this.sessions(21)) {
      if (have.get(d)) continue;
      const rows = await nse.loadDelivery(d); if (rows?.length) transaction(this.db, () => { for (const r of rows) put.run(d, r.sym, r.close, r.qty, r.pct); });
    }
  }

  // Loads one small NSE file for each recent session that the table does not have yet.
  async fill(table, n, load, save, cols) {
    const have = new Set(this.db.prepare(`SELECT DISTINCT day FROM ${table}`).all().map((r) => r.day)), todo = this.sessions(n).filter((d) => !have.has(d)), put = this.db.prepare(`INSERT OR REPLACE INTO ${table} VALUES (${Array(cols).fill('?').join(',')})`);
    const work = async () => { for (let d; (d = todo.shift());) { const x = await load(d); if (x) transaction(this.db, () => save(put, d, x)); await new Promise((r) => setTimeout(r, 120)); } };
    await Promise.all([work(), work()]);
  }

  // Per-stock context used by screens, stock pages and the F&O table.
  rebuild() {
    const deliv = new Map(this.db.prepare(`WITH last AS (SELECT max(day) d FROM delivery)
      SELECT sym, max(CASE WHEN day = d THEN deliv_pct END) deliv, max(CASE WHEN day = d THEN qty * deliv_pct / 100 END) dq, avg(CASE WHEN day < d THEN deliv_pct END) delivAvg, d delivDay
      FROM delivery, last WHERE day >= date(d, '-30 day') GROUP BY sym`).all().map((r) => [r.sym, r]));
    const day = istDay(Date.now() / 1000), ban = new Set(this.ban.list);
    for (const sym of this.symbols) {
      const f = this.fo?.futures[sym], d = dailyContext(completeDaily(this.daily.get(sym), this.candles(sym), day), day), v = deliv.get(sym), x = { ...this.ctx.get(sym), ban: ban.has(sym) };
      if (f?.length) { // sum over expiries, otherwise rollover week looks like unwinding
        const oi = f.reduce((t, k) => t + k.oi, 0), dOI = f.reduce((t, k) => t + k.dOI, 0), pct = oi - dOI > 0 ? (dOI / (oi - dOI)) * 100 : 0;
        Object.assign(x, { lot: f[0].lot, expiry: f[0].expiry, futures: f, eodOi: oi, dOIpct: pct, buildup: classify(f[0].close - f[0].prev, pct), foDay: this.fo.day });
      }
      if (d) Object.assign(x, { high52: d.high52, low52: d.low52, dailyCtx: d });
      if (v?.deliv != null) Object.assign(x, { delivQty: v.dq, deliv: v.deliv, delivAvg: v.delivAvg, delivDay: v.delivDay });
      this.ctx.set(sym, x);
    }
  }

  // Yesterday's close of an index. Yahoo's own figure can be a day old, so use NSE's file, or the last 5-minute candle of that day.
  indexPrev(sym, day) {
    const cs = this.candles(sym) || [], last = cs.filter((k) => istDay(k.t) < day).at(-1), key = `${sym}:${day}:${last?.t}`; if (this._ip?.has(key)) return this._ip.get(key);
    const name = { '^NSEI': 'nifty 50', '^NSEBANK': 'nifty bank' }[sym], r = last && name && this.db.prepare('SELECT close FROM idx WHERE lower(name) = ? AND day = ?').get(name, iso(istDay(last.t))); const v = r?.close ?? last?.c ?? null;
    if (r) (this._ip ??= new Map()).set(key, v); return v;
  }
  // Finished daily bars, newest last. The last one gives the next session's pivots.
  finished(sym) {
    const now = Date.now() / 1000, today = istDay(now), before = istMinute(now) >= 930 ? today + 1 : today;
    const bars = completeDaily(this.daily.get(sym), this.candles(sym), before).filter((k) => istDay(k.t) < before), name = { '^NSEI': 'nifty 50', '^NSEBANK': 'nifty bank' }[sym]; if (!name) return bars;
    const nse = new Map(this.db.prepare('SELECT * FROM idx WHERE lower(name) = ?').all(name).map((r) => [r.day, r])); // NSE's own high, low and close where we have them
    return bars.map((k) => { const r = nse.get(iso(istDay(k.t))); return r ? { ...k, o: r.open, h: r.high, l: r.low, c: r.close } : k; });
  }
  lastDay(sym) { return this.finished(sym).at(-1) || null; }
  recentDays(sym, n) { return this.finished(sym).slice(-n).reverse().map((k) => ({ day: iso(istDay(k.t)), h: k.h, l: k.l, c: k.c })); }

  async global() {
    if (this._g && Date.now() - this._g.at < 60000) return this._g.rows;
    const url = `https://query1.finance.yahoo.com/v8/finance/spark?symbols=${GLOBAL.map(([s]) => encodeURIComponent(s)).join(',')}&range=1d&interval=15m`;
    const j = await (await fetch(url, { headers: { 'User-Agent': 'OrderUnlock/0.1' }, signal: AbortSignal.timeout(10000) })).json();
    const rows = GLOBAL.map(([s, name, group]) => { const r = j[s], c = r?.close?.filter((v) => v != null) || [], p = r?.chartPreviousClose ?? r?.previousClose; return c.length && p ? { sym: s, name, group, price: c.at(-1), chg: (c.at(-1) / p - 1) * 100, at: r.timestamp.at(-1), spark: c } : null; }).filter(Boolean);
    this._g = { at: Date.now(), rows }; return rows;
  }

  start() { const run = () => this.update().catch((e) => console.warn('[market]', e.message)); run(); return setInterval(run, 30 * 60000); }
}
