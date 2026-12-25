// Ridge regression from sufficient statistics. Days can be added one at a time and refits are
// instant, which makes honest walk-forward testing (train on the past only) cheap.
export class Moments {
  constructor(p) { this.p = p; this.n = 0; this.sy = 0; this.sx = new Float64Array(p); this.xy = new Float64Array(p); this.xx = new Float64Array(p * p); }
  add(x, y) {
    const { p, sx, xy, xx } = this;
    this.n++; this.sy += y;
    for (let i = 0; i < p; i++) { sx[i] += x[i]; xy[i] += x[i] * y; for (let j = 0; j <= i; j++) xx[i * p + j] += x[i] * x[j]; }
  }
  merge(o) {
    this.n += o.n; this.sy += o.sy;
    for (const k of ['sx', 'xy', 'xx']) for (let i = 0; i < this[k].length; i++) this[k][i] += o[k][i];
    return this;
  }
  toJSON() { const r = (a) => Array.from(a, (v) => +v.toPrecision(9)); return { p: this.p, n: this.n, sy: this.sy, sx: r(this.sx), xy: r(this.xy), xx: r(this.xx) }; }
  static from(j) { const m = new Moments(j.p); m.n = j.n; m.sy = j.sy; m.sx.set(j.sx); m.xy.set(j.xy); m.xx.set(j.xx); return m; }

  cov(i, j) { const [a, b] = i >= j ? [i, j] : [j, i]; return this.xx[a * this.p + b] / this.n - (this.sx[i] / this.n) * (this.sx[j] / this.n); }

  // Weights apply to raw features: prediction = b + Σ w·x
  fit(l2) {
    const { p, n } = this, my = this.sy / n;
    const sd = Array.from({ length: p }, (_, i) => Math.sqrt(Math.max(this.cov(i, i), 0)) || 1);
    const A = Array.from({ length: p }, (_, i) => {
      const row = Array.from({ length: p }, (_, j) => this.cov(i, j) / (sd[i] * sd[j]) + (i === j ? l2 / n : 0));
      row.push((this.xy[i] / n - (this.sx[i] / n) * my) / sd[i]); return row;
    });
    for (let c = 0; c < p; c++) {
      let piv = c; for (let r = c + 1; r < p; r++) if (Math.abs(A[r][c]) > Math.abs(A[piv][c])) piv = r;
      [A[c], A[piv]] = [A[piv], A[c]];
      const d = A[c][c] || 1e-12;
      for (let k = c; k <= p; k++) A[c][k] /= d;
      for (let r = 0; r < p; r++) if (r !== c && A[r][c]) { const f = A[r][c]; for (let k = c; k <= p; k++) A[r][k] -= f * A[c][k]; }
    }
    const w = A.map((r, i) => r[p] / sd[i]);
    return { w, b: my - w.reduce((s, v, i) => s + (v * this.sx[i]) / n, 0) };
  }
  // Mean and spread of a linear model's predictions over these rows, used to put models on one scale.
  spread({ w, b }) {
    let mean = b, v = 0;
    for (let i = 0; i < this.p; i++) { mean += (w[i] * this.sx[i]) / this.n; for (let j = 0; j < this.p; j++) v += w[i] * w[j] * this.cov(i, j); }
    return { mean, sd: Math.sqrt(Math.max(v, 1e-12)) };
  }
}
export const linear = ({ w, b }, x) => { let s = b; for (let i = 0; i < w.length; i++) s += w[i] * x[i]; return s; };
