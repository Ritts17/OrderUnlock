// Order flow recorder: how much was bought at the ask and sold at the bid, price by price, in 1-minute candles.
// flow_signals.js reads these candles; this file only records them.
//
// LIVE:     Angel One sends snapshots, not every trade. Between two snapshots we know the total volume traded, the size
//           of the last trade, and the five best waiting prices on each side. From those:
//   side    each update is compared with the quote just before it (quote rule), then with the last price (tick rule).
//           scripts/check-orderflow.js compares this with other published methods on simulated trades; none did clearly better.
//   price   when price jumped several levels, the volume in between is laid over the waiting orders it had to consume.
//   sweep   three or more waiting prices taken at once, with enough volume to have really filled them.
//   hidden  a price that keeps trading many times its visible size without giving way (an iceberg order).
//   book    order flow imbalance at the best quotes, Cont, Kukanov and Stoikov (2014), arxiv.org/abs/1011.6402.
// ESTIMATE: for minutes the feed did not see, a candle is split by where it closed in its range. Always marked `est`.
//
// NSE does not publish WHO is behind a trade. "Big trades" are large, not proven to be institutions.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

export const SWEEP = { levels: 3, sec: 1.5, times: 3 };
const MIN = 60, IST = 19800, OPEN = 555, CLOSE = 930;
export const dayOf = (t) => Math.floor((t + IST) / 86400);
const iso = (t) => new Date((t + IST) * 1000).toISOString().slice(0, 10);

// Price step for the ladder: about 0.02% of price, rounded to a tidy tick. A usual 5-minute candle then has 8 to 20 rows.
export function stepFor(price) { const raw = price * 0.0002; return [0.05, 0.1, 0.25, 0.5, 1, 2, 2.5, 5, 10, 20, 25, 50].find((s) => s >= raw) || 100; }
export const levelOf = (px, step) => Math.floor(px / step + 1e-6);

// cells is a flat list [level, sold, bought, level, sold, bought, ...]; price = level × step.
const newBar = (t, px, step, est) => ({ t, o: px, h: px, l: px, c: px, buy: 0, sell: 0, dx: 0, dn: 0, sure: 0, ofi: 0, n: 0, big: 0, bigN: 0, step, est: !!est, part: false, cells: [], sw: [], ice: [] });
function put(cells, k, sell, buy) { for (let i = cells.length - 3; i >= 0; i -= 3) if (cells[i] === k) { cells[i + 1] += sell; cells[i + 2] += buy; return; } cells.push(k, sell, buy); }
const add = (b, px, buy, sell) => { put(b.cells, levelOf(px, b.step), sell, buy); b.buy += buy; b.sell += sell; const d = b.buy - b.sell; if (d > b.dx) b.dx = d; if (d < b.dn) b.dn = d; };

// Which side was aggressive, given the quote just before the trade. +1 buyer, -1 seller, 0 unknown.
export function aggressor(px, bid, ask, lastPx, lastSide) {
  if (bid > 0 && ask > bid) { if (px >= ask) return 1; if (px <= bid) return -1; const mid = (bid + ask) / 2; if (px > mid + 1e-9) return 1; if (px < mid - 1e-9) return -1; }
  return px > lastPx ? 1 : px < lastPx ? -1 : lastSide || 0;
}

// Net pressure from changes in the best bid and ask between two snapshots (e_n in Cont, Kukanov and Stoikov).
export function bookFlow(p, q) {
  const [pb, pbq] = p.bids?.[0] || [], [pa, paq] = p.asks?.[0] || [], [b, bq] = q.bids?.[0] || [], [a, aq] = q.asks?.[0] || []; if (!pb || !pa || !b || !a) return 0;
  return (b >= pb ? bq : 0) - (b <= pb ? pbq : 0) - (a <= pa ? aq : 0) + (a >= pa ? paq : 0);
}

// Lay the volume of one update over the prices it traded at. Returns { prints: [[px, qty]], levels, need, from }:
// `levels` waiting prices were passed or reached, and `need` shares were showing on the ones fully cleared.
export function walk(p, q, dv, side) {
  const book = (side > 0 ? p.asks : p.bids) || [], hit = book.filter(([px]) => (side > 0 ? px <= q.ltp + 1e-9 : px >= q.ltp - 1e-9)), last = Math.min(dv, q.ltq > 0 ? q.ltq : dv);
  if (hit.length < 2) return { prints: [[q.ltp, dv]], levels: hit.length, need: 0, from: q.ltp };
  let left = dv - last, need = 0; const prints = [];
  for (const [px, qty] of hit) { if (Math.abs(px - q.ltp) < 1e-9) continue; need += qty; const v = Math.min(left, qty); if (v > 0) prints.push([px, v]); left -= v; }
  prints.push([q.ltp, last + left]); return { prints, levels: hit.length, need, from: hit[0][0] };
}

