// Years of 5-minute bars in a compact file per stock: [t, o, h, l, c, v] as 32-bit numbers.
// Source: Angel One's historical API, which has real opening volume (Yahoo reports 0 for 09:15) and goes back years.
import fs from 'node:fs';
import path from 'node:path';

const HIST = '/rest/secure/angelbroking/historical/v1/getCandleData', REC = 24;
export const INDEX_TOKENS = { NIFTY: '99926000', BANKNIFTY: '99926009', VIX: '99926017' };
export const barFile = (dir, sym) => path.join(dir, `${sym.replace(/[^A-Z0-9-]/g, '_')}.b5`);

export function writeBars(file, rows) {
  const b = Buffer.alloc(rows.length * REC);
  rows.forEach((r, i) => { b.writeUInt32LE(r.t, i * REC); [r.o, r.h, r.l, r.c, r.v].forEach((x, k) => b.writeFloatLE(x, i * REC + 4 + k * 4)); });
  fs.writeFileSync(`${file}.tmp`, b); fs.renameSync(`${file}.tmp`, file);
}
export function readBars5(file) {
  let b; try { b = fs.readFileSync(file); } catch { return []; }
  const out = new Array(Math.floor(b.length / REC)), r2 = (x) => Math.round(x * 100) / 100;
  for (let i = 0; i < out.length; i++) { const p = i * REC; out[i] = { t: b.readUInt32LE(p), o: r2(b.readFloatLE(p + 4)), h: r2(b.readFloatLE(p + 8)), l: r2(b.readFloatLE(p + 12)), c: r2(b.readFloatLE(p + 16)), v: b.readFloatLE(p + 20) }; }
  return out;
}

const day = (ms) => new Date(ms + 19800000).toISOString().slice(0, 10);
// Shared pacing: at most one request every `gap` ms across all callers.
export function pacer(gap) {
  let next = 0;
  const turn = async () => { for (;;) { const now = Date.now(), at = Math.max(now, next); if (at <= now) { next = now + gap; return; } await new Promise((r) => setTimeout(r, at - now + 5)); } };
  turn.pause = (ms) => { next = Math.max(next, Date.now() + ms); }; // everyone waits, so a refusal is not answered with more requests
  return turn;
}

export async function angelCandles(session, turn, { exchange = 'NSE', token, interval = 'FIVE_MINUTE', from, to }) {
  for (let a = 0; ; a++) {
    await turn();
    try {
      const j = await session.post(HIST, { exchange, symboltoken: String(token), interval, fromdate: from, todate: to });
      return (j.data || []).map((k) => ({ t: Date.parse(k[0]) / 1000, o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5] }));
    } catch (e) { if (a >= 8) throw e; turn.pause(/403|rate/i.test(e.message) ? 12000 : 2000); }
  }
}
// Adds whatever is missing between `since` and now. Returns the number of new bars.
export async function updateBars(session, turn, dir, sym, token, since) {
  const file = barFile(dir, sym), seen = path.join(dir, 'backfill.json'); let done = {}; try { done = JSON.parse(fs.readFileSync(seen, 'utf8')); } catch {}
  let old = readBars5(file); const first = Date.parse(`${since}T00:00:00+05:30`);
  if (old.length && old[0].t * 1000 > first + 7 * 86400000 && done[sym] !== since) { // extend an existing file backwards, newest first, until the stock was not listed yet
    const back = []; for (let b = old[0].t * 1000 - 86400000; b > first; b -= 98 * 86400000) { const a = Math.max(first, b - 97 * 86400000), r = await angelCandles(session, turn, { token, from: `${day(a)} 09:15`, to: `${day(b)} 15:30` }); if (!r.length) break; back.unshift(...r); }
    const t0 = old[0].t; old = back.filter((k) => k.t < t0 && k.t % 300 === 0).concat(old); writeBars(file, old); fs.writeFileSync(seen, JSON.stringify({ ...done, [sym]: since }));
  }
  const start = old.length ? old.at(-1).t * 1000 + 300000 : Date.parse(`${since}T00:00:00+05:30`), add = [];
  for (let a = start; a < Date.now(); a += 98 * 86400000) {
    const b = Math.min(a + 97 * 86400000, Date.now());
    add.push(...await angelCandles(session, turn, { token, from: `${day(a)} 09:15`, to: `${day(b)} 15:30` }));
  }
  const last = old.at(-1)?.t || 0, fresh = add.filter((k) => k.t > last && k.t % 300 === 0); if (fresh.length) writeBars(file, old.concat(fresh));
  return fresh.length;
}
