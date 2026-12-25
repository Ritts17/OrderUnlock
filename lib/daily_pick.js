// Daily option pick: one F&O stock a day, with the option to buy, its stop, target and carry-forward decision.
//
//   1. At the decision time, take every stock whose price has closed outside its opening range and is still outside.
//   2. A model (trained by scripts/train-pick.js on 2.5 years of 5-minute bars and real option prices) ranks them.
//   3. Buy the call (up) or put (down) of the best one, then follow fixed exit rules.
//
// The rules live in the model file, so the app always trades exactly what was backtested.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { SECTOR_MAP } from './universe.js';
import { orbVector, breakout, dayContext, NAMES, OR_BARS } from './ml/orb.js';
import { linear } from './ml/ridge.js';
import { price as bs, impliedVol, greeks } from './ml/bs.js';
import { yearsLeft, netReturn, sessionPart } from './ml/optsim.js';
import { completeDaily, istDay, istMinute } from './ml/features.js';
import { readBars } from './ml/history.js';
import { session, groupDays } from './ml/replay.js';
import { loadFo } from './nse.js';

const HERE = path.dirname(fileURLToPath(import.meta.url)), r2 = (n) => Math.round(n * 100) / 100, tick = (n) => Math.max(0.05, Math.round(n * 20) / 20);
const iso = (d) => new Date(d * 86400000).toISOString().slice(0, 10), hm = (t) => new Date(t * 1000).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false });

export class DailyPicker {
  constructor(o) {
    Object.assign(this, o); this.dir = path.join(o.dataDir, 'daily-pick'); fs.mkdirSync(this.dir, { recursive: true });
    this.file = path.join(this.dir, 'picks.json'); this.picks = readJson(this.file, []); this.training = false; this.lastTry = 0; this.vol = { day: null, m: new Map() }; this.busyDay = null; this.loadModel();
  }
  loadModel() { this.m = null; for (const f of [path.join(this.dataDir, 'pick_model.json'), path.join(HERE, 'ml', 'pick-default.json')]) { const m = readJson(f, null); if (m?.version === 1 && m.w.length === NAMES.length) { this.m = m; break; } } this.report = this.m && { ready: true, ...this.m.report, trainedAt: this.m.trainedAt, rules: this.m.rules }; }
  save() { const t = `${this.file}.tmp`; fs.writeFileSync(t, JSON.stringify(this.picks, null, 1)); fs.renameSync(t, this.file); }
  tradingDays(from, to) { let n = 0; for (let d = Date.parse(from) + 86400000; d <= Date.parse(to); d += 86400000) if (this.market.isTradingDay(new Date(d).toISOString().slice(0, 10))) n++; return n; }

