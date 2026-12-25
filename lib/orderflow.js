// Order flow behind each candle: how much was bought at the ask and sold at the bid, price by price.
//
// LIVE:     Angel One's feed gives the best bid/ask and the traded volume several times a second. Volume that
//           trades at the ask is counted as aggressive buying, at the bid as aggressive selling (the "quote rule").
// ESTIMATE: for candles the feed did not see, 1-minute candles are split by where each one closed in its range.
//           That is a known approximation, and every such candle is marked `est`.
//
// NSE does not publish WHO is behind a trade. "Big trades" are large, not proven to be institutions.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const FIVE = 300, IST = 19800;
export const dayOf = (t) => Math.floor((t + IST) / 86400);
const iso = (t) => new Date((t + IST) * 1000).toISOString().slice(0, 10);
const r2 = (n) => Math.round(n * 100) / 100;

// Price step for the ladder: about 0.05% of price, rounded to a tidy tick.
export function stepFor(price) { const raw = price * 0.0005; return [0.05, 0.1, 0.25, 0.5, 1, 2, 2.5, 5, 10, 20, 25, 50].find((s) => s >= raw) || 100; }
const newBar = (t, px, step, est) => ({ t, o: px, h: px, l: px, c: px, buy: 0, sell: 0, big: 0, bigN: 0, step, est: !!est, cells: {} });
const addCell = (b, px, buy, sell) => { const k = (Math.floor(px / b.step + 1e-6) * b.step).toFixed(2), c = (b.cells[k] ??= [0, 0]); c[0] += sell; c[1] += buy; b.buy += buy; b.sell += sell; };

// Which side was aggressive, given the quote just before the trade. +1 buyer, -1 seller, 0 unknown.
export function aggressor(px, bid, ask, lastPx, lastSide) {
  if (bid > 0 && ask > 0 && ask >= bid) { if (px >= ask) return 1; if (px <= bid) return -1; const mid = (bid + ask) / 2; if (px > mid) return 1; if (px < mid) return -1; }
  return px > lastPx ? 1 : px < lastPx ? -1 : lastSide || 0;
}

export class OrderFlow {
  constructor(dir, { bigValue = 2.5e6 } = {}) { this.dir = dir; this.bigValue = bigValue; this.live = new Map(); this.day = null; this.dirty = false; this.heard = 0; this.gap = 0; if (dir) { fs.mkdirSync(dir, { recursive: true }); this.load(iso(Date.now() / 1000)); } }
  file(day) { return path.join(this.dir, `flow-${day}.json`); }
  load(day) { this.day = day; this.live.clear(); try { for (const [s, x] of Object.entries(JSON.parse(fs.readFileSync(this.file(day), 'utf8')))) this.live.set(s, { bars: x, last: null }); } catch {} }
  save() {
    if (!this.dirty || !this.dir) return; this.dirty = false;
    const f = this.file(this.day), body = JSON.stringify(Object.fromEntries([...this.live].map(([s, x]) => [s, x.bars])));
    fs.promises.writeFile(`${f}.tmp`, body).then(() => fs.promises.rename(`${f}.tmp`, f)).catch(() => {});
  }
  // q = { ts (s), ltp, vol (day total), bid, ask }
  tick(sym, q) {
    if (!(q.ltp > 0) || !q.ts) return; const m = Math.floor(((q.ts + IST) % 86400) / 60); if (m < 555 || m >= 930) return;
    const day = iso(q.ts); if (day !== this.day) { if (day < this.day) return; this.save(); this.load(day); }
    // Every stock went quiet for over 10 seconds: the feed was down. What traded meanwhile has no known side, so it is not counted.
    if (q.ts - this.heard > 10) this.gap++; this.heard = Math.max(this.heard, q.ts);
    let x = this.live.get(sym); if (!x) this.live.set(sym, (x = { bars: [], last: null }));
    const seen = x.last && x.gap === this.gap, p = seen ? x.last : null; x.gap = this.gap; const t = Math.floor(q.ts / FIVE) * FIVE; let b = x.bars.at(-1);
    if (!b || t > b.t) { b = newBar(t, q.ltp, stepFor(q.ltp)); x.bars.push(b); }
    if (!p) b.part = true; // joined mid-candle
    b.h = Math.max(b.h, q.ltp); b.l = Math.min(b.l, q.ltp); b.c = q.ltp;
    let side = p?.side || 0;
    if (p && q.vol > p.vol) {
      const dv = q.vol - p.vol; side = aggressor(q.ltp, p.bid, p.ask, p.ltp, p.side);
      addCell(b, q.ltp, side > 0 ? dv : side < 0 ? 0 : dv / 2, side < 0 ? dv : side > 0 ? 0 : dv / 2);
      const value = dv * q.ltp; if (value >= this.bigValue && value >= 6 * (x.avg || 0)) { b.big += side * dv; b.bigN++; } // large in rupees and for this stock
      x.n = (x.n || 0) + 1; x.avg = x.avg ? x.avg + (value - x.avg) / Math.min(x.n, 200) : value;
    }
    x.last = { ltp: q.ltp, vol: Math.max(q.vol, p?.vol || 0), bid: q.bid, ask: q.ask, side }; this.dirty = true;
  }
  // After the close: keep a small copy of every session (no price ladder) for future model training, and drop ladders older than 10 days.
  archive() {
    if (!this.dir || !this.live.size) return; const f = path.join(this.dir, `bars-${this.day}.json.gz`); if (fs.existsSync(f)) return;
    fs.writeFileSync(f, zlib.gzipSync(JSON.stringify(Object.fromEntries([...this.live].map(([s, x]) => [s, x.bars.map((b) => [b.t, b.o, b.h, b.l, b.c, Math.round(b.buy), Math.round(b.sell), Math.round(b.big), b.bigN])])))));
    for (const old of fs.readdirSync(this.dir).filter((x) => /^flow-.*\.json$/.test(x)).sort().slice(0, -10)) fs.unlinkSync(path.join(this.dir, old));
  }
  bars(sym) { return this.live.get(sym)?.bars || []; }
}

