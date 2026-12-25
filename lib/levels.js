// Pivot levels for the next session from one finished day { h, l, c }.
export function pivots({ h, l, c }) {
  const p = (h + l + c) / 3, r = h - l, bc = (h + l) / 2, tc = 2 * p - bc;
  return {
    classic: { p, r1: 2 * p - l, r2: p + r, r3: h + 2 * (p - l), s1: 2 * p - h, s2: p - r, s3: l - 2 * (h - p) },
    fibonacci: { p, r1: p + 0.382 * r, r2: p + 0.618 * r, r3: p + r, s1: p - 0.382 * r, s2: p - 0.618 * r, s3: p - r },
    camarilla: { p, r4: c + (r * 1.1) / 2, s4: c - (r * 1.1) / 2, r1: c + (r * 1.1) / 12, r2: c + (r * 1.1) / 6, r3: c + (r * 1.1) / 4, s1: c - (r * 1.1) / 12, s2: c - (r * 1.1) / 6, s3: c - (r * 1.1) / 4 },
    cpr: { top: Math.max(tc, bc), pivot: p, bottom: Math.min(tc, bc), widthPct: (Math.abs(tc - bc) / p) * 100 },
  };
}
