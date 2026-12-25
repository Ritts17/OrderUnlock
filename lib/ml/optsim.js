// Option trade simulator for the opening-range breakout pick. Checked against real prices: entry premiums are within about
// 0.5% of traded prices at the median, and simulated day returns correlate 0.95 with NSE's closing option prices.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { price, impliedVol } from './bs.js';

// ---- time and cost, shared with the live picker
export const OVERNIGHT = 0.25; // share of a day's movement that happens while the market is shut
export const yearsLeft = (sessionsAfterToday, partOfTodayDone) => Math.max(0, sessionsAfterToday + (1 - OVERNIGHT) * (1 - partOfTodayDone)) / 252;
export const sessionPart = (istMin) => Math.max(0, Math.min(1, (istMin - 555) / 375));
export const SLIP = 0.0075; // paid on each side for the bid-ask spread
// Net return on premium for one lot, after slippage, brokerage (₹20 an order), STT, exchange fees, stamp duty and GST.
export function netReturn(buy, sell, lot, slip = SLIP) { const B = buy * (1 + slip) * lot, S = Math.max(0, sell * (1 - slip)) * lot; return (S - B - (40 * 1.18 + (B + S) * 0.0003553 * 1.18 + S * 0.0015 + B * 0.00003 + (B + S) * 0.000001)) / B; }

