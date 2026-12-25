// Momentum Radar: flags unusual moves on CLOSED 5-minute candles, so a flag never disappears later.
import { istDay } from './ml/features.js';
const slot = (t) => Math.floor(((t + 19800) % 86400) / 300);

export function detect(candles, now = Date.now() / 1000) {
  const c = candles.filter((k) => k.t + 300 <= now); if (c.length < 30) return [];
  const last = c.at(-1), today = istDay(last.t), td = c.filter((k) => istDay(k.t) === today);
  if (today !== istDay(now) || td.length < 4) return [];
  const same = c.filter((k) => istDay(k.t) < today && slot(k.t) === slot(last.t)).map((k) => k.v), base = same.reduce((a, b) => a + b, 0) / (same.length || 1); if (!base) return [];
  const ratio = last.v / base, prior = td.slice(0, -1), from = td.at(-4).c, move = (last.c / from - 1) * 100;
  const up = last.c > Math.max(...prior.map((k) => k.h)), down = last.c < Math.min(...prior.map((k) => k.l)), out = [];
  if (Math.abs(move) >= 0.6 && ratio >= 1.2) out.push({ kind: 'EARLY', dir: move > 0 ? 'UP' : 'DOWN' });
  if ((up || down) && ratio >= 2) out.push({ kind: 'BREAKOUT', dir: up ? 'UP' : 'DOWN' });
  if (ratio >= 3) out.push({ kind: 'SURGE', dir: last.c >= last.o ? 'UP' : 'DOWN' });
  return out.map((e) => ({ ...e, at: last.t + 300, price: last.c }));
}
export function record(db, day, sym, events, price) {
  const add = db.prepare('INSERT OR IGNORE INTO radar VALUES (?,?,?,?,?,?,?)');
  for (const e of events) add.run(day, sym, e.kind, e.dir, e.at, e.price, e.price);
  db.prepare("UPDATE radar SET best = CASE dir WHEN 'UP' THEN max(best, ?) ELSE min(best, ?) END WHERE day = ? AND sym = ?").run(price, price, day, sym);
}
