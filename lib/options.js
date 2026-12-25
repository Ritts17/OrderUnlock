// Option-chain analytics. Pure functions over [{ strike, ceOi, ceChg, ceLtp, peOi, peChg, peLtp }].
import { impliedVol } from './ml/bs.js';
// Strike at which option holders, taken together, would be paid the least at expiry.
export function maxPain(chain) {
  let best = null, low = Infinity;
  for (const { strike: s } of chain) {
    const pay = chain.reduce((t, r) => t + r.ceOi * Math.max(0, s - r.strike) + r.peOi * Math.max(0, r.strike - s), 0);
    if (pay < low) { low = pay; best = s; }
  }
  return best;
}
// Implied volatility of every strike (out-of-the-money side, which trades more), the expected move and the skew.
export function smile(chain, spot, expiry, now = Date.now()) {
  const t = (Date.parse(`${expiry}T15:30:00+05:30`) - now) / (365 * 86400000); if (!(t > 0) || !chain?.length) return null;
  const pts = chain.map((r) => { const type = r.strike >= spot ? 'CE' : 'PE', iv = impliedVol(type, r[type === 'CE' ? 'ceLtp' : 'peLtp'], spot, r.strike, t); return { strike: r.strike, iv: iv && +(iv * 100).toFixed(2) }; });
  const atm = chain.reduce((a, r) => (Math.abs(r.strike - spot) < Math.abs(a.strike - spot) ? r : a)), c = impliedVol('CE', atm.ceLtp, spot, atm.strike, t), p = impliedVol('PE', atm.peLtp, spot, atm.strike, t), iv = c && p ? (c + p) / 2 : c || p;
  return { points: pts, atmIv: iv && +(iv * 100).toFixed(2), days: +(t * 365).toFixed(1), move: iv ? +(spot * iv * Math.sqrt(t)).toFixed(2) : null };
}
export function summarise(chain, spot) {
  if (!chain?.length || !spot) return null;
  const sum = (k) => chain.reduce((t, r) => t + (r[k] || 0), 0), top = (rows, k) => (rows.length ? rows.reduce((a, r) => (r[k] > a[k] ? r : a)).strike : null);
  const atm = chain.reduce((a, r) => (Math.abs(r.strike - spot) < Math.abs(a.strike - spot) ? r : a)), ce = sum('ceOi'), pe = sum('peOi');
  return {
    spot, atm: atm.strike, maxPain: maxPain(chain), pcr: ce ? +(pe / ce).toFixed(2) : null,
    resistance: top(chain.filter((r) => r.strike >= spot), 'ceOi'), support: top(chain.filter((r) => r.strike <= spot), 'peOi'),
    straddle: +(atm.ceLtp + atm.peLtp).toFixed(2), callOi: ce, putOi: pe, callsAdded: sum('ceChg'), putsAdded: sum('peChg'),
  };
}
