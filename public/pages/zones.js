// Stocks sitting on, or about to reach, a live order block.
import { page, fmt, pct, cls, esc, logo, chips } from './ui.js';
import { drawOB } from '../charts.js';
export async function render(el, { app }) {
  let side = 'bull';
  el.innerHTML = page('Zone board', 'Stocks closest to an unbroken order block: demand below for longs, supply above for shorts.', '<div id="zb"></div>');
  const draw = async () => {
    const S = app.S(); if (!S) return;
    const rows = S.stocks.filter((s) => s.zone && s.bias === side).map((s) => ({ s, d: Math.max(0, side === 'bull' ? s.price - s.zone.top : s.zone.bot - s.price) / s.price * 100 })).sort((a, b) => a.d - b.d).slice(0, 12), box = el.querySelector('#zb');
    const key = side + rows.map((r) => r.s.sym).join(); 
    if (box.dataset.key !== key) { box.dataset.key = key; box.innerHTML = `${chips([['bull', '▲ Demand zones'], ['bear', '▼ Supply zones']], side)}${rows.length ? `<div class="zgrid">${rows.map(({ s }) => `<button class="card zcard" data-sym="${esc(s.sym)}"><div class="zh"><b>${logo(s.sym)}${esc(s.sym)}</b><span class="mono" data-px></span></div><canvas></canvas><small data-d></small></button>`).join('')}</div>` : '<div class="card"><p>No stock with that bias is near a live zone.</p></div>'}`;
      box.querySelectorAll('[data-tab]').forEach((b) => (b.onclick = () => { side = b.dataset.tab; draw(); })); box.querySelectorAll('[data-sym]').forEach((b) => (b.onclick = () => app.openStock(b.dataset.sym, rows.map((r) => r.s.sym)))); }
    for (const { s, d } of rows) { const c = box.querySelector(`[data-sym="${CSS.escape(s.sym)}"]`); c.querySelector('[data-px]').innerHTML = `${fmt(s.price)} <span class="${cls(s.chg)}">${pct(s.chg)}</span>`; c.querySelector('[data-d]').textContent = `Zone ${fmt(s.zone.bot)} – ${fmt(s.zone.top)} · ${d < 0.01 ? 'price is in the zone' : `${d.toFixed(2)}% away`}`;
      app.getStock(s.sym, 30000).then((data) => { if (data?.analysis && c.isConnected) drawOB(c.querySelector('canvas'), { ...data, analysis: { ...data.analysis, zone: s.zone, R: s.R, S: s.S, bias: s.bias } }, s); }); }
  };
  await draw(); return draw;
}
