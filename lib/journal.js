// Daily Trade Journal — persists every signal & plan snapshot the system
// generates throughout the day, together with market context at each point
// and the final outcome.  The stored data is the training set for a future
// self-learning model that can learn which setups work, under what market
// conditions, and which ones fail repeatedly.
//
// Storage layout:
//   data/journal/
//     YYYY-MM-DD.json   — one file per trading day
//     stats.json        — running aggregate stats across all days
//
// Each daily file contains:
//   { date, market, sectors, signals[], plans[], outcomes, performanceBySetup }
//
// This module is designed so that a lightweight ML model can later consume the
// journal files as labeled training data:
//   features  = market context + plan/signal params at generation time
//   label     = actual outcome (SL / T1 / T2 / SQUARED / % R achieved)

import fs from 'node:fs';
import path from 'node:path';

const IST_OFFSET = 19800000; // +5:30 in ms
const istDate = (ms = Date.now()) => new Date(ms + IST_OFFSET).toISOString().slice(0, 10);
const istTime = (ms = Date.now()) => new Date(ms + IST_OFFSET).toISOString().slice(11, 19);
const r2 = (n) => Math.round(n * 100) / 100;

export class Journal {
  constructor(dataDir) {
    this.dir = path.join(dataDir, 'journal');
    fs.mkdirSync(this.dir, { recursive: true });
    this.date = istDate();
    this.day = this._load(this.date);
    this._dirty = false;
    // Auto-save every 30 seconds if dirty
    this._interval = setInterval(() => this._autoSave(), 30_000).unref();
  }

  // ---- persistence --------------------------------------------------------

  _file(date) { return path.join(this.dir, `${date}.json`); }
  _statsFile() { return path.join(this.dir, 'stats.json'); }

  _load(date) {
    try { return JSON.parse(fs.readFileSync(this._file(date), 'utf8')); }
    catch { return this._newDay(date); }
  }

  _newDay(date) {
    return {
      date,
      marketContext: {
        niftyOpen: null, niftyClose: null, niftyChg: null,
        bankNiftyOpen: null, bankNiftyClose: null, bankNiftyChg: null,
        breadth: null,   // { advances, declines, unchanged }
        vix: null,
      },
      sectorPerformance: [],  // [{ sector, avgChg, stockCount, bullCount, bearCount }]
      signals: [],            // every signal generated (with context at generation time)
      plans: [],              // every plan snapshot (with full conviction breakdown)
      snapshots: [],          // periodic whole-market snapshots (every 15 min)
      outcomes: {             // end-of-day summary
        totalSignals: 0, wins: 0, losses: 0, breakeven: 0,
        totalR: 0, avgR: 0, winRate: 0,
        bestTrade: null, worstTrade: null,
      },
      performanceBySetup: {}, // { 'ORB LONG': { count, wins, losses, totalR, avgR, winRate } }
      performanceBySector: {},// { 'Banks': { count, wins, losses, totalR, avgR, winRate } }
      generatedAt: istTime(),
      closedAt: null,
    };
  }

  save() {
    try {
      fs.writeFileSync(this._file(this.date), JSON.stringify(this.day, null, 1));
      this._dirty = false;
    } catch (e) {
      console.error('Journal save failed:', e.message);
    }
  }

  _autoSave() {
    if (this._dirty) this.save();
  }

  // Roll to a new day if the IST date has changed
  _checkDate() {
    const today = istDate();
    if (today !== this.date) {
      // Close out the previous day
      this._closeDay();
      this.save();
      // Start new day
      this.date = today;
      this.day = this._load(today);
    }
  }

  // ---- recording signals --------------------------------------------------

