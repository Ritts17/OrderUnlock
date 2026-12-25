// Downloads what the option backtest needs into DATA_DIR/ml.   npm run history
//   b5/   5-minute bars since 2024 from Angel One (needs the credentials in .env)
//   opt/  real option prices near the money, per day, from NSE's daily F&O files
// Re-running only adds what is missing.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { AngelSession } from '../lib/angel_auth.js';
import { updateBars, pacer, INDEX_TOKENS, readBars5, barFile } from '../lib/ml/bars.js';
import { loadFoText, slimOptions } from '../lib/nse.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), DATA = process.env.DATA_DIR || path.join(ROOT, 'data'), ML = path.join(DATA, 'ml');
try { for (const l of fs.readFileSync(path.join(ROOT, '.env'), 'utf8').split('\n')) { const m = l.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/); if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, ''); } } catch {}
const syms = JSON.parse(fs.readFileSync(path.join(DATA, 'fno-universe.json'), 'utf8')).universe.map((x) => x.symbol).sort();
const what = process.argv[2] || 'all', since = '2021-06-01', B5 = path.join(ML, 'b5'), OPT = path.join(ML, 'opt');
for (const d of [B5, OPT]) fs.mkdirSync(d, { recursive: true });

// Stocks with the busiest options first (traded premium, sampled over the last year), so a partial download is still useful.
function byLiquidity() {
  const files = fs.readdirSync(OPT).filter((f) => f.endsWith('.gz')).sort().slice(-250), v = new Map(syms.map((x) => [x, 0]));
  for (const f of files.filter((_, i) => i % 12 === 0)) for (const [k, x] of Object.entries(JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(OPT, f)))))) for (const e of Object.values(x.exp)) for (const q of Object.values(e)) v.set(k, v.get(k) + q[3] * q[4] * x.lot + q[9] * q[10] * x.lot);
  const list = [...syms].sort((a, b) => v.get(b) - v.get(a)); fs.writeFileSync(path.join(ML, 'liquid.json'), JSON.stringify(list)); return list;
}
const MOST = 80; // the stocks with the busiest options; beyond these many have spreads too wide to buy sensibly
async function bars() {
  const s = new AngelSession({ apiKey: process.env.ANGEL_API_KEY, clientCode: process.env.ANGEL_CLIENT_CODE, password: process.env.ANGEL_PASSWORD, totpSecret: process.env.ANGEL_TOTP_SECRET, sessionFile: path.join(ROOT, '.angel-session.json') });
  if (!s.configured) return console.log('bars: Angel One is not set up in .env, skipped'); await s.ensure();
  const master = await (await fetch('https://margincalculator.angelbroking.com/OpenAPI_File/files/OpenAPIScripMaster.json')).json();
  const tok = new Map(master.filter((x) => x.exch_seg === 'NSE' && x.symbol.endsWith('-EQ')).map((x) => [x.symbol.slice(0, -3), x.token]));
  const jobs = [['NIFTY', INDEX_TOKENS.NIFTY], ...byLiquidity().filter((x) => tok.has(x)).slice(0, MOST).map((x) => [x, tok.get(x)])], turn = pacer(1950), total = jobs.length; let n = 0; const bad = [];
  for (let j; (j = jobs.shift());) { try { await updateBars(s, turn, B5, j[0], j[1], since); } catch (e) { bad.push(`${j[0]}: ${e.message}`); } if (++n % 10 === 0) console.log(`bars ${n}/${total}`); }
  console.log(`bars done, ${bad.length} failed`, bad.slice(0, 5).join('; '));
}
async function options() {
  let days = [...new Set((readBars5(barFile(B5, 'NIFTY')).filter((k, _, a) => a[0].t * 1000 < Date.parse(since) + 8 * 86400000)).map((k) => new Date((k.t + 19800) * 1000).toISOString().slice(0, 10)))];
  for (let t = Date.parse(days.at(-1) || since) + 86400000; t <= Date.now() + 19800000; t += 86400000) if (![0, 6].includes(new Date(t).getUTCDay())) days.push(new Date(t).toISOString().slice(0, 10)); // sessions newer than the candles on disk
  days = days.filter((d) => d >= since && !fs.existsSync(path.join(OPT, `${d}.json.gz`))).reverse(); const want = new Set(syms), total = days.length; let n = 0, none = 0;
  await Promise.all([1, 2, 3].map(async () => { for (let d; (d = days.shift());) {
    try { const t = await loadFoText(d); if (t) fs.writeFileSync(path.join(OPT, `${d}.json.gz`), zlib.gzipSync(JSON.stringify(slimOptions(t, want)))); else none++; } catch (e) { console.log(`options ${d}: ${e.message}`); await new Promise((r) => setTimeout(r, 3000)); }
    if (++n % 50 === 0) console.log(`options ${n}/${total}`); await new Promise((r) => setTimeout(r, 250));
  } }));
  console.log(`options done, ${none} days without a file`);
}
if (what !== 'bars') await options(); if (what !== 'options') await bars();