// 5-minute footprint estimated from 1-minute candles.
export function estimate(minutes) {
  const out = []; let b = null;
  for (const k of minutes) {
    if (!(k.v > 0)) continue; const t = Math.floor(k.t / FIVE) * FIVE;
    if (!b || b.t !== t) { b = newBar(t, k.o, stepFor(k.c), true); out.push(b); }
    b.h = Math.max(b.h, k.h); b.l = Math.min(b.l, k.l); b.c = k.c;
    const up = k.h > k.l ? (k.c - k.l) / (k.h - k.l) : 0.5, n = Math.max(1, Math.min(40, Math.round((k.h - k.l) / b.step) + 1));
    for (let i = 0; i < n; i++) { const px = n === 1 ? k.c : k.l + ((k.h - k.l) * i) / (n - 1); addCell(b, px, (k.v * up) / n, (k.v * (1 - up)) / n); }
  }
  return out;
}

// Adds what a trader reads from a footprint: delta, running delta, busiest price, imbalances and absorption.
export function study(bars) {
  let cvd = 0, day = null; const vols = [];
  return bars.map((b) => {
    if (dayOf(b.t) !== day) { day = dayOf(b.t); cvd = 0; }
    const v = b.buy + b.sell, delta = b.buy - b.sell; cvd += delta;
    const rows = Object.entries(b.cells).map(([p, [s, a]]) => ({ p: +p, s: Math.round(s), b: Math.round(a) })).sort((x, y) => y.p - x.p), poc = rows.reduce((a, r) => (r.s + r.b > (a ? a.s + a.b : -1) ? r : a), null);
    // Diagonal imbalance: buyers at one price against sellers one step below, and the reverse. Not meaningful on estimates.
    let up = 0, dn = 0, runU = 0, runD = 0;
    if (!b.est) for (let i = 0; i < rows.length; i++) { const lo = rows[i + 1], hi = rows[i - 1], big = v / Math.max(4, rows.length); if (lo && rows[i].b >= 3 * Math.max(1, lo.s) && rows[i].b > big * 0.5) { rows[i].im = 1; up = Math.max(up, ++runU); } else runU = 0; if (hi && rows[i].s >= 3 * Math.max(1, hi.b) && rows[i].s > big * 0.5) { rows[i].im = -1; dn = Math.max(dn, ++runD); } else runD = 0; }
    const avg = vols.length ? vols.reduce((a, x) => a + x, 0) / vols.length : v, heavy = v > avg * 1.5, share = v ? delta / v : 0, pos = b.h > b.l ? (b.c - b.l) / (b.h - b.l) : 0.5; vols.push(v); if (vols.length > 20) vols.shift();
    let tag = null; // absorption needs one-sided aggression that failed to move price; an estimate cannot show that
    if (!b.est && heavy && share < -0.15 && pos > 0.6) tag = 'BUYERS ABSORBING'; else if (!b.est && heavy && share > 0.15 && pos < 0.4) tag = 'SELLERS ABSORBING';
    else if (heavy && share > 0.25 && pos > 0.6) tag = 'STRONG BUYING'; else if (heavy && share < -0.25 && pos < 0.4) tag = 'STRONG SELLING';
    return { t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: Math.round(v), buy: Math.round(b.buy), sell: Math.round(b.sell), delta: Math.round(delta), cvd: Math.round(cvd), big: Math.round(b.big), bigN: b.bigN, est: b.est, part: !!b.part, step: b.step, poc: poc && poc.p, stack: up >= 3 ? 1 : dn >= 3 ? -1 : 0, heavy, tag, rows };
  });
}

// One line per stock for the board. `vwap` is measured on the same bars.
export function summary(bars) {
  const s = study(bars); if (!s.length) return null; const last = s.at(-1), v = s.reduce((a, b) => a + b.v, 0), pv = s.reduce((a, b) => a + ((b.h + b.l + b.c) / 3) * b.v, 0), tail = s.slice(-6), tv = tail.reduce((a, b) => a + b.v, 0);
  const tag = [...s].reverse().find((b) => b.tag);
  return { price: last.c, vwap: v ? r2(pv / v) : null, v, deltaPct: v ? +((100 * last.cvd) / v).toFixed(1) : 0, recentPct: tv ? +((100 * tail.reduce((a, b) => a + b.delta, 0)) / tv).toFixed(1) : 0, big: s.reduce((a, b) => a + b.big * b.c, 0), bigN: s.reduce((a, b) => a + b.bigN, 0), tag: tag ? { t: tag.t, tag: tag.tag } : null, est: s.some((b) => b.est) };
}
// Live candles win; estimates only fill the gaps before and between them.
export function merge(live, est) { const have = new Set(live.filter((b) => !b.part && b.buy + b.sell > 0).map((b) => b.t)); return [...live.filter((b) => have.has(b.t)), ...est.filter((b) => !have.has(b.t))].sort((a, b) => a.t - b.t); }