export class OrderFlow {
  // `name` keeps two recorders apart on disk: 'flow' for shares, 'fut' for futures.
  constructor(dir, { bigValue = 2.5e6, name = 'flow' } = {}) {
    Object.assign(this, { dir, name, bigValue, live: new Map(), covered: new Set(), day: null, heard: 0, gap: 0, min: 0, clean: false, wrote: 0, chain: Promise.resolve(), lags: new Float64Array(2048), gaps: new Float64Array(2048), lagN: 0, gapN: 0, rate: [0, 0, 0] });
    if (dir) { fs.mkdirSync(dir, { recursive: true }); this.load(this.latest()); }
  }
  latest() { const re = new RegExp(`^${this.name}-(\\d{4}-\\d\\d-\\d\\d)\\.ndjson(\\.gz)?$`), d = fs.readdirSync(this.dir).map((f) => re.exec(f)?.[1]).filter(Boolean).sort().at(-1); return d || iso(Date.now() / 1000); }
  file(day) { return path.join(this.dir, `${this.name}-${day}.ndjson`); }
  // One line per finished candle, so a crash loses at most the current minute.
  load(day) {
    this.day = day; this.live.clear(); this.covered.clear(); this.min = 0; this.clean = false; if (!this.dir) return; let text = '';
    try { text = zlib.gunzipSync(fs.readFileSync(`${this.file(day)}.gz`)).toString(); } catch { try { text = fs.readFileSync(this.file(day), 'utf8'); } catch {} }
    for (const line of text.split('\n')) { if (!line) continue; let r; try { r = JSON.parse(line); } catch { continue; } if (r[0] === '') { this.covered.add(r[1]); continue; } const b = unpack(r); let x = this.live.get(r[0]); if (!x) this.live.set(r[0], (x = { bars: [], last: null })); if (x.bars.at(-1)?.t === b.t) x.bars.pop(); x.bars.push(b); }
    for (const x of this.live.values()) x.saved = x.bars.length; this.wrote = Math.max(0, ...this.covered);
  }
  save(all = false) {
    if (!this.dir) return this.chain; const out = [], f = this.file(this.day);
    for (const t of this.covered) if (t > this.wrote) { out.push(JSON.stringify(['', t])); } this.wrote = Math.max(this.wrote, ...this.covered, 0);
    for (const [s, x] of this.live) { const n = all || (x.bars.at(-1)?.t || 0) + MIN + 15 < this.heard ? x.bars.length : x.bars.length - 1; for (let i = x.saved || 0; i < n; i++) out.push(pack(s, x.bars[i])); x.saved = Math.max(x.saved || 0, n); }
    if (out.length) this.chain = this.chain.then(() => fs.promises.appendFile(f, `${out.join('\n')}\n`)).catch((e) => console.warn('Order flow not saved:', e.message));
    return this.chain;
  }
  // q = { ts (s), ltp, ltq, vol (day total), bid, ask, bids, asks }; `now` is when it reached this computer (ms)
  tick(sym, q, now = 0) {
    if (!(q.ltp > 0) || !q.ts) return; const m = Math.floor(((q.ts + IST) % 86400) / 60); if (m < OPEN - 15 || m >= CLOSE) return;
    const day = iso(q.ts); if (day !== this.day) { if (day < this.day) return; this.save(true); this.load(day); this.heard = 0; }
    let x = this.live.get(sym); const old = x?.last; if (old && q.ts < old.ts) return;
    const lost = q.ts - this.heard > 10; if (lost) { this.gap++; this.clean = false; } // every stock silent for 10 seconds: the feed was down, and what traded meanwhile has no known side
    this.heard = Math.max(this.heard, q.ts); const minute = Math.floor(this.heard / MIN) * MIN;
    if (minute !== this.min) { if (this.min && this.clean) this.covered.add(this.min); this.clean = this.min > 0 && !lost; this.min = minute; }
    if (now) { this.lags[this.lagN++ % 2048] = now / 1000 - q.ts; const s = Math.floor(now / 10000); if (s !== this.rate[0]) this.rate = [s, 0, s === this.rate[0] + 1 ? this.rate[1] : 0]; this.rate[1]++; }
    if (!x) this.live.set(sym, (x = { bars: [], last: null, saved: 0 }));
    if (m < OPEN) { if (!x.bars.length) { x.last = snap(q, 0); x.gap = this.gap; } return; } // the pre-open auction only sets the starting volume
    const p = old && x.gap === this.gap ? old : null; x.gap = this.gap; const t = Math.floor(q.ts / MIN) * MIN; let b = x.bars.at(-1);
    if (!b || t > b.t) { x.step ??= b?.step || stepFor(q.ltp); b = newBar(t, q.ltp, x.step); x.bars.push(b); }
    if (!p) b.part = true; // joined mid-candle
    b.h = Math.max(b.h, q.ltp); b.l = Math.min(b.l, q.ltp); b.c = q.ltp; b.n++;
    const cur = snap(q, p?.side || 0); cur.vol = Math.max(cur.vol, p?.vol || 0);
    if (p) {
      b.ofi += bookFlow(p, q); const dv = q.vol - p.vol;
      if (dv > 0) { if (now) this.gaps[this.gapN++ % 2048] = q.ts - p.ts; this.trade(x, b, p, q, dv, cur); }
    }
    x.last = cur;
  }
  trade(x, b, p, q, dv, cur) {
    const side = aggressor(q.ltp, p.bid, p.ask, p.ltp, p.side); cur.side = side; const w = side && dv ? walk(p, q, dv, side) : { prints: [[q.ltp, dv]], levels: 0, need: 0, from: q.ltp };
    for (const [px, v] of w.prints) { add(b, px, side > 0 ? v : side < 0 ? 0 : v / 2, side < 0 ? v : side > 0 ? 0 : v / 2); if (px > b.h) b.h = px; if (px < b.l) b.l = px; }
    // Seen directly: the last trade and the waiting orders that were cleared. The rest was hidden between two updates.
    if (side) b.sure += Math.min(dv, (q.ltq > 0 ? q.ltq : 0) + w.need);
    const value = dv * q.ltp, avg = x.avg || 0; if (value >= this.bigValue && value >= 6 * avg) { b.big += side * dv; b.bigN++; } // large in rupees and for this stock
    // Three or more waiting prices reached inside 1.5 seconds, by enough volume to have filled them rather than orders being withdrawn.
    // A quiet stock can also jump three prices, so the burst must be well above this stock's usual size.
    if (w.levels >= SWEEP.levels && q.ts - p.ts <= SWEEP.sec && dv >= w.need && value >= SWEEP.times * avg && x.n >= 20 && b.sw.length < 12) b.sw.push([side, w.from, q.ltp, dv]);
    x.n = (x.n || 0) + 1; x.avg = avg ? avg + (value - avg) / Math.min(x.n, 200) : value;
    // Hidden size: aggressive volume into one waiting price, while that price stays the best quote.
    const best = side > 0 ? p.asks?.[0] : p.bids?.[0], still = side > 0 ? q.asks?.[0]?.[0] : q.bids?.[0]?.[0];
    if (best && best[0] === q.ltp && still === q.ltp) {
      let k = x.hold; if (!k || k.px !== q.ltp || k.side !== side) k = x.hold = { px: q.ltp, side, got: 0, shown: 0, done: 0 }; k.got += dv; k.shown = Math.max(k.shown, best[1]);
      if (!k.done && k.got >= 5 * k.shown && k.got * q.ltp >= Math.max(this.bigValue, 10 * x.avg)) { k.done = b.t; b.ice.push([-side, k.px, k.got]); } else if (k.done === b.t && b.ice.length) b.ice.at(-1)[2] = k.got;
    } else if (x.hold && (q.ltp > x.hold.px) === (x.hold.side > 0) && q.ltp !== x.hold.px) x.hold = null; // the price gave way
  }
  // How fresh the feed is: delay from exchange time stamp to this computer, and how long between trade updates for one stock.
  quality(now = Date.now()) {
    const pick = (a, n, f) => { const v = [...a.slice(0, Math.min(n, a.length))].sort((x, y) => x - y); return v.length ? +v[Math.min(v.length - 1, Math.floor(v.length * f))].toFixed(2) : null; }, s = Math.floor(now / 10000), r = this.rate, per = r[0] === s ? r[2] || r[1] : r[0] === s - 1 ? r[1] : 0;
    return { lag: pick(this.lags, this.lagN, 0.5), lag95: pick(this.lags, this.lagN, 0.95), every: pick(this.gaps, this.gapN, 0.5), perSec: +(per / 10).toFixed(1), heard: this.heard || null };
  }
  // After the close: compress the session, and keep a small 5-minute copy (no price ladder) for future model training.
  archive() {
    if (!this.dir || !this.live.size) return; const raw = this.file(this.day), gz = `${raw}.gz`; if (fs.existsSync(gz)) return;
    const lines = [...this.covered].map((t) => JSON.stringify(['', t])); for (const [s, x] of this.live) { for (const b of x.bars) lines.push(pack(s, b)); x.saved = x.bars.length; } this.wrote = Math.max(this.wrote, ...this.covered, 0);
    fs.writeFileSync(`${gz}.tmp`, zlib.gzipSync(`${lines.join('\n')}\n`)); fs.renameSync(`${gz}.tmp`, gz); this.chain = this.chain.then(() => fs.promises.rm(raw, { force: true })).catch(() => {});
    fs.writeFileSync(path.join(this.dir, `${this.name === 'flow' ? 'bars' : `${this.name}bars`}-${this.day}.json.gz`), zlib.gzipSync(JSON.stringify(Object.fromEntries([...this.live].map(([s, x]) => [s, aggregate(x.bars, 5).map((b) => [b.t, b.o, b.h, b.l, b.c, ...[b.buy, b.sell, b.big].map(Math.round), b.bigN, ...[b.dx, b.dn, b.ofi, b.sure].map(Math.round), b.sw.length, b.part ? 1 : 0])])))));
    for (const old of fs.readdirSync(this.dir).filter((f) => f.startsWith(`${this.name}-`) && f.endsWith('.ndjson.gz')).sort().slice(0, -60)) fs.unlinkSync(path.join(this.dir, old));
  }
  bars(sym) { return this.live.get(sym)?.bars || []; }
}
const snap = (q, side) => ({ ts: q.ts, ltp: q.ltp, vol: q.vol, bid: q.bid, ask: q.ask, bids: q.bids, asks: q.asks, side });
const pack = (s, b) => JSON.stringify([s, b.t, b.o, b.h, b.l, b.c, b.buy, b.sell, b.dx, b.dn, b.sure, b.ofi, b.n, b.big, b.bigN, b.step, b.part ? 1 : 0, b.cells, b.sw, b.ice]);
const unpack = ([, t, o, h, l, c, buy, sell, dx, dn, sure, ofi, n, big, bigN, step, part, cells, sw, ice]) => ({ t, o, h, l, c, buy, sell, dx, dn, sure, ofi, n, big, bigN, step, est: false, part: !!part, cells, sw, ice });