  // What came before `day`, from 5-minute candles like the training data (Yahoo's daily close is NSE's averaged official price,
  // which is not the same). Volume by bar is a 14-session average; the 09:15 bar is skipped because Yahoo reports it as zero.
  before(sym, day) {
    if (this.vol.day !== day) this.vol = { day, m: new Map() }; let v = this.vol.m.get(sym); if (v !== undefined) return v; v = null;
    const all = new Map([...groupDays(session(readBars(this.market.cache, sym, '5m') || [])), ...groupDays(session(this.feed.candles.get(sym) || []))]), days = [...all.keys()].filter((d) => d < day && all.get(d).length >= 60).sort((a, b) => a - b), use = days.slice(-14);
    if (use.length >= 4) {
      const vol = new Array(75).fill(0); for (const d of use) for (const k of all.get(d)) { const i = Math.floor((istMinute(k.t) - 555) / 5); if (i > 0 && i < 75) vol[i] += k.v / use.length; }
      let past = days.slice(-25).map((d) => { const b = all.get(d); return { o: b[0].o, h: Math.max(...b.map((k) => k.h)), l: Math.min(...b.map((k) => k.l)), c: b.at(-1).c }; }); if (past.length < 22) past = completeDaily(this.market.daily.get(sym), this.feed.candles.get(sym), day).filter((k) => istDay(k.t) < day).slice(-25);
      v = { vol, ctx: dayContext(past) };
    }
    this.vol.m.set(sym, v); return v;
  }
  // Ranked candidates using only the first T bars of `day`.
  rank(day, T, fo = this.market.fo) {
    const need = this.m, bars = new Map(), nb = groupDays(session(this.feed.candles.get(this.niftySym) || [])), nd = [...nb.keys()].sort((a, b) => a - b), np = nb.get(nd[nd.indexOf(day) - 1])?.at(-1).c, nt = nb.get(day)?.filter((k) => istMinute(k.t) < 555 + T * 5);
    if (!need || !np || !nt?.length) return { list: [], ready: 0 };
    for (const s of this.stocks()) { const g = groupDays(session(this.feed.candles.get(s) || [])).get(day)?.filter((k) => istMinute(k.t) < 555 + T * 5); if (g?.length >= T - 1 && istMinute(g.at(-1).t) >= 555 + (T - 1) * 5) bars.set(s, g); }
    const ctx = new Map(), chg = new Map(), sec = new Map(); for (const [s, b] of bars) { const c = this.before(s, day)?.ctx; if (!c || Math.abs(b[0].o / c.pdc - 1) > 0.18) continue; ctx.set(s, c); const g = (b.at(-1).c / c.pdc - 1) * 100; chg.set(s, g); const k = SECTOR_MAP[s] || 'x'; if (!sec.has(k)) sec.set(k, []); sec.get(k).push(g); }
    const all = [...chg.values()], mean = (a) => a.reduce((x, y) => x + y, 0) / (a.length || 1), mkt = mean(all), breadth = (all.filter((x) => x > 0).length / (all.length || 1)) * 2 - 1, nc = nt.at(-1).c, nifty = { chg: (nc / np - 1) * 100, open: (nc / nt[0].o - 1) * 100, gap: (nt[0].o / np - 1) * 100 }, out = [];
    for (const [s, c] of ctx) {
      const b = bars.get(s), o = breakout(b); if (!o?.dir) continue; const op = this.option(s, day, o.dir, b.at(-1).c, T, fo); if (!op || op.turnover < this.m.rules.minTurnover) continue;
      const v = this.before(s, day).vol, f = fo.futures[s] || [], oi = f.reduce((p, k) => p + k.oi, 0), dn = f.reduce((p, k) => p + k.dOI, 0), x = orbVector({ bars: b, dir: o.dir, ctx: c, volBase: v.slice(1, T).reduce((p, q) => p + q, 0), orBase: v.slice(1, OR_BARS).reduce((p, q) => p + q, 0), nifty, sector: mean(sec.get(SECTOR_MAP[s] || 'x')) - mkt, breadth, iv: op.iv, dOI: oi - dn > 0 ? (dn / (oi - dn)) * 100 : 0 });
      out.push({ sym: s, dir: o.dir, score: linear(this.m, x), x, atr: c.atr, price: b.at(-1).c, option: op, orHi: o.hi, orLo: o.lo, ban: this.market.ban.date === iso(day) && this.market.ban.list.includes(s) });
    }
    out.sort((a, b) => b.score - a.score); return { list: out, ready: bars.size };
  }
  // Same rule as the backtest: nearest expiry at least `minDays` away, strike nearest the price, priced from yesterday's volatility.
  option(sym, day, dir, px, T, fo = this.market.fo) {
    const c = fo?.chains[sym]; if (!c) return null; const type = dir > 0 ? 'CE' : 'PE', p = dir > 0 ? 'ce' : 'pe', today = iso(day), R = this.m.rules;
    const e = Object.keys(c.expiries).find((x) => (Date.parse(x) - Date.parse(today)) / 86400000 >= R.minDays), ks = e && c.expiries[e]; if (!ks?.length) return null;
    const row = ks.reduce((a, r) => (Math.abs(r.strike - px) < Math.abs(a.strike - px) ? r : a)); if (Math.abs(row.strike / px - 1) > 0.04 || !(row[`${p}Vol`] > 0)) return null;
    const n0 = this.tradingDays(fo.day, e), iv = impliedVol(type, row[`${p}Ltp`], c.spot, row.strike, yearsLeft(n0, 1)); if (!iv) return null; const n = this.tradingDays(today, e);
    return { type, strike: row.strike, expiry: e, lot: c.lot, iv, est: tick(bs(type, px, row.strike, yearsLeft(n, (T * 5) / 375), iv)), turnover: (row[`${p}Vol`] * c.lot * row[`${p}Ltp`]) / 1e7, eodDay: fo.day };
  }
  // Premium now: the live quote when there is one, otherwise the model price at the current share price.
  premium(o, sym, px, now) {
    const q = this.live?.quote(sym, o.expiry, o.strike, o.type); if (q?.ltp > 0 && now - q.ts < 120) return { v: q.ltp, live: true, bid: q.bid, ask: q.ask };
    return { v: tick(bs(o.type, px, o.strike, yearsLeft(this.tradingDays(iso(istDay(now)), o.expiry), sessionPart(istMinute(now))), o.iv)), live: false };
  }
  grade(z) { const b = this.m.report.buckets?.filter((x) => x.min == null || z >= x.min).at(-1); return { label: z >= this.m.rules.strong ? 'Strong' : z >= this.m.rules.normal ? 'Normal' : 'Weak', bucket: b || null }; }