// ---- history: one dense array [stock][day][bar][o,h,l,c,v]; NIFTY is stock 0
export const O = 0, H = 1, L = 2, C = 3, V = 4;
const iso = (d) => new Date(d * 86400000).toISOString().slice(0, 10), name = (s) => s.replace(/[^A-Z0-9-]/g, '_');
export class History {
  constructor(ml, syms) {
    this.ml = ml; this.syms = ['NIFTY', ...syms.filter((s) => fs.existsSync(path.join(ml, 'b5', `${name(s)}.b5`)))]; const days = this.scan('NIFTY', null); this.days = [...days].sort((a, b) => a - b); this.iso = this.days.map(iso); this.D = this.days.length; this.di = new Map(this.days.map((d, i) => [d, i]));
    this.a = new Float32Array(this.syms.length * this.D * 375); this.syms.forEach((s, k) => this.scan(s, k)); this.cache = new Map(); this.eIdx = new Map();
  }
  scan(sym, k) {
    const b = fs.readFileSync(path.join(this.ml, 'b5', `${name(sym)}.b5`)), cnt = new Map(), n = b.length / 24;
    for (let i = 0; i < n; i++) { const p = i * 24, t = b.readUInt32LE(p) + 19800, m = Math.floor((t % 86400) / 60); if (m < 555 || m >= 930) continue; const d = Math.floor(t / 86400); cnt.set(d, (cnt.get(d) || 0) + 1); if (k == null) continue; const di = this.di.get(d); if (di == null) continue; const q = (k * this.D + di) * 375 + ((m - 555) / 5) * 5; for (let f = 0; f < 5; f++) this.a[q + f] = b.readFloatLE(p + 4 + f * 4); }
    if (k == null) return [...cnt].filter(([, c]) => c >= 70).map(([d]) => d);
    for (const di of this.di.values()) { const q = (k * this.D + di) * 375; let last = 0, miss = 0; for (let i = 0; i < 75; i++) if (!this.a[q + i * 5 + 3]) miss++; if (miss > 5 || !this.a[q + 3]) { this.a[q + 3] = 0; continue; } for (let i = 0; i < 75; i++) { const z = q + i * 5; if (!this.a[z + 3]) this.a[z] = this.a[z + 1] = this.a[z + 2] = this.a[z + 3] = last; last = this.a[z + 3]; } }
  }
  at(s, d, b, f) { return this.a[(s * this.D + d) * 375 + b * 5 + f]; }
  ok(s, d) { return d >= 0 && d < this.D && this.a[(s * this.D + d) * 375 + 3] > 0; }
  bars(s, d, n = 75) { const out = []; for (let b = 0; b < n; b++) out.push({ o: this.at(s, d, b, O), h: this.at(s, d, b, H), l: this.at(s, d, b, L), c: this.at(s, d, b, C), v: this.at(s, d, b, V) }); return out; }
  daily(s, d) { let h = -Infinity, l = Infinity; for (let b = 0; b < 75; b++) { h = Math.max(h, this.at(s, d, b, H)); l = Math.min(l, this.at(s, d, b, L)); } return { o: this.at(s, d, 0, O), h, l, c: this.at(s, d, 74, C) }; }
  chain(d) { if (!this.cache.has(d)) { let v = null; try { v = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(this.ml, 'opt', `${this.iso[d]}.json.gz`)))); } catch {} this.cache.set(d, v); if (this.cache.size > 12) this.cache.delete(this.cache.keys().next().value); } return this.cache.get(d); }
  expiryIndex(e) { let i = this.eIdx.get(e); if (i == null) { i = this.iso.findLastIndex((x) => x <= e); const last = this.iso.at(-1); if (last < e) { i = this.D - 1; for (let t = Date.parse(last) + 864e5; t <= Date.parse(e); t += 864e5) if (![0, 6].includes(new Date(t).getUTCDay())) i++; } this.eIdx.set(e, i); } return i; }
  left(e, d, part) { return yearsLeft(this.expiryIndex(e) - d, part); }

  // The option the live app would choose: known from the previous day's closing file.
  option(s, d, dir, px, { minDays = 6 } = {}) {
    const c = this.chain(d - 1)?.[this.syms[s]]; if (!c) return null; const f = c.spot / this.at(s, d - 1, 74, C); if (!(f > 0.02 && f < 50)) return null; const raw = px * f; // f undoes later splits and bonuses
    const e = Object.keys(c.exp).find((x) => (Date.parse(x) - Date.parse(this.iso[d])) / 864e5 >= minDays); if (!e) return null; const ks = Object.keys(c.exp[e]).map(Number); if (ks.length < 6) return null;
    const k = ks.reduce((a, x) => (Math.abs(x - raw) < Math.abs(a - raw) ? x : a)); if (Math.abs(k / raw - 1) > 0.04) return null; const q = c.exp[e][k], o = dir > 0 ? 0 : 6, type = dir > 0 ? 'CE' : 'PE'; if (!(q[o + 4] > 0)) return null;
    const iv = impliedVol(type, q[o + 3], c.spot, k, this.left(e, d - 1, 1)); return iv ? { e, k, type, iv, f, lot: c.lot, turnover: (q[o + 4] * c.lot * q[o + 3]) / 1e7, dOI: c.oi - c.dOI > 0 ? (c.dOI / (c.oi - c.dOI)) * 100 : 0 } : null;
  }
  edge(s, d, dir) { let v = dir > 0 ? -Infinity : Infinity; for (let b = 0; b < 3; b++) v = dir > 0 ? Math.max(v, this.at(s, d, b, H)) : Math.min(v, this.at(s, d, b, L)); return v; } // broken side of the opening range
  // Candle history is adjusted for splits and bonuses, but a few days around them are not. True when this day's candles are on
  // the scale the trade started with, judged by NSE's own share price.
  sameScale(op, s, d) { const c = this.chain(d)?.[this.syms[s]]; if (c) return Math.abs(c.spot / this.at(s, d, 74, C) / op.f - 1) < 0.04; return d < 1 || !this.ok(s, d - 1) || Math.abs(this.at(s, d, 0, O) / this.at(s, d - 1, 74, C) - 1) < 0.15; }
  premium(op, px, d, b, iv = op.iv) { return Math.max(0.05, price(op.type, px * op.f, op.k, this.left(op.e, d, b / 75), iv)); }
  closeIv(op, s, d) { const c = this.chain(d)?.[this.syms[s]], q = c?.exp?.[op.e]?.[op.k], o = op.type === 'CE' ? 0 : 6; return q && q[o + 4] > 0 ? impliedVol(op.type, q[o + 3], c.spot, op.k, this.left(op.e, d, 1)) : null; }

  // R = { stopAtr, reward (target / risk in premium, 0 = none), maxDays, carry: 'always' | 'intact' (share still outside its opening range) | 'win' | 'strong' }
  // Entry at the open of bar T. When one bar touches both stop and target, the stop counts.
  trade(s, d, T, dir, atr, R, op = this.option(s, d, dir, this.at(s, d, T, O), R), slip) {
    if (!op) return null; const e = this.at(s, d, T, O), p0 = this.premium(op, e, d, T); if (p0 < 2) return null; const stop = e - dir * R.stopAtr * atr, ps = this.premium(op, stop, d, T), risk = p0 - ps; if (!(risk > 0)) return null;
    const target = R.reward ? p0 + R.reward * risk : Infinity, cap = d + R.maxDays - 1; if (cap >= this.D) return null; let iv = op.iv, out = null, why, day, b;
    done: for (day = d; day <= cap; day++) {
      if (!this.ok(s, day) || !this.sameScale(op, s, day)) return null; let dh = -Infinity, dl = Infinity;
      for (b = 0; b < 75; b++) {
        const h = this.at(s, day, b, H), l = this.at(s, day, b, L); dh = Math.max(dh, h); dl = Math.min(dl, l); if (day === d && b < T) continue; const bad = dir > 0 ? l : h, good = dir > 0 ? h : l;
        if (day > d && b === 0) { const o = this.at(s, day, 0, O), x = this.premium(op, o, day, 0, iv); if ((o - stop) * dir <= 0) { out = x; why = 'Gap through stop'; break done; } if (x >= target) { out = x; why = 'Target'; break done; } }
        if ((bad - stop) * dir <= 0) { out = this.premium(op, stop, day, b + 1, iv); why = 'Stop'; break done; }
        if (this.premium(op, good, day, b + 1, iv) >= target) { out = target; why = 'Target'; break done; }
        if (b === 71) { // 15:15
          const c = this.at(s, day, b, C), x = this.premium(op, c, day, 72, iv); if (day === cap) { out = x; why = R.maxDays > 1 ? 'Time limit' : '15:15'; break done; }
          const pos = dir > 0 ? (c - dl) / (dh - dl || 1) : (dh - c) / (dh - dl || 1); if (!(R.carry === 'always' || (R.carry === 'intact' && (c - this.edge(s, d, dir)) * dir > 0) || (x > p0 && (R.carry === 'win' || pos >= 0.7)))) { out = x; why = 'Not carried'; break done; }
        }
      }
      iv = this.closeIv(op, s, day) || iv;
    }
    return { net: netReturn(p0, out, op.lot, slip), risk: risk / p0, why, held: day - d + 1, entry: p0, exit: out, op };
  }
}