  /**
   * Called from server.js after signals.update() each rebuild cycle.
   * Records new signals and updates existing ones with latest market data.
   *
   * @param {Array} signalList  - signals.list from SignalTracker
   * @param {Map} quotes        - feed.quotes for market context
   * @param {Object} indices    - { NIFTY: { price, chg }, BANKNIFTY: {...} }
   * @param {Map} sectorOf      - sym → sector
   */
  recordSignals(signalList, quotes, indices, sectorOf) {
    this._checkDate();
    const now = Date.now();

    for (const sig of signalList) {
      // Find existing signal entry in journal
      const existing = this.day.signals.find(s => s.id === sig.id);

      if (!existing) {
        // New signal — record with full context at generation time
        const q = quotes?.get(sig.sym);
        this.day.signals.push({
          id: sig.id,
          sym: sig.sym,
          sector: sectorOf?.get(sig.sym) || 'Others',
          setup: sig.setup,
          side: sig.side,
          confidence: sig.conf,
          // Entry parameters
          entry: sig.entry,
          stop: sig.stop,
          t1: sig.t1,
          t2: sig.t2,
          risk: sig.risk,
          rr: sig.risk > 0 ? r2(Math.abs(sig.t1 - sig.entry) / sig.risk) : 0,
          // Market context at signal generation
          context: {
            generatedAt: istTime(sig.at),
            timestamp: sig.at,
            stockPrice: q?.price,
            stockChg: q ? r2(((q.price - q.prevClose) / q.prevClose) * 100) : null,
            nifty: indices?.NIFTY?.price,
            niftyChg: indices?.NIFTY?.chg ? r2(indices.NIFTY.chg) : null,
            bankNifty: indices?.BANKNIFTY?.price,
            bankNiftyChg: indices?.BANKNIFTY?.chg ? r2(indices.BANKNIFTY.chg) : null,
          },
          aiScore: sig.z ?? null,
          // Outcome (filled when signal closes)
          outcome: {
            status: sig.status,
            exit: sig.exit,
            exitAt: sig.exitAt ? istTime(sig.exitAt) : null,
            r: sig.r,
            best: sig.best,
            closed: sig.closed || false,
          },
        });
        this._dirty = true;
      } else if (existing.outcome.status !== sig.status || existing.outcome.r !== sig.r) {
        // Signal updated (status or R changed) — update outcome
        existing.outcome = {
          status: sig.status,
          exit: sig.exit,
          exitAt: sig.exitAt ? istTime(sig.exitAt) : null,
          r: sig.r,
          best: sig.best,
          closed: sig.closed || false,
        };
        this._dirty = true;
      }
    }
  }

  // ---- recording plans ----------------------------------------------------

  /**
   * Records current plan snapshots. Called periodically (not every second —
   * the caller should throttle to e.g. once per minute).
   *
   * @param {Array} rows     - state.stocks from rebuild()
   * @param {Object} indices - { NIFTY: { price, chg }, ... }
   */
  recordPlans(rows, indices) {
    this._checkDate();
    const now = Date.now();
    const timeStr = istTime(now);

    const planRows = rows.filter(r => r.plan && r.plan.state === 'TRIGGERED');

    for (const r of planRows) {
      const p = r.plan;
      const planId = `${r.sym}-${p.setup}-${timeStr}`;

      // Skip if we already recorded a plan for this sym+setup within the last 5 minutes
      const recent = this.day.plans.find(
        x => x.sym === r.sym && x.setup === p.setup &&
          now - (x.timestamp || 0) < 5 * 60 * 1000
      );
      if (recent) continue;

      this.day.plans.push({
        id: planId,
        sym: r.sym,
        sector: r.sector,
        setup: p.setup,
        side: p.side,
        kind: p.kind || (p.setup.includes('ORB') ? 'breakout' : 'pullback'),
        state: p.state,
        confidence: p.conf,
        // Price levels
        entry: p.entry,
        stop: p.stop,
        t1: p.t1,
        t2: p.t2,
        rr: p.rr,
        riskPerShare: p.riskPerShare,
        action: p.action,
        // Stock context at plan generation
        stockContext: {
          price: r.price,
          chg: r2(r.chg),
          score: r.score,
          bias: r.bias,
          tag: r.tag,
          dvwap: r.dvwap,
          rvol: r.rvol,
          structure: r.structure,
          oi: r.oi,
          dOIpct: r.dOIpct,
          buildup: r.buildup,
        },
        // Market context
        marketContext: {
          niftyChg: indices?.NIFTY?.chg ? r2(indices.NIFTY.chg) : null,
          bankNiftyChg: indices?.BANKNIFTY?.chg ? r2(indices.BANKNIFTY.chg) : null,
        },
        // Conviction breakdown (if available)
        reasons: p.reasons || [],
        warnings: p.warnings || [],
        timestamp: now,
        generatedAt: timeStr,
      });
      this._dirty = true;
    }
  }

  // ---- market snapshots ---------------------------------------------------

  /**
   * Periodic snapshot of the whole market (called every 15 min).
   * Captures sector performance and breadth at that moment.
   */
  recordSnapshot(rows, indices) {
    this._checkDate();
    const now = Date.now();

    // Sector aggregation
    const sectorMap = new Map();
    let advances = 0, declines = 0, unchanged = 0;

    for (const r of rows) {
      if (r.chg > 0.05) advances++;
      else if (r.chg < -0.05) declines++;
      else unchanged++;

      const sec = sectorMap.get(r.sector) || { sum: 0, count: 0, bull: 0, bear: 0 };
      sec.sum += r.chg;
      sec.count++;
      if (r.chg > 0) sec.bull++; else sec.bear++;
      sectorMap.set(r.sector, sec);
    }

    const sectorPerf = [...sectorMap.entries()]
      .map(([name, s]) => ({
        sector: name,
        avgChg: r2(s.sum / s.count),
        stockCount: s.count,
        bullCount: s.bull,
        bearCount: s.bear,
      }))
      .sort((a, b) => b.avgChg - a.avgChg);

    this.day.snapshots.push({
      time: istTime(now),
      timestamp: now,
      indices: {
        nifty: indices?.NIFTY ? { price: indices.NIFTY.price, chg: r2(indices.NIFTY.chg) } : null,
        bankNifty: indices?.BANKNIFTY ? { price: indices.BANKNIFTY.price, chg: r2(indices.BANKNIFTY.chg) } : null,
      },
      breadth: { advances, declines, unchanged, total: rows.length },
      sectorPerformance: sectorPerf,
    });

    // Also update the day-level sector performance
    this.day.sectorPerformance = sectorPerf;
    this._dirty = true;
  }

