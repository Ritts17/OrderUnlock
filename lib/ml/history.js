// Historical bars from the same Yahoo endpoint the live feed uses, cached on disk.
import fs from 'node:fs';
import path from 'node:path';
import { yahooSymbol } from '../universe.js';

const file = (dir, sym, iv) => path.join(dir, `${sym.replace(/[^A-Z0-9^-]/g, '_')}.${iv}.json`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function readBars(dir, sym, iv) {
  try { return JSON.parse(fs.readFileSync(file(dir, sym, iv), 'utf8')).c; } catch { return null; }
}

export async function fetchBars(sym, interval, range) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooSymbol(sym))}?range=${range}&interval=${interval}`;
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetch(url, { headers: { 'User-Agent': 'OrderUnlock/0.1' }, signal: AbortSignal.timeout(20000) }).catch(() => null);
    if (res && res.status !== 429 && res.status < 500) {
      if (!res.ok) return null;
      const r = (await res.json()).chart?.result?.[0]; if (!r?.timestamp) return null;
      const q = r.indicators.quote[0];
      return r.timestamp.map((t, i) => ({ t, o: q.open[i], h: q.high[i], l: q.low[i], c: q.close[i], v: q.volume[i] || 0 })).filter((k) => k.o != null && k.c != null);
    }
    await sleep(3000 * (attempt + 1));
  }
  return null;
}

// Refreshes files older than maxAgeH hours; keeps the old copy when a download fails.
export async function refresh(dir, jobs, maxAgeH) {
  fs.mkdirSync(dir, { recursive: true });
  const todo = jobs.filter(([s, iv]) => { try { return Date.now() - fs.statSync(file(dir, s, iv)).mtimeMs > maxAgeH * 3.6e6; } catch { return true; } });
  let failed = 0;
  const work = async () => {
    for (let j; (j = todo.shift());) {
      const c = await fetchBars(...j).catch(() => null);
      if (c?.length) fs.writeFileSync(file(dir, j[0], j[1]), JSON.stringify({ c })); else failed++;
      await sleep(120);
    }
  };
  await Promise.all(Array.from({ length: 6 }, work));
  return failed;
}
