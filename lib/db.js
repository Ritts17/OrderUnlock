// SQLite through Node's built-in module: no npm dependency, one file on disk.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

export function openDb(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, 'orderunlock.db'));
  db.exec(`
    PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 3000;
    CREATE TABLE IF NOT EXISTS watchlist (user TEXT, sym TEXT, PRIMARY KEY (user, sym));
    CREATE TABLE IF NOT EXISTS trades (id INTEGER PRIMARY KEY, user TEXT, sym TEXT, side TEXT,
      qty REAL, entry REAL, exit REAL, opened TEXT, closed TEXT, note TEXT);
    CREATE TABLE IF NOT EXISTS radar (day TEXT, sym TEXT, kind TEXT, dir TEXT, first_at INTEGER,
      price REAL, best REAL, PRIMARY KEY (day, sym, kind, dir));
    CREATE TABLE IF NOT EXISTS chain (ts INTEGER, idx TEXT, expiry TEXT, spot REAL, pcr REAL,
      max_pain REAL, support REAL, resistance REAL, PRIMARY KEY (ts, idx));
    CREATE TABLE IF NOT EXISTS delivery (day TEXT, sym TEXT, close REAL, qty REAL, deliv_pct REAL, PRIMARY KEY (day, sym));
    CREATE TABLE IF NOT EXISTS flows (day TEXT, who TEXT, buy REAL, sell REAL, net REAL, PRIMARY KEY (day, who));
    CREATE TABLE IF NOT EXISTS idx (day TEXT, name TEXT, open REAL, high REAL, low REAL, close REAL, chg REAL, PRIMARY KEY (day, name));
    CREATE TABLE IF NOT EXISTS partoi (day TEXT, who TEXT, json TEXT, PRIMARY KEY (day, who));
    CREATE TABLE IF NOT EXISTS bans (day TEXT PRIMARY KEY, json TEXT);
    CREATE TABLE IF NOT EXISTS deals (day TEXT, kind TEXT, sym TEXT, client TEXT, side TEXT, qty REAL, price REAL, PRIMARY KEY (day, kind, sym, client, side, qty, price));
    CREATE TABLE IF NOT EXISTS oisnap (ts INTEGER, idx TEXT, expiry TEXT, spot REAL, pcr REAL, max_pain REAL, call_oi REAL, put_oi REAL, json TEXT, PRIMARY KEY (ts, idx));
    CREATE TABLE IF NOT EXISTS docs (key TEXT PRIMARY KEY, day TEXT, json TEXT);
  `);
  return db;
}
export function transaction(db, fn) {
  db.exec('BEGIN'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
}
