// Angel One SmartStream (WebSocket 2.0): best five quotes, last trade, volume and OI, pushed as they change.
export const URL_WS = 'wss://smartapisocket.angelone.in/smart-stream';
export const EX = { NSE: 1, NFO: 2 };

export function parseSnap(buf) {
  const b = Buffer.from(buf); if (b.length < 51 || b[0] < 1 || b[0] > 3) return null; const q = (o) => Number(b.readBigInt64LE(o));
  const end = b.indexOf(0, 2), out = { ex: b[1], token: b.toString('latin1', 2, end < 0 || end > 27 ? 27 : end), ts: q(35) / 1000, ltp: q(43) / 100 };
  if (b.length >= 123) Object.assign(out, { ltq: q(51), vol: q(67), tbq: b.readDoubleLE(75), tsq: b.readDoubleLE(83), open: q(91) / 100, high: q(99) / 100, low: q(107) / 100, close: q(115) / 100 });
  if (b.length >= 347) {
    out.oi = q(131); const side = { 0: [], 1: [] };
    for (let i = 0; i < 10; i++) { const p = 147 + i * 20, f = b.readUInt16LE(p), px = q(p + 10) / 100, qty = q(p + 2); if (px > 0 && qty > 0) side[f ? 1 : 0].push([px, qty]); }
    // Angel's notes disagree on which flag is which, so decide by price: bids are always below asks.
    let [x, y] = [side[1], side[0]]; if (x.length && y.length && x[0][0] > y[0][0]) [x, y] = [y, x];
    out.bids = x; out.asks = y; out.bid = x[0]?.[0] || 0; out.ask = y[0]?.[0] || 0;
  }
  return out;
}

export class Stream {
  constructor(session, { url = URL_WS, WS = globalThis.WebSocket } = {}) { Object.assign(this, { session, url, WS, subs: new Map(), ws: null, state: 'off', ticks: 0, lastAt: 0, error: null, handlers: [], wait: 2000, stopped: true }); }
  on(fn) { this.handlers.push(fn); }
  // group name -> { ex, tokens }; a later call with the same name replaces the group
  subscribe(name, ex, tokens) {
    const old = this.subs.get(name), next = [...new Set(tokens.map(String))]; if (old && old.ex === ex && old.tokens.join() === next.join()) return;
    if (old) { const used = new Set([...this.subs].filter(([n, s]) => n !== name && s.ex === old.ex).flatMap(([, s]) => s.tokens)); this.send(0, old.ex, old.tokens.filter((t) => !next.includes(t) && !used.has(t))); }
    this.subs.set(name, { ex, tokens: next }); this.send(1, ex, next);
  }
  send(action, ex, tokens) { if (this.state !== 'live' || !tokens.length) return; for (let i = 0; i < tokens.length; i += 200) this.ws.send(JSON.stringify({ correlationID: 'orderunlck', action, params: { mode: 3, tokenList: [{ exchangeType: ex, tokens: tokens.slice(i, i + 200) }] } })); }
  start() { if (!this.stopped && this.state !== 'off') return; this.stopped = false; this.state = 'connecting'; this.connect(); }
  stop() { this.stopped = true; clearInterval(this.beat); clearTimeout(this.retry); this.ws?.close(); this.state = 'off'; }
  async connect() {
    clearTimeout(this.retry);
    try {
      try { await this.session.ensure(); this.badLogins = 0; } catch (e) { // never hammer a broker login: three tries, then wait for a restart or Settings → Connect
        this.error = `login failed: ${e.message}`; this.badLogins = (this.badLogins || 0) + 1; if (this.badLogins >= 3) { this.state = 'login failed'; return; }
        this.state = 'reconnecting'; this.retry = setTimeout(() => this.connect(), 5 * 60000); return;
      }
      if (this.stopped) return; const s = this.session;
      const ws = (this.ws = new this.WS(this.url, { headers: { Authorization: s.jwt, 'x-api-key': s.apiKey, 'x-client-code': s.clientCode, 'x-feed-token': s.feedToken } })); ws.binaryType = 'arraybuffer';
      const opened = Date.now(); this.state = 'connecting'; this.heard = opened;
      ws.onopen = () => { this.state = 'live'; this.error = null; for (const { ex, tokens } of this.subs.values()) this.send(1, ex, tokens); clearInterval(this.beat); this.beat = setInterval(() => { if (Date.now() - this.heard > 45000) return ws.close(); try { ws.send('ping'); } catch {} }, 10000); };
      ws.onmessage = (e) => { this.heard = Date.now(); if (typeof e.data === 'string') return; let q; try { q = parseSnap(e.data); } catch { return; } if (!q) return; this.ticks++; this.lastAt = this.heard; for (const h of this.handlers) h(q); };
      ws.onerror = (e) => { this.error = e.message || e.error?.message || 'connection error'; };
      ws.onclose = () => { clearInterval(this.beat); if (this.ws !== ws || this.stopped) return; this.state = 'reconnecting'; if (Date.now() - opened > 60000) this.wait = 2000; this.again(); };
    } catch (e) { this.error = e.message; this.state = 'reconnecting'; this.again(); }
  }
  again() { clearTimeout(this.retry); this.retry = setTimeout(() => this.connect(), this.wait); this.wait = Math.min(this.wait * 2, 60000); }
  status() { return { state: this.state, ticks: this.ticks, lastAt: this.lastAt || null, error: this.error }; }
}
