// Files NSE publishes every day: F&O bhavcopy, delivery, ban list, FII/DII, holidays. No login needed.
import zlib from 'node:zlib';

const UA = { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) OrderUnlock', Accept: '*/*' };
const ARCH = 'https://nsearchives.nseindia.com';
async function get(url) {
  const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(30000) });
  if (res.status === 404) return null; // holiday, or not published yet
  if (!res.ok) throw new Error(`NSE HTTP ${res.status}`);
  return res;
}
const num = (v) => { const n = Number(String(v ?? '').replace(/,/g, '')); return Number.isFinite(n) ? n : null; };
const MON = { jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06', jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12' };
export const isoDate = (s) => { const m = String(s).trim().match(/^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/); return m ? `${m[3]}-${MON[m[2].toLowerCase()]}-${m[1].padStart(2, '0')}` : null; };

// First file of a zip archive.
export function unzipFirst(buf) {
  let end = -1; for (let i = buf.length - 22; i >= 0; i--) if (buf.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  if (end < 0) throw new Error('not a zip file');
  const cd = buf.readUInt32LE(end + 16), method = buf.readUInt16LE(cd + 10), size = buf.readUInt32LE(cd + 20), at = buf.readUInt32LE(cd + 42);
  const start = at + 30 + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28), data = buf.subarray(start, start + size);
  return method === 0 ? data : zlib.inflateRawSync(data, { maxOutputLength: 200e6 });
}
function* csv(text) {
  const lines = text.split(/\r?\n/), cols = lines[0].split(',').map((s) => s.trim());
  for (let i = 1; i < lines.length; i++) { if (!lines[i]) continue; const v = lines[i].split(','), o = {}; for (let j = 0; j < cols.length; j++) o[cols[j]] = v[j]?.trim(); yield o; }
}

// -> { day, futures: { SYM: [{ expiry, close, prev, oi, dOI, lot }] }, chains: { SYM: { spot, lot, expiries: { date: [row] } } } }
export function parseFo(text) {
  const futures = {}, raw = {}; let day = null;
  for (const r of csv(text)) {
    day ??= r.TradDt; const sym = r.TckrSymb, lot = num(r.NewBrdLotQty);
    if (r.FinInstrmTp === 'STF' || r.FinInstrmTp === 'IDF') (futures[sym] ??= []).push({ expiry: r.XpryDt, close: num(r.ClsPric), prev: num(r.PrvsClsgPric), oi: num(r.OpnIntrst), dOI: num(r.ChngInOpnIntrst), lot });
    else if (r.OptnTp === 'CE' || r.OptnTp === 'PE') {
      const c = (raw[sym] ??= { spot: num(r.UndrlygPric), lot, expiries: {} }), e = (c.expiries[r.XpryDt] ??= {}), k = num(r.StrkPric);
      const row = (e[k] ??= { strike: k, ceOi: 0, ceChg: 0, ceLtp: 0, ceVol: 0, peOi: 0, peChg: 0, peLtp: 0, peVol: 0 }), p = r.OptnTp === 'CE' ? 'ce' : 'pe';
      row[`${p}Oi`] = num(r.OpnIntrst); row[`${p}Chg`] = num(r.ChngInOpnIntrst); row[`${p}Ltp`] = num(r.ClsPric); row[`${p}Vol`] = num(r.TtlTradgVol);
    }
  }
  for (const f of Object.values(futures)) f.sort((a, b) => a.expiry.localeCompare(b.expiry));
  const chains = {};
  for (const [s, c] of Object.entries(raw)) { // keep the three nearest expiries
    const ex = Object.keys(c.expiries).sort().slice(0, 3);
    chains[s] = { spot: c.spot, lot: c.lot, expiries: Object.fromEntries(ex.map((e) => [e, Object.values(c.expiries[e]).filter((r) => r.ceOi || r.peOi).sort((a, b) => a.strike - b.strike)])) };
  }
  return { day, futures, chains };
}
const OLD_NAMES = { ZOMATO: 'ETERNAL', TATAMOTORS: 'TMPV', LTIM: 'LTM', 'MCDOWELL-N': 'UNITDSPR', MOTHERSUMI: 'MOTHERSON', CADILAHC: 'ZYDUSLIFE', 'L&TFH': 'LTF', GMRINFRA: 'GMRAIRPORT', SRTRANSFIN: 'SHRIRAMFIN' }; // renamed companies
export async function loadFoText(iso) {
  if (iso < '2024-07-08') { // NSE's older file layout
    const [y, m, d] = iso.split('-'), mon = Object.keys(MON).find((k) => MON[k] === m).toUpperCase(), r = await get(`${ARCH}/content/historical/DERIVATIVES/${y}/${mon}/fo${d}${mon}${y}bhav.csv.zip`); return r && unzipFirst(Buffer.from(await r.arrayBuffer())).toString('utf8');
  }
  const res = await get(`${ARCH}/content/fo/BhavCopy_NSE_FO_0_0_0_${iso.replaceAll('-', '')}_F_0000.csv.zip`);
  return res && unzipFirst(Buffer.from(await res.arrayBuffer())).toString('utf8');
}
export async function loadFo(iso) { const t = await loadFoText(iso); return t && parseFo(t); }

// Only what the option backtest needs: the two nearest expiries, 8 strikes either side of the price.
// -> { SYM: { spot, lot, fut, oi, dOI, exp: { date: { strike: [ceO, ceH, ceL, ceC, ceVol, ceOI, peO, peH, peL, peC, peVol, peOI] } } } }
// The older layout has no share price or lot size: the price comes from the near future (less carry), the lot from traded value.
function modern(r) {
  const type = r.INSTRUMENT, e = isoDate(r.EXPIRY_DT), k = num(r.STRIKE_PR), n = num(r.CONTRACTS), fut = type === 'FUTSTK', avg = (num(r.HIGH) + num(r.LOW)) / 2;
  return { TckrSymb: r.SYMBOL, FinInstrmTp: fut ? 'STF' : type === 'OPTSTK' ? 'STO' : 'X', XpryDt: e, StrkPric: k, OptnTp: r.OPTION_TYP, OpnPric: r.OPEN, HghPric: r.HIGH, LwPric: r.LOW, ClsPric: r.CLOSE, TtlTradgVol: n, OpnIntrst: r.OPEN_INT, ChngInOpnIntrst: r.CHG_IN_OI, UndrlygPric: 0, NewBrdLotQty: fut && n >= 20 ? Math.round((num(r.VAL_INLAKH) * 1e5) / n / avg) : 0, day: isoDate(r.TIMESTAMP) };
}
export function slimOptions(text, want) {
  const out = {}, old = text.startsWith('INSTRUMENT');
  for (const row0 of csv(text)) {
    const r = old ? modern(row0) : row0, sym = OLD_NAMES[r.TckrSymb] || r.TckrSymb; if (!want.has(sym) || r.FinInstrmTp === 'X') continue;
    const x = (out[sym] ??= { spot: num(r.UndrlygPric), lot: num(r.NewBrdLotQty), fut: null, oi: 0, dOI: 0, exp: {} });
    if (r.FinInstrmTp === 'STF') { x.oi += num(r.OpnIntrst); x.dOI += num(r.ChngInOpnIntrst); if (!x.fut || r.XpryDt < x.futExp) { x.fut = num(r.ClsPric); x.futExp = r.XpryDt; if (old) { x.spot = Math.round((x.fut / (1 + (0.065 * Math.max(0, Date.parse(r.XpryDt) - Date.parse(r.day))) / 3.1536e10)) * 100) / 100; x.lot = num(r.NewBrdLotQty) || x.lot; } } continue; }
    if (r.OptnTp !== 'CE' && r.OptnTp !== 'PE') continue;
    const row = ((x.exp[r.XpryDt] ??= {})[num(r.StrkPric)] ??= new Array(12).fill(0)), at = r.OptnTp === 'CE' ? 0 : 6;
    [r.OpnPric, r.HghPric, r.LwPric, r.ClsPric, r.TtlTradgVol, r.OpnIntrst].forEach((v, i) => { row[at + i] = num(v) || 0; });
  }
  for (const [k, x] of Object.entries(out)) if (!x.spot || !x.lot) delete out[k];
  for (const x of Object.values(out)) x.exp = Object.fromEntries(Object.keys(x.exp).sort().slice(0, 2).map((e) => {
    const ks = Object.keys(x.exp[e]).map(Number).sort((a, b) => a - b), i = ks.findIndex((k) => k >= x.spot), at = i < 0 ? ks.length : i;
    return [e, Object.fromEntries(ks.slice(Math.max(0, at - 8), at + 8).map((k) => [k, x.exp[e][k]]))];
  }));
  return out;
}

export function parseDelivery(text) {
  return [...csv(text)].filter((r) => r.SERIES === 'EQ').map((r) => ({ sym: r.SYMBOL, close: num(r.CLOSE_PRICE), qty: num(r.TTL_TRD_QNTY), pct: num(r.DELIV_PER) })).filter((r) => r.pct != null);
}
export async function loadDelivery(iso) {
  const [y, m, d] = iso.split('-'), res = await get(`${ARCH}/products/content/sec_bhavdata_full_${d}${m}${y}.csv`);
  return res && parseDelivery(await res.text());
}

export function parseBan(text) {
  const lines = text.trim().split(/\r?\n/);
  return { date: isoDate(lines[0].match(/\d{1,2}-[A-Za-z]{3}-\d{4}/)?.[0]), list: lines.slice(1).map((l) => l.split(',')[1]?.trim()).filter(Boolean) };
}
export const loadBan = async () => { const r = await get(`${ARCH}/content/fo/fo_secban.csv`); return r && parseBan(await r.text()); };

export async function loadFlows() {
  const r = await get('https://www.nseindia.com/api/fiidiiTradeReact');
  return (await r.json()).map((x) => ({ day: isoDate(x.date), who: x.category.startsWith('FII') ? 'FII' : 'DII', buy: num(x.buyValue), sell: num(x.sellValue), net: num(x.netValue) })).filter((x) => x.day);
}
export async function loadHolidays() {
  const r = await get('https://www.nseindia.com/api/holiday-master?type=trading'), j = await r.json();
  return (j.CM || []).map((x) => ({ date: isoDate(x.tradingDate), day: x.weekDay, name: x.description })).filter((x) => x.date);
}

// ---- more daily files
const dmy = (iso) => { const [y, m, d] = iso.split('-'); return `${d}${m}${y}`; };
export function parseIndices(text) {
  return [...csv(text)].map((r) => ({ name: r['Index Name'], open: num(r['Open Index Value']), high: num(r['High Index Value']), low: num(r['Low Index Value']), close: num(r['Closing Index Value']), chg: num(r['Change(%)']) })).filter((r) => r.name && r.close);
}
export const loadIndices = async (iso) => { const r = await get(`${ARCH}/content/indices/ind_close_all_${dmy(iso)}.csv`); return r && parseIndices(await r.text()); };

// Open contracts by type of participant: the only official view of how FIIs are positioned in F&O.
export function parseParticipants(text) {
  const lines = text.split(/\r?\n/).filter(Boolean).slice(2).map((l) => l.split(',').map((x) => x.trim()));
  return lines.filter((v) => ['Client', 'DII', 'FII', 'Pro'].includes(v[0])).map((v) => ({ who: v[0], v: v.slice(1, 13).map(num) })); // index fut L/S, stock fut L/S, index CE L, PE L, CE S, PE S, stock CE L, PE L, CE S, PE S
}
export const loadParticipants = async (iso) => { const r = await get(`${ARCH}/content/nsccl/fao_participant_oi_${dmy(iso)}.csv`); return r && parseParticipants(await r.text()); };
export const loadBanFor = async (iso) => { const r = await get(`${ARCH}/archives/fo/sec_ban/fo_secban_${dmy(iso)}.csv`); return r && parseBan(await r.text()); };

// Bulk and block deals: large trades with the client's name, published after the close.
export function parseDeals(text, kind) {
  const split = (l) => { const o = []; let c = '', q = false; for (const ch of l) { if (ch === '"') q = !q; else if (ch === ',' && !q) { o.push(c.trim()); c = ''; } else c += ch; } o.push(c.trim()); return o; };
  return text.split(/\r?\n/).slice(1).filter(Boolean).map(split).filter((v) => /^\d/.test(v[0]) && v.length >= 7).map((v) => ({ kind, day: isoDate(v[0].replace(/-([A-Z]{3})-/, (_, m) => `-${m[0]}${m.slice(1).toLowerCase()}-`)), sym: v[1], client: v[3], side: v[4], qty: num(v[5]), price: num(v[6]) })).filter((d) => d.day && d.qty);
}
export async function loadDeals() { const [a, b] = await Promise.all(['bulk', 'block'].map(async (k) => { const r = await get(`${ARCH}/content/equities/${k}.csv`); return r ? parseDeals(await r.text(), k) : []; })); return [...b, ...a]; }

// Any one file of a zip archive, by name.
export function unzipNamed(buf, re) {
  let end = -1; for (let i = buf.length - 22; i >= 0; i--) if (buf.readUInt32LE(i) === 0x06054b50) { end = i; break; } if (end < 0) throw new Error('not a zip file');
  let p = buf.readUInt32LE(end + 16);
  for (let n = buf.readUInt16LE(end + 10); n > 0; n--) {
    const method = buf.readUInt16LE(p + 10), size = buf.readUInt32LE(p + 20), nl = buf.readUInt16LE(p + 28), name = buf.toString('latin1', p + 46, p + 46 + nl), at = buf.readUInt32LE(p + 42);
    if (re.test(name)) { const s = at + 30 + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28), d = buf.subarray(s, s + size); return method === 0 ? d : zlib.inflateRawSync(d, { maxOutputLength: 200e6 }); }
    p += 46 + nl + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
  return null;
}
export async function loadMcap(iso) {
  const [y, m, d] = iso.split('-'), r = await get(`${ARCH}/archives/equities/bhavcopy/pr/PR${d}${m}${y.slice(2)}.zip`), f = r && unzipNamed(Buffer.from(await r.arrayBuffer()), /^mcap/i); if (!f) return null;
  const out = {}; for (const l of f.toString('utf8').split(/\r?\n/).slice(1)) { const v = l.split(',').map((x) => x.trim()); if (v[2] === 'EQ') out[v[1]] = Math.round(num(v.at(-1)) / 1e7); } return out; // ₹ crore
}
// 09:00-09:08 auction. Outside that window NSE returns the last session's auction, with its date.
export async function loadPreopen() {
  const j = await (await get('https://www.nseindia.com/api/market-data-pre-open?key=FO')).json();
  return { at: j.timestamp, advances: j.advances, declines: j.declines, rows: (j.data || []).map(({ metadata: m }) => ({ sym: m.symbol, iep: num(m.iep ?? m.lastPrice), prev: num(m.previousClose), chg: num(m.pChange), value: num(m.totalTurnover) })).filter((x) => x.iep) };
}