  build(c, day, T, now, live) {
    const R = this.m.rules, u = live ? this.feed.quotes.get(c.sym)?.price || c.price : c.price, o = { ...((live && this.option(c.sym, day, c.dir, u, T)) || c.option) }, pr = live ? this.premium(o, c.sym, u, now) : { v: o.est, live: false }, entry = pr.live && pr.ask ? pr.ask : pr.v, stopU = u - c.dir * R.stopAtr * c.atr;
    if (pr.live) { const v = impliedVol(o.type, pr.v, u, o.strike, yearsLeft(this.tradingDays(iso(day), o.expiry), sessionPart(istMinute(now)))); if (v) o.iv = v; }
    const t = yearsLeft(this.tradingDays(iso(day), o.expiry), (T * 5) / 375), atStop = tick(bs(o.type, stopU, o.strike, t, o.iv)), stop = Math.min(atStop, entry - 0.05), risk = entry - stop, target = tick(entry + risk * R.reward), z = (c.score - this.m.mean) / this.m.sd;
    return { id: iso(day), day: iso(day), at: now, sym: c.sym, sector: SECTOR_MAP[c.sym] || '', dir: c.dir, z: r2(z), grade: this.grade(z), ban: c.ban, option: { ...o, name: `${c.sym} ${o.strike} ${o.type}` }, share: { entry: r2(u), stop: r2(stopU), atr: r2(c.atr), orHi: r2(c.orHi), orLo: r2(c.orLo) },
      premium: { entry: r2(entry), stop: r2(stop), target: r2(target), live: pr.live }, rr: r2((target - entry) / risk), cost: r2(entry * o.lot), maxLoss: r2(-netReturn(entry, stop, o.lot) * entry * o.lot), maxGain: r2(netReturn(entry, target, o.lot) * entry * o.lot), greeks: round(greeks(o.type, u, o.strike, t, o.iv)), why: this.why(c.x), status: 'OPEN', now: r2(entry), best: 0, log: [{ at: now, text: `Picked at ₹${r2(entry)}` }], held: 1 };
  }
  why(x) { return NAMES.map((n, i) => ({ name: n, v: (this.m.w[i] * (x[i] - this.m.mu[i])) / this.m.sd })).filter((q) => !/×/.test(q.name)).sort((a, b) => Math.abs(b.v) - Math.abs(a.v)).slice(0, 6).map((q) => ({ name: q.name, v: r2(q.v) })); }