  // ---- end-of-day close-out -----------------------------------------------

  _closeDay() {
    const signals = this.day.signals;
    const closed = signals.filter(s => s.outcome.closed);
    const wins = closed.filter(s => s.outcome.r > 0);
    const losses = closed.filter(s => s.outcome.r < 0);
    const breakeven = closed.filter(s => s.outcome.r === 0);
    const totalR = closed.reduce((sum, s) => sum + (s.outcome.r || 0), 0);

    this.day.outcomes = {
      totalSignals: signals.length,
      closed: closed.length,
      wins: wins.length,
      losses: losses.length,
      breakeven: breakeven.length,
      totalR: r2(totalR),
      avgR: closed.length ? r2(totalR / closed.length) : 0,
      winRate: closed.length ? Math.round((wins.length / closed.length) * 100) : 0,
      bestTrade: wins.length ? wins.sort((a, b) => b.outcome.r - a.outcome.r)[0]?.id : null,
      worstTrade: losses.length ? losses.sort((a, b) => a.outcome.r - b.outcome.r)[0]?.id : null,
    };

    // Performance by setup type
    const bySetup = {};
    for (const s of closed) {
      const key = s.setup;
      if (!bySetup[key]) bySetup[key] = { count: 0, wins: 0, losses: 0, totalR: 0 };
      const b = bySetup[key];
      b.count++;
      if (s.outcome.r > 0) b.wins++; else b.losses++;
      b.totalR = r2(b.totalR + s.outcome.r);
    }
    for (const [, v] of Object.entries(bySetup)) {
      v.avgR = v.count ? r2(v.totalR / v.count) : 0;
      v.winRate = v.count ? Math.round((v.wins / v.count) * 100) : 0;
    }
    this.day.performanceBySetup = bySetup;

    // Performance by sector
    const bySector = {};
    for (const s of closed) {
      const key = s.sector;
      if (!bySector[key]) bySector[key] = { count: 0, wins: 0, losses: 0, totalR: 0 };
      const b = bySector[key];
      b.count++;
      if (s.outcome.r > 0) b.wins++; else b.losses++;
      b.totalR = r2(b.totalR + s.outcome.r);
    }
    for (const [, v] of Object.entries(bySector)) {
      v.avgR = v.count ? r2(v.totalR / v.count) : 0;
      v.winRate = v.count ? Math.round((v.wins / v.count) * 100) : 0;
    }
    this.day.performanceBySector = bySector;

    this.day.closedAt = istTime();

    // Update running stats
    this._updateStats();
  }

  // ---- running statistics -------------------------------------------------

  _updateStats() {
    let stats;
    try { stats = JSON.parse(fs.readFileSync(this._statsFile(), 'utf8')); }
    catch { stats = { days: 0, totalSignals: 0, totalR: 0, wins: 0, losses: 0, bySetup: {}, bySector: {}, bestDay: null, worstDay: null, dailyR: [] }; }

    stats.days++;
    stats.totalSignals += this.day.outcomes.totalSignals;
    stats.totalR = r2(stats.totalR + this.day.outcomes.totalR);
    stats.wins += this.day.outcomes.wins;
    stats.losses += this.day.outcomes.losses;
    stats.avgR = stats.days ? r2(stats.totalR / stats.days) : 0;
    stats.winRate = (stats.wins + stats.losses) > 0 ? Math.round((stats.wins / (stats.wins + stats.losses)) * 100) : 0;

    // Track daily R for equity curve
    stats.dailyR.push({ date: this.day.date, r: this.day.outcomes.totalR, signals: this.day.outcomes.totalSignals, winRate: this.day.outcomes.winRate });

    // Best/worst day
    if (!stats.bestDay || this.day.outcomes.totalR > stats.bestDay.r) {
      stats.bestDay = { date: this.day.date, r: this.day.outcomes.totalR };
    }
    if (!stats.worstDay || this.day.outcomes.totalR < stats.worstDay.r) {
      stats.worstDay = { date: this.day.date, r: this.day.outcomes.totalR };
    }

    // Merge setup stats
    for (const [setup, v] of Object.entries(this.day.performanceBySetup)) {
      if (!stats.bySetup[setup]) stats.bySetup[setup] = { count: 0, wins: 0, losses: 0, totalR: 0 };
      const s = stats.bySetup[setup];
      s.count += v.count; s.wins += v.wins; s.losses += v.losses; s.totalR = r2(s.totalR + v.totalR);
      s.avgR = s.count ? r2(s.totalR / s.count) : 0;
      s.winRate = s.count ? Math.round((s.wins / s.count) * 100) : 0;
    }

    // Merge sector stats
    for (const [sector, v] of Object.entries(this.day.performanceBySector)) {
      if (!stats.bySector[sector]) stats.bySector[sector] = { count: 0, wins: 0, losses: 0, totalR: 0 };
      const s = stats.bySector[sector];
      s.count += v.count; s.wins += v.wins; s.losses += v.losses; s.totalR = r2(s.totalR + v.totalR);
      s.avgR = s.count ? r2(s.totalR / s.count) : 0;
      s.winRate = s.count ? Math.round((s.wins / s.count) * 100) : 0;
    }

    try { fs.writeFileSync(this._statsFile(), JSON.stringify(stats, null, 2)); }
    catch (e) { console.error('Stats save failed:', e.message); }
  }

