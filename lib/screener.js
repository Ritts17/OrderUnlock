// F&O screens over live rows. x = per-stock daily context { open, high52, low52, deliv, delivAvg, buildup, dOIpct }.
// Live futures OI (Angel One) is used when connected, otherwise the last NSE end-of-day figures.
const near = (a, b, pct) => b > 0 && (Math.abs(a - b) / b) * 100 <= pct;
const build = (kind, sort) => ({ test: (r, x) => (r.buildup || x.buildup) === kind, sort });
const oiMove = (r, x) => Math.abs(r.dOIpct ?? x.dOIpct ?? 0);

export const SCREENS = {
  'long-build-up': { label: 'Long build-up', note: 'Price up and open interest up: new longs.', ...build('LONG BUILD-UP', oiMove) },
  'short-build-up': { label: 'Short build-up', note: 'Price down and open interest up: new shorts.', ...build('SHORT BUILD-UP', oiMove) },
  'short-covering': { label: 'Short covering', note: 'Price up and open interest down: shorts closing.', ...build('SHORT COVERING', oiMove) },
  'long-unwinding': { label: 'Long unwinding', note: 'Price down and open interest down: longs closing.', ...build('LONG UNWINDING', oiMove) },
  'top-gainers': { label: 'Top gainers', note: 'Biggest rise from the previous close.', test: (r) => r.chg > 0, sort: (r) => r.chg },
  'top-losers': { label: 'Top losers', note: 'Biggest fall from the previous close.', test: (r) => r.chg < 0, sort: (r) => -r.chg },
  'near-52-week-high': { label: 'Near 52-week high', note: 'Within 3% of the 52-week high, or above it.', test: (r, x) => near(r.price, x.high52, 3) || r.price > x.high52, sort: (r, x) => r.price / x.high52 },
  'near-52-week-low': { label: 'Near 52-week low', note: 'Within 3% of the 52-week low, or below it.', test: (r, x) => near(r.price, x.low52, 3) || r.price < x.low52, sort: (r, x) => -r.price / x.low52 },
  'high-delivery': { label: 'High delivery', note: 'At least 60% of the last session’s volume was taken as delivery.', test: (r, x) => x.deliv >= 60, sort: (r, x) => x.deliv },
  'delivery-spikes': { label: 'Delivery spikes', note: 'Delivery % at least 1.3 times the stock’s own 20-session average.', test: (r, x) => x.delivAvg > 0 && x.deliv >= x.delivAvg * 1.3, sort: (r, x) => x.deliv / x.delivAvg },
  'volume-shockers': { label: 'Volume shockers', note: 'Trading at 1.8 times its usual pace or more.', test: (r) => r.rvol >= 1.8, sort: (r) => r.rvol },
  'gap-up': { label: 'Gap up', note: 'Opened at least 1% above the previous close.', test: (r, x) => x.open && x.open / r.prev - 1 >= 0.01, sort: (r, x) => x.open / r.prev },
  'gap-down': { label: 'Gap down', note: 'Opened at least 1% below the previous close.', test: (r, x) => x.open && x.open / r.prev - 1 <= -0.01, sort: (r, x) => -x.open / r.prev },
};
export function screen(name, rows, ctx = new Map()) {
  const s = Object.hasOwn(SCREENS, name) ? SCREENS[name] : null; if (!s) return null;
  return rows.map((r) => [r, ctx.get(r.sym) || {}]).filter(([r, x]) => s.test(r, x)).sort(([a, x], [b, y]) => s.sort(b, y) - s.sort(a, x))
    .map(([r, x]) => ({ sym: r.sym, name: r.name, sector: r.sector, price: r.price, chg: r.chg, rvol: r.rvol, buildup: r.buildup || x.buildup || null, dOIpct: r.dOIpct ?? x.dOIpct ?? null,
      deliv: x.deliv ?? null, delivAvg: x.delivAvg ?? null, high52: x.high52 ?? null, low52: x.low52 ?? null, gap: x.open ? (x.open / r.prev - 1) * 100 : null, ban: !!x.ban }));
}
