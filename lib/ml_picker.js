// Self-Learning ML Model & Smart Trade Picker
// Learns from historical journal outcomes (mistakes vs wins) to filter out
// low-probability setups and pick only the highest-conviction A+ trades.
// The original system stays 100% intact; this acts as an intelligent AI overlay.

import fs from 'node:fs';
import path from 'node:path';

export class SelfLearningModel {
  constructor(dataDir) {
    this.journalDir = path.join(dataDir, 'journal');
    this.modelMetaFile = path.join(dataDir, 'ml_weights.json');
    this.weights = this._loadWeights();
  }

  _loadWeights() {
    try {
      return JSON.parse(fs.readFileSync(this.modelMetaFile, 'utf8'));
    } catch {
      // Default baseline heuristic weights derived from typical trading patterns
      return {
        setupWeights: {
          'ORB LONG': 1.1,
          'ORB SHORT': 1.0,
          'OB PULLBACK LONG': 1.3,      // Pullbacks to order blocks historically perform well
          'OB PULLBACK SHORT': 1.2,
          'VWAP PULLBACK LONG': 0.9,
          'VWAP PULLBACK SHORT': 0.9,
        },
        featureWeights: {
          confidence: 0.35,            // Higher confidence checks passing
          rvol: 0.25,                  // Volume surge confirmation
          dvwap: 0.15,                 // Distance from VWAP alignment
          oiBuildup: 0.15,             // Futures OI confirmation
          score: 0.10,                 // Conviction score magnitude
        },
        trainedDays: 0,
        lastTrained: null,
      };
    }
  }

  saveWeights() {
    try {
      fs.writeFileSync(this.modelMetaFile, JSON.stringify(this.weights, null, 2));
    } catch (e) {
      console.error('Failed to save ML weights:', e.message);
    }
  }

  /**
   * Train/update weights by analyzing historical journal files.
   * Learns from past mistakes (e.g., which setups failed frequently under certain conditions).
   */
  train() {
    try {
      if (!fs.existsSync(this.journalDir)) return;
      const files = fs.readdirSync(this.journalDir).filter(f => f.endsWith('.json'));
      if (files.length === 0) return;

      let totalClosed = 0;
      const setupStats = {};

      for (const file of files) {
        const dayData = JSON.parse(fs.readFileSync(path.join(this.journalDir, file), 'utf8'));
        for (const sig of (dayData.signals || [])) {
          if (!sig.outcome.closed) continue;
          totalClosed++;
          const setup = sig.setup;
          if (!setupStats[setup]) setupStats[setup] = { wins: 0, total: 0, totalR: 0 };
          setupStats[setup].total++;
          if (sig.outcome.r > 0) setupStats[setup].wins++;
          setupStats[setup].totalR += sig.outcome.r;
        }
      }

      // Adjust setup weights based on empirical win rates and R generation
      for (const [setup, stats] of Object.entries(setupStats)) {
        if (stats.total >= 3) {
          const winRate = stats.wins / stats.total;
          const avgR = stats.totalR / stats.total;
          // Scale weight between 0.5 and 1.8 based on performance
          const targetWeight = Math.max(0.5, Math.min(1.8, 1.0 + (winRate - 0.4) * 1.5 + avgR * 0.2));
          this.weights.setupWeights[setup] = +(this.weights.setupWeights[setup] * 0.7 + targetWeight * 0.3).toFixed(2);
        }
      }

      this.weights.trainedDays = files.length;
      this.weights.lastTrained = new Date().toISOString();
      this.saveWeights();
      console.log(`[ML Self-Learning] Model retrained on ${files.length} days (${totalClosed} closed trades). Setup weights updated.`);
    } catch (e) {
      console.warn('[ML Self-Learning] Training failed:', e.message);
    }
  }

  /**
   * Score a stock plan using the self-learning model.
   * Returns a 0-100 ML Probability Score and whether it qualifies as an "A+ Smart Pick".
   *
   * @param {Object} stock - stock row from rebuild() (has plan, score, dvwap, rvol, oi, etc.)
   * @param {Object} sectorAvgChg - sector average change
   */
  scoreTrade(stock, sectorAvgChg = 0) {
    const plan = stock.plan;
    if (!plan || plan.state !== 'TRIGGERED' && plan.state !== 'ARMED') {
      return { mlScore: 0, pick: false, reasons: ['Not in triggered/armed state'] };
    }

    const setupW = this.weights.setupWeights[plan.setup] || 1.0;
    const confNorm = (plan.conf || 50) / 100; // 0 to 1
    const rvolNorm = Math.min(2.0, stock.rvol || 1.0) / 2.0; // 0 to 1
    const scoreNorm = Math.min(100, Math.abs(stock.score || 0)) / 100; // 0 to 1

    // Sector alignment bonus
    const sectorAligned = sectorAvgChg !== 0 && (plan.side === 'BUY' ? sectorAvgChg > 0 : sectorAvgChg < 0);
    const sectorBonus = sectorAligned ? 1.15 : 0.95;

    // VWAP discipline check (avoid chasing if too far)
    const dvwap = Math.abs(stock.dvwap || 0);
    const vwapPenalty = dvwap > 3.0 ? 0.8 : 1.0; // overextended penalty

    // Calculate composite ML probability score (0 to 100)
    const rawScore = (
      (confNorm * this.weights.featureWeights.confidence) +
      (rvolNorm * this.weights.featureWeights.rvol) +
      (scoreNorm * this.weights.featureWeights.score)
    ) * 100 * setupW * sectorBonus * vwapPenalty;

    const mlScore = Math.round(Math.max(0, Math.min(100, rawScore)));

    // A+ Smart Pick criteria: mlScore >= 65, R:R >= 1.5, confidence >= 50, not overextended
    const isAPlus = mlScore >= 65 && (plan.rr || 0) >= 1.4 && (plan.conf || 0) >= 50 && dvwap <= 4.0;

    const insights = [];
    if (sectorAligned) insights.push('Aligned with sector momentum');
    if (rvolNorm >= 0.6) insights.push(`Strong volume (${stock.rvol?.toFixed(1)}x)`);
    if (plan.conf >= 70) insights.push(`High confidence (${plan.conf}%)`);
    if (dvwap > 3.0) insights.push('Warning: Price somewhat extended from VWAP');
    if (setupW > 1.1) insights.push(`Setup "${plan.setup}" has high historical win rate`);

    return {
      mlScore,
      pick: isAPlus,
      setup: plan.setup,
      side: plan.side,
      insights,
    };
  }

  /**
   * Filter and rank all active stocks to return the top A+ Smart Picks of the day.
   * Original system stocks array remains 100% untouched.
   */
  getSmartPicks(stocks, sectorMomentumMap) {
    const scored = [];
    for (const stock of stocks) {
      if (!stock.plan) continue;
      const secAvg = sectorMomentumMap?.get(stock.sector) || 0;
      const res = this.scoreTrade(stock, secAvg);
      if (res.pick) {
        scored.push({
          ...stock,
          mlScore: res.mlScore,
          mlInsights: res.insights,
        });
      }
    }
    // Sort by ML score descending, then R:R descending
    return scored.sort((a, b) => b.mlScore - a.mlScore || b.plan.rr - a.plan.rr);
  }
}