  // ---- queries (for API / future model) -----------------------------------

  /** Get a specific day's journal */
  getDay(date) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null; // `date` comes from the URL
    if (date === this.date) return this._summarised(this.day);
    try { return this._summarised(JSON.parse(fs.readFileSync(this._file(date), 'utf8'))); }
    catch { return null; }
  }

  /** Days that were never closed out (app stopped before midnight) still get their totals. */
  _summarised(day) {
    if (day.closedAt) return day;
    const closed = day.signals.filter((s) => s.outcome.closed), bySetup = {};
    const wins = closed.filter((s) => s.outcome.r > 0).length, totalR = closed.reduce((t, s) => t + s.outcome.r, 0);
    for (const s of closed) { const b = (bySetup[s.setup] ??= { count: 0, wins: 0, losses: 0, totalR: 0 }); b.count++; if (s.outcome.r > 0) b.wins++; else b.losses++; b.totalR = r2(b.totalR + s.outcome.r); }
    for (const b of Object.values(bySetup)) { b.avgR = r2(b.totalR / b.count); b.winRate = Math.round((b.wins / b.count) * 100); }
    return { ...day, performanceBySetup: bySetup, outcomes: { ...day.outcomes, totalSignals: day.signals.length, closed: closed.length, wins, losses: closed.filter((s) => s.outcome.r < 0).length,
      totalR: r2(totalR), avgR: closed.length ? r2(totalR / closed.length) : 0, winRate: closed.length ? Math.round((wins / closed.length) * 100) : 0 } };
  }

  /** List all journal dates available */
  listDays() {
    try {
      return fs.readdirSync(this.dir)
        .filter(f => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))
        .map(f => f.replace('.json', ''))
        .sort()
        .reverse();
    } catch { return []; }
  }

  /** Get running stats */
  getStats() {
    try { return JSON.parse(fs.readFileSync(this._statsFile(), 'utf8')); }
    catch { return null; }
  }

  /**
   * Export flat training rows for ML.  Each row = one signal with features
   * (everything known at generation time) and label (actual outcome).
   * Returns an array of flat objects suitable for CSV / DataFrame.
   */
  exportTrainingData(dates = null) {
    const allDates = dates || this.listDays();
    const rows = [];

    for (const date of allDates) {
      const day = this.getDay(date);
      if (!day) continue;

      for (const sig of day.signals) {
        if (!sig.outcome.closed) continue;  // only closed signals have labels

        rows.push({
          // identifiers
          date,
          sym: sig.sym,
          sector: sig.sector,
          setup: sig.setup,
          side: sig.side,

          // features (known at signal generation time)
          confidence: sig.confidence,
          entry: sig.entry,
          stop: sig.stop,
          t1: sig.t1,
          t2: sig.t2,
          risk: sig.risk,
          rr: sig.rr,
          stockPrice: sig.context?.stockPrice,
          stockChg: sig.context?.stockChg,
          niftyChg: sig.context?.niftyChg,
          bankNiftyChg: sig.context?.bankNiftyChg,

          // labels (actual outcome)
          outcome: sig.outcome.status,
          exitR: sig.outcome.r,
          bestR: sig.outcome.best,
          win: sig.outcome.r > 0 ? 1 : 0,
        });
      }
    }
    return rows;
  }

  /** Flush and close (for graceful shutdown) */
  close() {
    clearInterval(this._interval);
    this._closeDay();
    this.save();
  }
}
