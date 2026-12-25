// Sector rotation: each NSE sector index measured against NIFTY 50.
//   strength = the index/NIFTY ratio against its own recent average (above 100 = stronger than NIFTY)
//   momentum = whether that strength is rising (above 100) or fading
// index file name -> [label, this app's sectors inside it]
export const ROTATION = {
  'Nifty Auto': ['Auto', ['Auto']], 'Nifty Bank': ['Bank', ['Banks']], 'Nifty Private Bank': ['Private Bank', []], 'Nifty PSU Bank': ['PSU Bank', []],
  'Nifty Financial Services': ['Financial Services', ['Financial Services', 'Banks']], 'Nifty Capital Markets': ['Capital Markets', []], 'Nifty IT': ['IT', ['IT']],
  'Nifty FMCG': ['FMCG', ['FMCG']], 'Nifty Pharma': ['Pharma', ['Healthcare']], 'Nifty Healthcare Index': ['Healthcare', ['Healthcare']], 'Nifty Metal': ['Metal', ['Metals & Mining']],
  'Nifty Realty': ['Realty', ['Realty']], 'Nifty Media': ['Media', []], 'Nifty Energy': ['Energy', ['Oil & Gas', 'Power']], 'Nifty Oil & Gas': ['Oil & Gas', ['Oil & Gas']],
  'Nifty Infrastructure': ['Infrastructure', []], 'Nifty PSE': ['PSE', []], 'Nifty Commodities': ['Commodities', []], 'Nifty India Consumption': ['Consumption', []],
  'Nifty Consumer Durables': ['Consumer Durables', ['Consumer Durables']], 'Nifty Chemicals': ['Chemicals', ['Chemicals']], 'Nifty India Defence': ['Defence', []],
  'Nifty Services Sector': ['Services', []], 'NIFTY Midcap 100': ['Midcap 100', []],
};
const sma = (a, i, n) => { let s = 0; for (let k = i - n + 1; k <= i; k++) s += a[k]; return s / n; };
export const quadrant = (s, m) => (s >= 100 ? (m >= 100 ? 'Leading' : 'Weakening') : m >= 100 ? 'Improving' : 'Lagging');

// close / base: equal-length arrays, oldest first
export function rotate(close, base, { n = 10, m = 5, trail = 6 } = {}) {
  const rs = close.map((c, i) => c / base[i]); if (rs.length < n + m) return null; const ratio = [], out = [];
  for (let i = n - 1; i < rs.length; i++) ratio.push((100 * rs[i]) / sma(rs, i, n));
  for (let i = m - 1; i < ratio.length; i++) out.push([+ratio[i].toFixed(3), +((100 * ratio[i]) / sma(ratio, i, m)).toFixed(3)]);
  const [s, mo] = out.at(-1); return { strength: s, momentum: mo, quadrant: quadrant(s, mo), trail: out.slice(-trail) };
}
// rows: [{ day, name, close }]. every = 'day' | 'week' (last session of each week)
export function rotation(rows, every = 'day') {
  const by = new Map(); for (const r of rows) { const k = r.name.toLowerCase(); if (!by.has(k)) by.set(k, new Map()); by.get(k).set(r.day, r.close); }
  const nifty = by.get('nifty 50'); if (!nifty) return { day: null, rows: [] }; let days = [...nifty.keys()].sort(); const last = days.at(-1);
  if (every === 'week') { const wk = (d) => Math.floor((Date.parse(d) / 86400000 + 3) / 7); days = days.filter((d, i) => i === days.length - 1 || wk(days[i + 1]) !== wk(d)); }
  const out = [];
  for (const [file, [label, sectors]] of Object.entries(ROTATION)) {
    const m = by.get(file.toLowerCase()), use = m && days.filter((d) => m.has(d)); if (!use || use.length < 15 || use.at(-1) !== last) continue;
    const c = use.map((d) => m.get(d)), r = rotate(c, use.map((d) => nifty.get(d))), chg = (k) => (c.length > k ? +((c.at(-1) / c.at(-1 - k) - 1) * 100).toFixed(2) : null); if (r) out.push({ name: label, sectors, ...r, chg1: chg(1), chg5: chg(5) });
  }
  return { day: last, every, rows: out };
}
