// Live option chains from the Angel One stream: NIFTY and BANKNIFTY all day, plus the stocks someone is looking at.
// Records index open interest every 5 minutes for the OI Timeline.
import { EX } from './stream.js';
import { summarise } from './options.js';

export class LiveOptions {
  constructor({ stream, db, getIns, spot, eod }) { Object.assign(this, { stream, db, getIns, spot, eod, want: new Map(), q: new Map(), at: new Map() }); stream.on((t) => { if (t.ex === EX.NFO && this.at.has(t.token)) this.q.set(t.token, { ltp: t.ltp, oi: t.oi, vol: t.vol, bid: t.bid, ask: t.ask, ts: t.ts }); }); }
  expiries(sym, today) { const m = this.getIns()?.opt.get(sym); return m ? [...m.keys()].filter((e) => e >= today).sort() : []; }

  // Subscribe `width` strikes either side of the price.
  watch(sym, today, width = 15, expiry = null) {
    const px = this.spot(sym), e = expiry || this.expiries(sym, today)[0], rows = this.getIns()?.opt.get(sym)?.get(e); if (!px || !rows) return false;
    const ks = [...rows.keys()].sort((a, b) => a - b), i = ks.reduce((b, k, n) => (Math.abs(k - px) < Math.abs(ks[b] - px) ? n : b), 0), use = ks.slice(Math.max(0, i - width), i + width + 1), tokens = [];
    for (const k of use) for (const t of ['CE', 'PE']) { const x = rows.get(k)[t]; if (x) { tokens.push(x.token); this.at.set(x.token, [sym, e, k, t]); } }
    this.want.delete(sym); this.want.set(sym, { e, ks: use, lot: rows.get(ks[i]).lot, seen: Date.now() });
    const extra = [...this.want.keys()].filter((s) => s !== 'NIFTY' && s !== 'BANKNIFTY'); if (extra.length > 8) { this.want.delete(extra[0]); this.stream.subscribe(`opt:${extra[0]}`, EX.NFO, []); }
    this.stream.subscribe(`opt:${sym}`, EX.NFO, tokens); return true;
  }
  // Same shape as the end-of-day chain. OI change is measured against yesterday's close.
  chain(sym) {
    const w = this.want.get(sym), rows = w && this.getIns()?.opt.get(sym)?.get(w.e); if (!rows) return null; const eod = new Map((this.eod()?.chains[sym]?.expiries[w.e] || []).map((r) => [r.strike, r])), out = []; let ts = 0;
    for (const k of w.ks) {
      const r = { strike: k }, old = eod.get(k); let ok = false;
      for (const [t, p] of [['CE', 'ce'], ['PE', 'pe']]) { const q = this.q.get(rows.get(k)[t]?.token), was = old?.[`${p}Oi`]; if (q) { ok = true; ts = Math.max(ts, q.ts); } Object.assign(r, { [`${p}Oi`]: q?.oi ?? was ?? 0, [`${p}Chg`]: q?.oi != null && was != null ? q.oi - was : 0, [`${p}Ltp`]: q?.ltp ?? old?.[`${p}Ltp`] ?? 0, [`${p}Vol`]: q ? Math.round(q.vol / w.lot) : 0, [`${p}Bid`]: q?.bid || null, [`${p}Ask`]: q?.ask || null }); }
      if (ok) out.push(r);
    }
    return out.length ? { sym, expiry: w.e, lot: w.lot, ts, spot: this.spot(sym), rows: out } : null;
  }
  quote(sym, expiry, strike, type) { const t = this.getIns()?.opt.get(sym)?.get(expiry)?.get(strike)?.[type]; return t ? { ...this.q.get(t.token), token: t.token, name: t.name } : null; }

  record(now = Date.now() / 1000) {
    const ts = Math.floor(now / 300) * 300, put = this.db.prepare('INSERT OR REPLACE INTO oisnap VALUES (?,?,?,?,?,?,?,?,?)');
    for (const s of ['NIFTY', 'BANKNIFTY']) { const c = this.chain(s); if (!c || now - c.ts > 600 || c.rows.length < 5) continue; const m = summarise(c.rows, c.spot); if (m) put.run(ts, s, c.expiry, c.spot, m.pcr, m.maxPain, m.callOi, m.putOi, JSON.stringify(c.rows.map((r) => [r.strike, r.ceOi, r.peOi, r.ceLtp, r.peLtp]))); }
  }
}
