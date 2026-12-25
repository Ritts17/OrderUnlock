// Features for the Smart Picks model. The same code runs live and in training, so the model
// always sees the numbers it was trained on. Everything is known at signal time.
// "Signed" = multiplied by the trade direction, so positive always means "with the trade".
const IST = 19800;
export const istDay = (t) => Math.floor((t + IST) / 86400);
export const istMinute = (t) => Math.floor(((t + IST) % 86400) / 60);
const clip = (v, lo, hi) => Math.max(lo, Math.min(hi, Number.isFinite(v) ? v : 0));
const logVol = (v) => Math.log(clip(v || 1, 0.2, 10));

// Yahoo publishes a daily bar late, so finished sessions before `day` that it still lacks are
// built from the 5-minute candles.
export function completeDaily(bars, candles, day) {
  const last = bars?.length ? istDay(bars.at(-1).t) : -Infinity, add = new Map();
  for (const k of candles || []) {
    const d = istDay(k.t); if (d <= last || d >= day) continue;
    const b = add.get(d);
    if (!b) add.set(d, { ...k }); else { b.h = Math.max(b.h, k.h); b.l = Math.min(b.l, k.l); b.c = k.c; b.v += k.v; }
  }
  return add.size ? [...(bars || []), ...add.values()] : bars || [];
}

// Context from finished daily bars (strictly before `day`).
export function dailyContext(bars, day) {
  const past = (bars || []).filter((k) => istDay(k.t) < day);
  if (past.length < 22) return null;
  let atr = 0;
  for (let i = past.length - 14; i < past.length; i++) {
    atr += Math.max(past[i].h - past[i].l, Math.abs(past[i].h - past[i - 1].c), Math.abs(past[i].l - past[i - 1].c));
  }
  const last = past.at(-1), year = past.slice(-250);
  const ret = (n) => (last.c / past.at(-1 - n).c - 1) * 100;
  return {
    atr: atr / 14, pdh: last.h, pdl: last.l, pdc: last.c, r5: ret(5), r20: ret(20),
    high52: Math.max(...year.map((k) => k.h)), low52: Math.min(...year.map((k) => k.l)),
  };
}

// Raw measurements. candles = the 5-day 5-minute window the live feed holds.
export function measure({ candles, prevClose, price, daily, nifty, dir }) {
  if (!daily?.atr || !prevClose || !candles?.length) return null;
  const today = istDay(candles.at(-1).t), byDay = new Map();
  for (const k of candles) { const d = istDay(k.t); if (!byDay.has(d)) byDay.set(d, []); byDay.get(d).push(k); }
  const now = byDay.get(today), older = [...byDay].filter(([d]) => d < today).map(([, v]) => v);
  const vol = (bars, a, b) => bars.slice(a, b).reduce((s, k) => s + (k.v || 0), 0);
  const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
  // Yahoo reports zero volume for the 09:15 bar, so the opening-range volume uses 09:20-09:30.
  const cum = mean(older.map((b) => vol(b, 0, now.length))), orb = mean(older.map((b) => vol(b, 1, 3)));
  const hi = Math.max(...now.map((k) => k.h)), lo = Math.min(...now.map((k) => k.l));
  const or = now.slice(0, 3), open = now[0].o, A = daily.atr, chg = (price / prevClose - 1) * 100;
  const pos = (price - lo) / (hi - lo || 1);
  return {
    fo: ((price - open) / A) * dir, chgA: ((price - prevClose) / A) * dir, gap: (open / prevClose - 1) * 100 * dir,
    rvs: cum ? vol(now, 0, now.length) / cum : 1, rvor: orb ? vol(now, 1, 3) / orb : 1,
    pos: dir > 0 ? pos : 1 - pos, rng: (hi - lo) / A,
    orw: (Math.max(...or.map((k) => k.h)) - Math.min(...or.map((k) => k.l))) / A,
    rs: (chg - (nifty?.chg || 0)) * dir, nfo: (nifty?.fromOpen || 0) * dir,
    r5: daily.r5 * dir, r20: daily.r20 * dir, atrd: (A / price) * 100, dir,
  };
}

export const PRIOR_NAMES = ['move', 'day change', 'gap', 'rel. volume', 'range position', 'range used', 'vs NIFTY', 'NIFTY trend', '5-day', '20-day', 'volatility',
  'move×vol', 'position×vol', 'day×vol', 'rs×vol', 'move×volatility', 'move×NIFTY', 'gap×move', 'side'];
export function priorVector(m) {
  const mv = clip(m.fo, -2, 2), ch = clip(m.chgA, -3, 3), gap = clip(m.gap, -4, 4), rv = logVol(m.rvs), rs = clip(m.rs, -6, 6);
  const nm = clip(m.nfo, -1.5, 1.5), at = clip(m.atrd, 0.8, 5), p = clip(m.pos, 0, 1);
  return [mv, ch, gap, rv, p, clip(m.rng, 0, 3), rs, nm, clip(m.r5, -12, 12), clip(m.r20, -25, 25), at,
    mv * rv, p * rv, ch * rv, rs * rv, mv * at, mv * nm, gap * mv, m.dir * 0.5];
}

export const SIGNAL_NAMES = ['move', 'day change', 'gap', 'rel. volume', 'opening volume', 'range position', 'range used', 'opening range', 'vs NIFTY', 'vs VWAP',
  '5-day', 'volatility', 'stop width', 'rule checks', 'structure', 'time of day', 'ORB', 'order block', 'side'];
export function signalVector(m, { analysis, plan, atr, minute }) {
  const price = analysis.price;
  return [clip(m.fo, -2, 2), clip(m.chgA, -3, 3), clip(m.gap, -4, 4), logVol(m.rvs), logVol(m.rvor), clip(m.pos, 0, 1), clip(m.rng, 0, 3), clip(m.orw, 0, 2),
    clip(m.rs, -6, 6), clip(((price - analysis.vwap) / atr) * m.dir, -1.5, 1.5), clip(m.r5, -12, 12), clip(m.atrd, 0.8, 5),
    clip((Math.abs(plan.entry - plan.stop) / price) * 100, 0, 1.5), ruleChecks(analysis, m),
    analysis.structure === (m.dir > 0 ? 'bull' : 'bear') ? 1 : 0, clip(minute / 375, 0, 1),
    plan.setup.startsWith('ORB') ? 1 : 0, plan.setup.startsWith('OB') ? 1 : 0, m.dir];
}
// Rule agreement without futures OI: history has no intraday OI, so the model must not see it live either.
function ruleChecks(a, m) {
  return [((a.price - a.vwap) * m.dir) > 0, a.structure === (m.dir > 0 ? 'bull' : 'bear'), a.chg * m.dir > 0, a.rvol >= 1.2, Math.abs(a.score) >= 50]
    .filter(Boolean).length / 5;
}