  // Called every few seconds.
  step(now = Date.now() / 1000) {
    if (!this.m) return; const day = istDay(now), min = istMinute(now), d = iso(day), T = this.m.rules.bars, at = 555 + T * 5; if (!this.market.isTradingDay(d)) return this.maybeTrain(now); let dirty = false;
    if (min >= at && min < at + 12 && !this.picks.some((p) => p.day === d) && this.fresh(day, T, now, at)) {
      const r = this.rank(day, T); this.preview = r.list.slice(0, 5).map((c) => brief(c, this.m));
      const best = r.list.find((c) => !c.ban); if (best) {
        this.live?.watch(best.sym, d, 8, best.option.expiry); const q = this.live?.quote(best.sym, best.option.expiry, best.option.strike, best.option.type);
        if (q?.ltp > 0 || !this.live?.stream || this.live.stream.state !== 'live' || (this._ask ??= now) + 20 < now) { const p = this.build(best, day, T, now, true); p.others = r.list.filter((c) => c !== best && !c.ban).slice(0, 4).map((c) => brief(c, this.m)); this.picks.push(p); dirty = true; this._ask = null; this.tell(`${p.grade.label} pick: BUY ${p.option.name} (${p.option.expiry}) near ₹${p.premium.entry}\nStop ₹${p.premium.stop} · Target ₹${p.premium.target} · 1 lot ${p.option.lot}\n${p.sym} at ₹${p.share.entry}, exit if it crosses ₹${p.share.stop}${p.grade.label === 'Weak' ? '\nWeak score: the backtest says skip days like this.' : ''}`); }
      }
    }
    if (min >= 555 && min < 930) for (const p of this.picks) if (p.status === 'OPEN') dirty = this.follow(p, now, min, d) || dirty;
    if (dirty || (this.picks.some((p) => p.status === 'OPEN') && now - (this._saved || 0) > 30)) { this.save(); this._saved = now; }
    if (min >= 960) this.maybeTrain(now);
  }
  // True once finished candles up to the decision time are in, with volume, for nearly every stock. Gives up waiting after 4 minutes.
  fresh(day, T, now, at) {
    if (!this.feed.refresh) return true; const f = this._f?.day === day ? this._f : (this._f = { day, busy: false, runs: 0, ok: false }); if (f.ok) return true; if (f.busy || now % 60 < 5 && istMinute(now) === at) return false;
    const list = this.stocks(), last = 555 + (T - 1) * 5, have = f.runs ? list.filter((s) => this.feed.candles.get(s)?.some((k) => istDay(k.t) === day && istMinute(k.t) === last && k.v > 0)).length : 0;
    if (f.runs && (have >= list.length * 0.85 || istMinute(now) >= at + 4)) { f.ok = true; return true; }
    f.busy = true; this.feed.refresh([...list, this.niftySym]).catch(() => {}).then(() => { f.busy = false; f.runs++; }); return false;
  }
  follow(p, now, min, d) {
    const R = this.m.rules, u = this.feed.quotes.get(p.sym), o = p.option; if (!u || istDay(u.ts) !== istDay(now)) return false; this.live?.watch(p.sym, d, 8, o.expiry); const pr = this.premium(o, p.sym, u.price, now), was = p.now; p.held = this.tradingDays(p.day, d) + 1;
    p.now = r2(pr.v); p.live = pr.live; p.shareNow = u.price; p.best = r2(Math.max(p.best, pr.v / p.premium.entry - 1)); p.net = r2(netReturn(p.premium.entry, pr.v, o.lot) * 100); p.pnl = r2((p.net / 100) * p.cost);
    const close = (why, px) => { Object.assign(p, { status: 'CLOSED', exit: r2(px), exitAt: now, why_exit: why, now: r2(px), net: r2(netReturn(p.premium.entry, px, o.lot) * 100) }); p.pnl = r2((p.net / 100) * p.cost); p.log.push({ at: now, text: `${why} at ₹${r2(px)}, ${p.net > 0 ? '+' : ''}${p.net}% after costs` }); this.tell(`EXIT ${o.name}: ${why} at ₹${r2(px)} (${p.net > 0 ? '+' : ''}${p.net}% after costs)`); return true; };
    if ((u.price - p.share.stop) * p.dir <= 0) return close('Stop: the share crossed its level', pr.v);
    if (pr.v >= p.premium.target) return close('Target reached', pr.v);
    if (min >= 915 && p.decided !== d) {
      p.decided = d; if (p.held >= R.maxDays) return close(`Time limit of ${R.maxDays} sessions`, pr.v);
      if (o.expiry <= d) return close('Expiry day', pr.v);
      const keep = this.carry(p, u.price, pr.v, d); p.log.push({ at: now, text: keep ? 'Carry forward: still valid at 15:15' : 'Not strong enough to carry' }); if (!keep) return close('Closed at 15:15', pr.v); this.tell(`CARRY ${o.name} overnight. Same stop: ${p.sym} ₹${p.share.stop}.`); return true;
    }
    return was !== p.now;
  }
  carry(p, u, prem, d) {
    const rule = this.m.rules.carry; if (rule === 'always') return true; if (rule === 'intact') return (u - (p.dir > 0 ? p.share.orHi : p.share.orLo)) * p.dir > 0; if (prem <= p.premium.entry) return false; if (rule === 'win') return true;
    const b = groupDays(session(this.feed.candles.get(p.sym) || [])).get(istDay(Date.parse(`${d}T12:00:00+05:30`) / 1000)) || [], h = Math.max(u, ...b.map((k) => k.h)), l = Math.min(u, ...b.map((k) => k.l)); return (p.dir > 0 ? (u - l) / (h - l || 1) : (h - u) / (h - l || 1)) >= 0.7;
  }
  tell(t) { this.notify?.send(`OrderUnlock daily pick\n${t}\nEducational, not advice.`); }

