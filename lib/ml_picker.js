// AI Smart Picks. A trained model (lib/ml) scores every live plan and keeps the strongest ones.
// It retrains itself after each session with scripts/train-model.js, in a separate process so the
// live feed never stalls. Scanner, plans and journal work exactly the same without it.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { measure, priorVector, signalVector, istDay, istMinute, PRIOR_NAMES, SIGNAL_NAMES } from './ml/features.js';
import { scoreZ, explain } from './ml/model.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const r2 = (n) => Math.round(n * 100) / 100;
// Normal CDF: turns z into "better than X% of signals".
const percentile = (z) => { const t = 1 / (1 + 0.2316419 * Math.abs(z)), d = 0.3989423 * Math.exp((-z * z) / 2); const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274)))); return Math.max(1, Math.min(99, Math.round(100 * (z > 0 ? 1 - p : p)))); };

export class SelfLearningModel {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.file = path.join(dataDir, 'ml_model.json');
    this.training = false; this.lastError = null; this.lastAttempt = 0;
    this.load();
  }

  load() {
    for (const f of [this.file, path.join(HERE, 'ml', 'model-default.json')]) {
      try {
        const m = JSON.parse(fs.readFileSync(f, 'utf8'));
        const fits = m.version === 2 && m.model.prior.w.length === PRIOR_NAMES.length && m.model.signal.w.length === SIGNAL_NAMES.length;
        if (fits) { this.m = m; return; }
      } catch {}
    }
    this.m = null;
  }

  // Scores one plan. Returns null when the inputs are not ready (no daily bars, stale candles, …).
  scoreTrade({ analysis, plan, candles, quote, daily, nifty, now = Date.now() / 1000 }) {
    if (!this.m || !analysis || !plan || !candles?.length || !daily) return null;
    const dir = plan.side === 'BUY' ? 1 : -1;
    const m = measure({ candles, prevClose: quote.prevClose, price: quote.price, daily, nifty, dir }); if (!m) return null;
    const px = priorVector(m), sx = signalVector(m, { analysis, plan, atr: daily.atr, minute: istMinute(now) - 555 });
    const z = scoreZ(this.m.model, px, sx), risk = daily.atr * this.m.stopAtr, e = quote.price;
    return {
      z: r2(z), score: percentile(z), pick: z >= this.m.pickZ && plan.state === 'TRIGGERED', rvs: r2(m.rvs),
      // Smart Picks use a wider, volatility-based stop: the plan's 5-minute stop is so tight that costs eat the edge.
      levels: { entry: r2(e), stop: r2(e - dir * risk), t1: r2(e + dir * risk * 1.5), t2: r2(e + dir * risk * 3), risk: r2(risk), rr: 1.5 },
      why: explain(this.m.model, { prior: PRIOR_NAMES, signal: SIGNAL_NAMES }, px, sx, this.m.means).slice(0, 5).map(([name, v]) => ({ name, v: r2(v) })),
    };
  }

  getSmartPicks(stocks) {
    return stocks.filter((s) => s.ml?.pick).sort((a, b) => b.ml.z - a.ml.z);
  }

  // How trades with a similar score did when the model had not seen them.
  similar(z) { return this.m?.report.buckets.filter((b) => b.min == null || z >= b.min).at(-1) || null; }

  status() {
    if (!this.m) return { ready: false, training: this.training, error: this.lastError };
    const { trainedAt, sessions, signals, priorSessions, lastSession, pickZ, cost, stopAtr, report } = this.m;
    return { ready: true, training: this.training, error: this.lastError, trainedAt, sessions, signals, priorSessions, lastSession, pickZ, cost, stopAtr, report };
  }

  // Retrain once a completed session is newer than the model. Called periodically by the server.
  maybeTrain({ isTradingDay, now = Date.now() / 1000 } = {}) {
    if (this.training || Date.now() - this.lastAttempt < 2 * 3.6e6) return false;
    let d = istDay(now); if (istMinute(now) < 975) d--; // Yahoo's day is complete by 16:15 IST
    const iso = (x) => new Date(x * 86400000).toISOString().slice(0, 10);
    for (let i = 0; i < 12 && !isTradingDay(iso(d)); i++) d--;
    if (this.m && fs.existsSync(this.file) && this.m.lastSession >= iso(d)) return false;
    const m = istMinute(now);
    if (isTradingDay(iso(istDay(now))) && m >= 540 && m < 975) return false; // never compete with the live feed
    this.train(); return true;
  }

  train() {
    this.training = true; this.lastAttempt = Date.now(); let err = '';
    const p = spawn(process.execPath, [path.join(HERE, '..', 'scripts', 'train-model.js')], { env: { PATH: process.env.PATH, DATA_DIR: this.dataDir }, stdio: ['ignore', 'pipe', 'pipe'] });
    p.stdout.on('data', (b) => process.stdout.write(b)); p.stderr.on('data', (b) => { err = (err + b).slice(-500); });
    p.on('error', (e) => { this.training = false; this.lastError = e.message; });
    p.on('exit', (code) => { this.training = false; this.lastError = code ? err.trim() || `exit ${code}` : null; if (code) console.warn('[ML] training failed:', this.lastError); else this.load(); });
  }
}
