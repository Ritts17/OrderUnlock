// Black-Scholes for stock options, used to price an option between NSE's daily closing prices.
const cdf = (x) => { const t = 1 / (1 + 0.2316419 * Math.abs(x)), d = 0.3989423 * Math.exp((-x * x) / 2), p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274)))); return x > 0 ? 1 - p : p; };
export const RATE = 0.065;
const parts = (s, k, t, v) => { const q = v * Math.sqrt(t), d1 = (Math.log(s / k) + (RATE + (v * v) / 2) * t) / q; return [d1, d1 - q]; };
// t in years, v = yearly volatility (0.25 = 25%), type 'CE' or 'PE'
export function price(type, s, k, t, v) {
  const intrinsic = Math.max(0, type === 'CE' ? s - k : k - s); if (!(t > 0) || !(v > 0)) return intrinsic;
  const [d1, d2] = parts(s, k, t, v), dk = k * Math.exp(-RATE * t);
  return Math.max(intrinsic * 0.98, type === 'CE' ? s * cdf(d1) - dk * cdf(d2) : dk * cdf(-d2) - s * cdf(-d1));
}
export function delta(type, s, k, t, v) { if (!(t > 0) || !(v > 0)) return type === 'CE' ? +(s > k) : -(s < k); const d = cdf(parts(s, k, t, v)[0]); return type === 'CE' ? d : d - 1; }
export function greeks(type, s, k, t, v) {
  const [d1, d2] = parts(s, k, t, v), n = 0.3989423 * Math.exp((-d1 * d1) / 2), dk = k * Math.exp(-RATE * t);
  return { delta: delta(type, s, k, t, v), gamma: n / (s * v * Math.sqrt(t)), vega: (s * n * Math.sqrt(t)) / 100, theta: (-(s * n * v) / (2 * Math.sqrt(t)) - (type === 'CE' ? 1 : -1) * RATE * dk * cdf(type === 'CE' ? d2 : -d2)) / 365 };
}
// Volatility that reproduces a market price; null when the price holds no time value.
export function impliedVol(type, px, s, k, t) {
  if (!(px > 0) || !(t > 0) || !(s > 0)) return null; let lo = 0.03, hi = 3;
  if (px <= price(type, s, k, t, lo) || px >= price(type, s, k, t, hi)) return null;
  for (let i = 0; i < 40; i++) { const m = (lo + hi) / 2; if (price(type, s, k, t, m) > px) hi = m; else lo = m; }
  return (lo + hi) / 2;
}
