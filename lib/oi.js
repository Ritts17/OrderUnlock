// Futures open interest from Angel One SmartAPI.
//  - contracts: NFO stock-futures from the Angel scrip master (nearest expiry)
//  - prev day:  getCandleData ONE_DAY (column 6 = OI, column 4 = close)
//  - live:      market/v1/quote FULL in batches (open interest, ltp, netChange)
import path from 'node:path';
import { AngelSession } from './angel_auth.js';

const MASTER = 'https://margincalculator.angelbroking.com/OpenAPI_File/files/OpenAPIScripMaster.json';
const HIST = '/rest/secure/angelbroking/historical/v1/getCandleData';
const QUOTE = '/rest/secure/angelbroking/market/v1/quote';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const istDate = (ms = Date.now()) => new Date(ms + 19800000).toISOString().slice(0, 10);

export function classify(dPrice, dOI) {
  if (dOI == null || dPrice == null) return null;
  if (dPrice >= 0 && dOI >= 0) return 'LONG BUILD-UP';
  if (dPrice < 0 && dOI >= 0) return 'SHORT BUILD-UP';
  if (dPrice >= 0 && dOI < 0) return 'SHORT COVERING';
  return 'LONG UNWINDING';
}

export class OpenInterest {
  constructor(symbols, { apiKey, clientCode, password, totpSecret, tokenFile } = {}) {
    this.symbols = symbols;
    this.session = new AngelSession({
      apiKey, clientCode, password, totpSecret,
      sessionFile: tokenFile || path.join(process.cwd(), '.angel-session.json'),
    });
    this.contracts = new Map(); // sym -> { token, expiry, lot, tsym }
    this.data = new Map();      // sym -> { oi, prevOI, dOI, dOIpct, fut, futPrev, buildup, at }
    this.mode = 'off';
    this.lastQuoteError = null;
  }

  get configured() { return this.session.configured; }
  get loggedIn() { return this.session.valid; }

  async login() { return this.session.login(); }
  logout() { this.session.clear(); this.mode = 'off'; }

  // ---------------- contracts: nearest-expiry stock future per symbol
  async loadContracts() {
    const res = await fetch(MASTER);
    if (!res.ok) throw new Error(`scrip master HTTP ${res.status}`);
    const all = await res.json();
    const want = new Set(this.symbols), now = Date.now();
    for (const x of all) {
      if (x.exch_seg !== 'NFO' || x.instrumenttype !== 'FUTSTK') continue;
      const sym = (x.name || '').trim().toUpperCase();
      if (!want.has(sym)) continue;
      const expiry = Date.parse(x.expiry);
      if (!(expiry >= now)) continue;
      const cur = this.contracts.get(sym);
      if (!cur || expiry < cur.expiry) this.contracts.set(sym, { token: x.token, expiry, lot: Number(x.lotsize) || 1, tsym: x.symbol });
    }
    return this.contracts.size;
  }

  set(sym, patch) {
    const d = { ...(this.data.get(sym) || {}), ...patch, at: Date.now() };
    if (d.oi != null && d.prevOI) { d.dOI = d.oi - d.prevOI; d.dOIpct = (d.dOI / d.prevOI) * 100; }
    if (d.fut != null && d.futPrev) d.futChg = ((d.fut - d.futPrev) / d.futPrev) * 100;
    d.buildup = classify(d.futChg, d.dOIpct);
    this.data.set(sym, d);
  }

  async candles(token, interval, fromdate, todate) {
    const j = await this.session.post(HIST, {
      exchange: 'NFO', symboltoken: String(token), interval, fromdate, todate,
    });
    return Array.isArray(j.data) ? j.data : [];
  }

  // previous session's closing OI + futures close (daily candles)
  async loadPrev(sym) {
    const c = this.contracts.get(sym); if (!c) return;
    const now = Date.now();
    const from = istDate(now - 12 * 86400000) + ' 09:15';
    const to = istDate(now) + ' 15:30';
    const rows = await this.candles(c.token, 'ONE_DAY', from, to);
    const today = istDate(now);
    // rows: [timestamp, open, high, low, close, volume, oi]
    const prev = [...rows].reverse().find((k) => String(k[0]).slice(0, 10) < today);
    if (prev) this.set(sym, { prevOI: prev[6] != null ? Number(prev[6]) : null, futPrev: Number(prev[4]) });
  }

  // one FULL-quote batch (≤50 tokens). Returns the list of fetched rows.
  async loadQuotesBatch(syms) {
    const byToken = new Map();
    const tokens = [];
    for (const sym of syms) {
      const c = this.contracts.get(sym);
      if (c && !byToken.has(String(c.token))) { tokens.push(String(c.token)); byToken.set(String(c.token), sym); }
    }
    if (!tokens.length) return 0;
    const j = await this.session.post(QUOTE, { mode: 'FULL', exchangeTokens: { NFO: tokens } });
    const raw = j.data || {};
    const items = Array.isArray(raw) ? raw : (raw.fetched || []);
    for (const q of items) {
      const sym = byToken.get(String(q.symbolToken ?? q.symboltoken)); if (!sym) continue;
      const oi = q.opnInterest ?? q.openInterest ?? q.oi;
      const ltp = Number(q.ltp ?? q.lastTradedPrice ?? 0) || null;
      const net = q.netChange ?? q.netPriceChangeFromClosingPrice;
      const patch = { oiTs: Date.now() };
      if (oi != null) patch.oi = Number(oi);
      if (ltp != null) patch.fut = ltp;
      if (net != null && ltp != null && !this.data.get(sym)?.futPrev) patch.futPrev = ltp - Number(net);
      this.set(sym, patch);
    }
    return items.length;
  }

  async run() {
    if (!this.configured) {
      this.mode = 'off';
      console.log('OI: Angel One credentials not set — futures OI disabled.');
      return;
    }
    try { await this.session.ensure(); }
    catch (e) { this.mode = 'off'; this.lastQuoteError = e.message; console.warn('OI: Angel login failed:', e.message); return; }

    const n = await this.loadContracts();
    console.log(`OI: ${n} stock futures mapped (Angel One)`);

    // First sweep: previous-day OI for every contract (paced under the 3 req/s limit)
    const contractSyms = [...this.contracts.keys()];
    for (let i = 0; i < contractSyms.length; i++) {
      await this.loadPrev(contractSyms[i]).catch(() => {});
      if (i % 3 === 2) await sleep(1100);
    }
    this.mode = 'live';

    // Steady state: FULL quote batches of 50, one batch per ~1.1s → a full sweep in ~3-4s
    let cursor = 0;
    const order = [...this.contracts.keys()];
    for (;;) {
      try {
        const batch = [];
        for (let k = 0; k < 50 && order.length; k++) batch.push(order[cursor++ % order.length]);
        await this.loadQuotesBatch(batch);
        this.lastQuoteError = null;
      } catch (e) {
        this.lastQuoteError = e.message;
        if (e.status === 401) {
          // token expired — re-login once
          try { await this.session.login(); } catch (e2) { this.lastQuoteError = e2.message; this.mode = 'off'; await sleep(15000); continue; }
        }
      }
      await sleep(1100);
    }
  }

  status() {
    const ages = [...this.data.values()].filter((d) => d.oiTs).map((d) => Date.now() - d.oiTs);
    return {
      mode: this.mode, configured: this.configured, loggedIn: this.loggedIn, user: this.session.user || null,
      contracts: this.contracts.size, withOI: ages.length, error: this.lastQuoteError,
      oldestSec: ages.length ? Math.round(Math.max(...ages) / 1000) : null,
    };
  }
}
