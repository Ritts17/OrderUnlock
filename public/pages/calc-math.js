// Calculator formulas. Pure functions, tested in test/.
// Statutory rates in % of value, NSE, checked Dec 2026 (STT: NSE circular FATAX73524, in force from 1 Apr 2026).
// Exchange fees and brokerage plans change; brokerage is editable in the form.
export const RATES = {
  delivery: { label: 'Equity delivery', sttBuy: 0.1, sttSell: 0.1, exch: 0.00307, stamp: 0.015, brokPct: 0, brokCap: 0 },
  intraday: { label: 'Equity intraday', sttBuy: 0, sttSell: 0.025, exch: 0.00307, stamp: 0.003, brokPct: 0.03, brokCap: 20 },
  futures: { label: 'Futures', sttBuy: 0, sttSell: 0.05, exch: 0.00183, stamp: 0.002, brokPct: 0.03, brokCap: 20 },
  options: { label: 'Options (on premium)', sttBuy: 0, sttSell: 0.15, exch: 0.03553, stamp: 0.003, brokPct: 0, brokCap: 20, flat: true },
};
// BSE charges differ only in the exchange fee (options on Sensex/Bankex contracts; futures carry none).
// BSE cut the cash fee and raised the options fee from 1 January 2027.
export const bseFees = (day) => (day >= '2027-01-01' ? { delivery: 0.003, intraday: 0.003, futures: 0, options: 0.0355 } : { delivery: 0.00375, intraday: 0.00375, futures: 0, options: 0.0325 });
const SEBI = 0.0001, GST = 18;
export function charges(seg, { buy, sell, qty, brokPct, brokCap, plan = 'usual', exchangeName = 'NSE', day = new Date(Date.now() + 19800000).toISOString().slice(0, 10) }) {
  const r = exchangeName === 'BSE' ? { ...RATES[seg], exch: bseFees(day)[seg] } : RATES[seg], b = buy * qty, s = sell * qty, turn = b + s, pc = brokPct ?? r.brokPct, cap = brokCap ?? r.brokCap;
  const order = (v) => (v <= 0 ? 0 : plan === 'flat' ? cap : plan === 'percent' ? (v * pc) / 100 : r.flat ? cap : pc <= 0 ? 0 : Math.min((v * pc) / 100, cap > 0 ? cap : Infinity));
  const brokerage = order(b) + order(s), stt = (b * r.sttBuy + s * r.sttSell) / 100, exchange = (turn * r.exch) / 100, sebi = (turn * SEBI) / 100, stamp = (b * r.stamp) / 100;
  const gst = ((brokerage + exchange + sebi) * GST) / 100, total = brokerage + stt + exchange + sebi + stamp + gst, gross = s - b;
  return { turnover: turn, brokerage, stt, exchange, sebi, stamp, gst, total, gross, net: gross - total, breakeven: qty ? total / qty : 0 };
}
export const cagr = (from, to, years) => ((to / from) ** (1 / years) - 1) * 100;
export function average(lots) { const q = lots.reduce((t, l) => t + l.qty, 0), cost = lots.reduce((t, l) => t + l.qty * l.price, 0); return { qty: q, cost, avg: q ? cost / q : 0 }; }
// Shares to buy at `price` so that the average becomes `target`. Null when no quantity can do it.
export function sharesForTarget({ qty, avg, price, target }) { const n = (qty * (avg - target)) / (target - price); return Number.isFinite(n) && n > 0 ? n : null; }
export const futureValue = (from, rate, years) => from * (1 + rate / 100) ** years;
export const yearsToReach = (from, to, rate) => Math.log(to / from) / Math.log(1 + rate / 100);
// Withdrawal at the end of each month, after that month's growth. `stepUp` raises the withdrawal once a year.
export function swp(corpus, monthly, annualPct, years, stepUp = 0) {
  const r = (1 + annualPct / 100) ** (1 / 12) - 1, path = [corpus]; let bal = corpus, paid = 0, lasted = years * 12;
  for (let m = 1; m <= years * 12; m++) { bal *= 1 + r; const w = Math.min(bal, monthly * (1 + stepUp / 100) ** Math.floor((m - 1) / 12)); bal -= w; paid += w; path.push(bal); if (bal <= 1e-6) { lasted = m; break; } }
  return { balance: bal, withdrawn: paid, months: lasted, exhausted: bal <= 1e-6, path };
}
export const turnover = (pnls) => ({ turnover: pnls.reduce((t, p) => t + Math.abs(p), 0), net: pnls.reduce((t, p) => t + p, 0), profits: pnls.filter((p) => p > 0).reduce((t, p) => t + p, 0), losses: pnls.filter((p) => p < 0).reduce((t, p) => t + p, 0) });

// legs: [{ type: 'CE'|'PE'|'FUT', side: 1|-1, strike, premium, qty }]
export const payoff = (legs, spot) => legs.reduce((t, l) => t + l.side * l.qty * (l.type === 'FUT' ? spot - l.strike : Math.max(0, l.type === 'CE' ? spot - l.strike : l.strike - spot) - l.premium), 0);
// Exact, because the payoff is straight between strikes.
export function payoffStats(legs) {
  const k = [...new Set([0, ...legs.map((l) => l.strike)])].sort((a, b) => a - b), top = k.at(-1), slope = legs.reduce((t, l) => t + (l.type === 'PE' ? 0 : l.side * l.qty), 0);
  const v = k.map((s) => payoff(legs, s)), be = [];
  for (let i = 1; i < k.length; i++) { if (v[i - 1] === 0 && k[i - 1] > 0) be.push(k[i - 1]); if (v[i - 1] * v[i] < 0) be.push(k[i - 1] + ((k[i] - k[i - 1]) * -v[i - 1]) / (v[i] - v[i - 1])); }
  if (v.at(-1) === 0 && top > 0) be.push(top); else if (slope && -v.at(-1) / slope > 0) be.push(top - v.at(-1) / slope);
  return { maxProfit: slope > 0 ? Infinity : Math.max(...v), maxLoss: slope < 0 ? -Infinity : Math.min(...v), breakevens: be };
}