// 1-minute footprint estimated from 1-minute candles (or 5-minute ones, for the board).
export function estimate(candles, step = null) {
  const out = [];
  for (const k of candles) {
    if (!(k.v > 0)) continue; const b = newBar(k.t, k.o, (step ??= stepFor(k.c)), true); b.h = k.h; b.l = k.l; b.c = k.c;
    const up = k.h > k.l ? (k.c - k.l) / (k.h - k.l) : 0.5, n = Math.max(1, Math.min(60, Math.round((k.h - k.l) / b.step) + 1));
    for (let i = 0; i < n; i++) add(b, n === 1 ? k.c : k.l + ((k.h - k.l) * i) / (n - 1), (k.v * up) / n, (k.v * (1 - up)) / n); out.push(b);
  }
  return out;
}

// Joins 1-minute candles into longer ones, with rows twice as tall from 15 minutes up. Highest and lowest delta follow the running total minute by minute.
export function aggregate(bars, minutes) {
  const sec = minutes * 60, tall = minutes >= 15 ? 2 : 1, out = []; let b = null;
  for (const k of bars) {
    const t = Math.floor(k.t / sec) * sec; // 09:15 IST falls on a whole 15 minutes, so every size starts at the open
    if (!b || b.t !== t) { out.push((b = { ...k, t, step: k.step * tall, cells: tall > 1 ? [] : [...k.cells], sw: [...k.sw], ice: [...k.ice] })); if (tall > 1) lay(b, k); continue; }
    const run = b.buy - b.sell; b.dx = Math.max(b.dx, run + k.dx); b.dn = Math.min(b.dn, run + k.dn); b.h = Math.max(b.h, k.h); b.l = Math.min(b.l, k.l); b.c = k.c;
    for (const f of ['buy', 'sell', 'sure', 'ofi', 'n', 'big', 'bigN']) b[f] += k[f]; b.est ||= k.est; b.part ||= k.part; b.sw.push(...k.sw); b.ice.push(...k.ice);
    lay(b, k);
  }
  return out;
}
function lay(b, k) { for (let i = 0; i < k.cells.length; i += 3) put(b.cells, k.step === b.step ? k.cells[i] : levelOf(k.cells[i] * k.step, b.step), k.cells[i + 1], k.cells[i + 2]); }

// Live candles win. Estimates only fill minutes the feed did not fully see; in a covered minute, no candle means no trade.
export function merge(live, est, covered = new Set()) { const have = new Set(live.filter((b) => !b.part && b.buy + b.sell > 0).map((b) => b.t)), half = new Set(live.filter((b) => b.part).map((b) => b.t)); return [...live.filter((b) => have.has(b.t)), ...est.filter((b) => !have.has(b.t) && (half.has(b.t) || !covered.has(b.t)))].sort((a, b) => a.t - b.t); }
// The longer candles whose every minute was covered.
export function coveredBlocks(covered, minutes) { const n = new Map(), sec = minutes * 60; for (const t of covered) { const k = Math.floor(t / sec) * sec; n.set(k, (n.get(k) || 0) + 1); } return new Set([...n].filter(([, c]) => c === minutes).map(([t]) => t)); }