  // The last finished session replayed with the same rules, so the page is useful when the market is shut.
  async example() {
    const nb = groupDays(session(this.feed.candles.get(this.niftySym) || [])), day = [...nb.keys()].sort((a, b) => a - b).at(-1), T = this.m?.rules.bars; if (!day || nb.get(day).length < 70) return null; const key = `${day}:${this.market.fo?.day}:${this.m.trainedAt}`; if (this._ex?.key === key) return this._ex.v;
    let fo = this.market.fo; if (!fo) return null; if (fo.day >= iso(day)) { const before = this.market.sessions(6).find((x) => x < iso(day)); fo = this._prev?.day === before ? this._prev : (this._prev = await loadFo(before)); if (!fo) return null; }
    const r = this.rank(day, T, fo), best = r.list.find((c) => !c.ban); if (!best) return null; const bars = groupDays(session(this.feed.candles.get(best.sym))).get(day), p = this.build(best, day, T, bars[T - 1].t + 300, false), o = p.option, left = this.tradingDays(iso(day), o.expiry); p.others = r.list.slice(1, 5).map((c) => brief(c, this.m));
    const end = (why, px, t) => { Object.assign(p, { status: 'CLOSED', why_exit: why, exit: r2(px), net: r2(netReturn(p.premium.entry, px, o.lot) * 100) }); p.log.push({ at: t, text: `${why} at about ₹${r2(px)}` }); };
    for (const k of bars.slice(T)) {
      const part = sessionPart(istMinute(k.t) + 5), bad = p.dir > 0 ? k.l : k.h, good = p.dir > 0 ? k.h : k.l; if ((bad - p.share.stop) * p.dir <= 0) { end('Stop', p.premium.stop, k.t + 300); break; } if (bs(o.type, good, o.strike, yearsLeft(left, part), o.iv) >= p.premium.target) { end('Target', p.premium.target, k.t + 300); break; }
      if (istMinute(k.t) >= 910) { const x = tick(bs(o.type, k.c, o.strike, yearsLeft(left, part), o.iv)), R = this.m.rules; if (R.maxDays < 2 || !this.carry(p, k.c, x, iso(day))) end('Closed at 15:15', x, k.t + 300); else { p.now = r2(x); p.net = r2(netReturn(p.premium.entry, x, o.lot) * 100); p.log.push({ at: k.t + 300, text: `Carried forward at about ₹${r2(x)}` }); } break; }
    }
    p.pnl = r2(((p.net ?? 0) / 100) * p.cost); this._ex = { key, v: p }; return p;
  }

  view() {
    const m = this.m; if (!m) return { ready: false }; const now = Date.now() / 1000, d = iso(istDay(now)), today = this.picks.find((p) => p.day === d) || null, closed = this.picks.filter((p) => p.status === 'CLOSED'), at = 555 + m.rules.bars * 5;
    return { ready: true, date: d, tradingDay: this.market.isTradingDay(d), decisionAt: `${String(Math.floor(at / 60)).padStart(2, '0')}:${String(at % 60).padStart(2, '0')}`, minutes: m.rules.bars * 5, rules: m.rules, today, open: this.picks.filter((p) => p.status === 'OPEN' && p.day !== d), preview: today ? null : this.preview || null, history: this.picks.slice(-60).reverse(), record: { n: closed.length, wins: closed.filter((p) => p.net > 0).length, avg: closed.length ? r2(closed.reduce((t, p) => t + p.net, 0) / closed.length) : null, pnl: r2(closed.reduce((t, p) => t + p.pnl, 0)) }, report: this.report, telegram: !!this.notify?.on, training: this.training };
  }

  // After the close: add the day's data and retrain in a separate process. Needs the downloaded history (npm run history).
  maybeTrain(now) {
    if (this.training || Date.now() - this.lastTry < 3 * 3600e3 || !this.m) return; let d = istDay(now); if (istMinute(now) < 1080) d--; for (let i = 0; i < 12 && !this.market.isTradingDay(iso(d)); i++) d--; // NSE's option file is out by 18:00
    if (this.m.lastSession >= iso(d) || !fs.existsSync(path.join(this.dataDir, 'ml', 'b5', 'NIFTY.b5'))) return; const m = istMinute(now); if (this.market.isTradingDay(iso(istDay(now))) && m >= 530 && m < 1080) return;
    this.training = true; this.lastTry = Date.now(); const run = (f) => new Promise((ok) => { const p = spawn(process.execPath, [path.join(HERE, '..', 'scripts', f)], { env: { ...process.env, DATA_DIR: this.dataDir }, stdio: ['ignore', 'ignore', 'pipe'] }); let e = ''; p.stderr.on('data', (b) => { e = (e + b).slice(-400); }); p.on('error', () => ok(false)); p.on('exit', (c) => { if (c) console.warn(`[daily pick] ${f}:`, e.trim() || c); ok(!c); }); });
    run('fetch-history.js').then((ok) => ok && run('train-pick.js')).then((ok) => { this.training = false; if (ok) this.loadModel(); });
  }
}
const brief = (c, m) => ({ sym: c.sym, dir: c.dir, z: r2((c.score - m.mean) / m.sd), option: `${c.option.strike} ${c.option.type}`, ban: c.ban });
const round = (g) => Object.fromEntries(Object.entries(g).map(([k, v]) => [k, +v.toPrecision(3)]));
function readJson(f, d) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } }
