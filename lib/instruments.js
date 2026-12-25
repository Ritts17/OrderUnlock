// Angel One instrument list: tokens for NSE shares, for every listed option, and for stock and index futures.
const MASTER = 'https://margincalculator.angelbroking.com/OpenAPI_File/files/OpenAPIScripMaster.json';
const MON = { JAN: '01', FEB: '02', MAR: '03', APR: '04', MAY: '05', JUN: '06', JUL: '07', AUG: '08', SEP: '09', OCT: '10', NOV: '11', DEC: '12' };
export const expiryIso = (s) => { const m = /^(\d{2})([A-Z]{3})(\d{4})$/.exec(s || ''); return m ? `${m[3]}-${MON[m[2]]}-${m[1]}` : null; };
export function index(list, known) {
  const eq = new Map(), opt = new Map(), fut = new Map();
  for (const x of list) {
    if (x.exch_seg === 'NSE' && x.symbol.endsWith('-EQ')) { const s = x.symbol.slice(0, -3); if (known(s)) eq.set(s, String(x.token)); }
    else if (x.exch_seg === 'NFO' && x.instrumenttype === 'FUTSTK') { const e = expiryIso(x.expiry); if (known(x.name) && e) { if (!fut.has(x.name)) fut.set(x.name, []); fut.get(x.name).push({ e, token: String(x.token), lot: Number(x.lotsize) || 1 }); } }
    else if (x.exch_seg === 'NFO' && (x.instrumenttype === 'OPTSTK' || x.instrumenttype === 'OPTIDX')) {
      const s = x.name; if (x.instrumenttype === 'OPTSTK' ? !known(s) : s !== 'NIFTY' && s !== 'BANKNIFTY') continue; const e = expiryIso(x.expiry); if (!e) continue;
      if (!opt.has(s)) opt.set(s, new Map()); const m = opt.get(s); if (!m.has(e)) m.set(e, new Map()); const k = Number(x.strike) / 100, row = m.get(e).get(k) || { lot: Number(x.lotsize) || 1 };
      row[x.symbol.slice(-2)] = { token: String(x.token), name: x.symbol }; m.get(e).set(k, row);
    }
  }
  for (const l of fut.values()) l.sort((a, b) => a.e.localeCompare(b.e));
  return { eq, opt, fut };
}
// The nearest futures contract that has not expired.
export const nearFuture = (ins, sym, today) => ins?.fut?.get(sym)?.find((x) => x.e >= today) || null;
export async function loadInstruments(known) { const r = await fetch(MASTER, { signal: AbortSignal.timeout(60000) }); if (!r.ok) throw new Error(`instrument list HTTP ${r.status}`); return index(await r.json(), known); }
