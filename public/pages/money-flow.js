// Money flow: cash-market flows, F&O positioning by participant, delivery-based accumulation, named large deals.
import { page, api, fmt, big, pct, cls, signed, stat, date, chips, esc, sym, bindRows, sortable, chart, inr } from './ui.js';
const TABS = [['positions', 'FII positions in F&amp;O'], ['accumulation', 'Delivery accumulation'], ['deals', 'Bulk and block deals'], ['cash', 'FII / DII cash']];
export async function render(el, { sub, app }) {
  const id = TABS.some(([k]) => k === sub) ? sub : 'positions';
  el.innerHTML = page('Money flow', 'What institutions reported doing, from NSE’s end-of-day files.', `${chips(TABS, id)}<div id="mf"><p class="empty">Loading…</p></div>`);
  el.querySelectorAll('[data-tab]').forEach((b) => (b.onclick = () => app.go(b.dataset.tab === 'cash' ? '/market/fii-dii' : `/money-flow/${b.dataset.tab}`)));
  await V[id](el.querySelector('#mf'), app);
}
const V = {
  async positions(box) {
    const d = await api('participants'); if (!d.length) { box.innerHTML = '<div class="card"><p>Loading from NSE. This takes about a minute the first time.</p></div>'; return; }
    const last = d.at(-1), prev = d.at(-2), share = (r, w) => (r?.[w] ? (100 * r[w][0]) / (r[w][0] + r[w][1]) : null), who = [['FII', 'FII / FPI'], ['Pro', 'Brokers’ own books'], ['DII', 'DII'], ['Client', 'Clients (mostly retail)']], net = (v, a, b) => (v ? v[a] - v[b] : null), c = (r, w, a, b) => { const x = net(r?.[w], a, b); return x == null ? '—' : signed(x, 0); };
    box.innerHTML = `<div class="grid4">${who.map(([w, l]) => { const s = share(last, w), p = share(prev, w); return stat(l.toUpperCase(), `${fmt(s, 0)}% long`, `Index futures${p == null ? '' : ` · ${signed(s - p, 1)} points on the day`}`, s >= 50 ? 'up' : 'dn'); }).join('')}</div>
      <div class="card"><h3>FII index futures: share of positions that are long</h3><div id="pc"></div></div>
      <div class="card"><h3>Net open positions on ${date(last.day)} (contracts, long minus short)</h3><div class="scroll"><table class="j"><tr><th>Participant</th><th>Index futures</th><th>Stock futures</th><th>Index calls</th><th>Index puts</th><th>Stock calls</th><th>Stock puts</th></tr>${who.map(([w, l]) => `<tr><td><b>${l}</b></td>${[[0, 1], [2, 3], [4, 6], [5, 7], [8, 10], [9, 11]].map(([a, b]) => `<td class="n ${cls(net(last[w], a, b))}">${c(last, w, a, b)}</td>`).join('')}</tr>`).join('')}</table></div><p class="muted-p">Futures short positions often hedge shares held in cash, so a low long share is not simply a bearish bet. Changes tell more than levels.</p></div>`;
    chart(box.querySelector('#pc'), { x: d.map((r) => date(r.day, { day: 'numeric', month: 'short' })), fmt: (v) => `${fmt(v, 0)}%`, series: [{ name: 'FII long share', color: 'var(--c1)', y: d.map((r) => share(r, 'FII')) }], label: 'FII long share in index futures' });
  },
  async accumulation(box, app) {
    const d = await api('accumulation'); let k = 'Accumulation';
    const draw = () => { const rows = k === 'all' ? d : d.filter((r) => r.kind === k); box.innerHTML = `${chips([['Accumulation', `Accumulation ${d.filter((r) => r.kind === 'Accumulation').length}`], ['Distribution', `Distribution ${d.filter((r) => r.kind === 'Distribution').length}`], ['all', `All ${d.length}`]], k)}<div class="card"><p class="muted-p">Shares taken home over the last 5 sessions against the stock’s normal amount. Accumulation: at least 1.2× normal while price rose over 1%. Distribution: the same while price fell.</p>${rows.length ? `<div class="scroll"><table class="j sig"><tbody><tr><th>Stock</th><th>Delivered, against normal</th><th>5-session move</th><th>Latest delivery</th><th>Value delivered</th></tr>${rows.map((r) => `<tr data-sym="${esc(r.sym)}">${sym(r.sym, r.sector)}<td class="n">${fmt(r.ratio)}×</td><td class="n ${cls(r.chg)}">${pct(r.chg)}</td><td class="n">${fmt(r.pct, 1)}%</td><td class="n">₹${fmt(r.value, 0)} Cr</td></tr>`).join('')}</tbody></table></div>` : '<p class="empty">No stock qualifies.</p>'}</div>`; box.querySelectorAll('[data-tab]').forEach((b) => (b.onclick = () => { k = b.dataset.tab; draw(); })); bindRows(box, app); sortable(box.querySelector('table')); };
    draw();
  },
  async deals(box, app) {
    const d = await api('deals'); let fo = true;
    const draw = () => { const rows = d.filter((r) => !fo || r.fo).slice(0, 150); box.innerHTML = `${chips([['fo', `F&amp;O stocks ${d.filter((r) => r.fo).length}`], ['all', `All stocks ${d.length}`]], fo ? 'fo' : 'all')}<div class="card"><p class="muted-p">Trades above 0.5% of a company (bulk) or done in the block window, with the client’s name. This is the only public record of who bought. The same name often appears on both sides, which is usually market making.</p>${rows.length ? `<div class="scroll"><table class="j sig"><tbody><tr><th>Stock</th><th>Date</th><th>Type</th><th>Client</th><th>Side</th><th>Price</th><th>Value</th></tr>${rows.map((r) => `<tr ${r.fo ? `data-sym="${esc(r.sym)}"` : ''}>${r.fo ? sym(r.sym) : `<td><b>${esc(r.sym)}</b></td>`}<td>${date(r.day)}</td><td>${r.kind === 'bulk' ? 'Bulk' : 'Block'}</td><td>${esc(r.client)}</td><td class="${r.side === 'BUY' ? 'up' : 'dn'}">${esc(r.side)}</td><td class="n">${fmt(r.price)}</td><td class="n" data-v="${r.qty * r.price}">₹${big(r.qty * r.price)}</td></tr>`).join('')}</tbody></table></div>` : '<p class="empty">No deals recorded yet. NSE publishes them after the close.</p>'}</div>`; box.querySelectorAll('[data-tab]').forEach((b) => (b.onclick = () => { fo = b.dataset.tab === 'fo'; draw(); })); bindRows(box, app); sortable(box.querySelector('table')); };
    draw();
  },
};
