import { page, api, fmt, pct, cls, sym, bindRows, sortable, esc } from './ui.js';
// Build-your-own filter over live rows; choices are remembered in this browser.
const BASE = { dir: '', min: '', rvol: '', vwap: '', trend: '', oi: '', sector: '', score: '' };
async function custom(el, app, list) {
  let f = { ...BASE }; try { f = { ...BASE, ...JSON.parse(localStorage.getItem('screen') || '{}') }; } catch {}
  const S = app.S(), sel = (id, label, o) => `<label class="fld"><span>${label}</span><select data-f="${id}">${o.map(([v, t]) => `<option value="${esc(v)}" ${String(f[id]) === v ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></label>`, num = (id, label, step) => `<label class="fld"><span>${label}</span><input type="number" min="0" step="${step}" data-f="${id}" value="${esc(f[id])}"></label>`;
  el.innerHTML = page('F&amp;O screener', 'Combine your own filters, or use a ready-made screen.', `${tabs(list, 'custom')}<div class="card"><h3>My filter</h3><div class="flds" style="margin-top:10px">${sel('dir', 'Direction', [['', 'Any'], ['up', 'Rising'], ['dn', 'Falling']])}${num('min', 'Move of at least %', 0.1)}${num('rvol', 'Volume at least × normal', 0.1)}${sel('vwap', 'Against VWAP', [['', 'Any'], ['up', 'Above'], ['dn', 'Below']])}${sel('trend', 'Structure', [['', 'Any'], ['bull', 'Bullish'], ['bear', 'Bearish']])}${sel('oi', 'Futures build-up', [['', 'Any'], ['LONG BUILD-UP', 'Long build-up'], ['SHORT BUILD-UP', 'Short build-up'], ['SHORT COVERING', 'Short covering'], ['LONG UNWINDING', 'Long unwinding']])}${sel('sector', 'Sector', [['', 'All'], ...[...new Set(S.stocks.map((s) => s.sector))].sort().map((x) => [x, x])])}${num('score', 'Conviction at least', 5)}</div><button class="pill-btn" data-clear>CLEAR</button><p class="muted-p" id="sn" style="margin-top:10px"></p><div class="scroll" id="sb"></div></div>`);
  bindTabs(el, app); const eod = new Map((await api('fo').catch(() => ({ stocks: [] }))).stocks.map((x) => [x.sym, x.buildup]));
  const draw = () => {
    const rows = app.S().stocks.filter((s) => { const b = s.buildup || eod.get(s.sym); return (!f.dir || (f.dir === 'up' ? s.chg > 0 : s.chg < 0)) && Math.abs(s.chg) >= (+f.min || 0) && (s.rvol || 0) >= (+f.rvol || 0) && (!f.vwap || (f.vwap === 'up' ? s.dvwap > 0 : s.dvwap < 0)) && (!f.trend || s.structure === f.trend) && (!f.oi || b === f.oi) && (!f.sector || s.sector === f.sector) && Math.abs(s.score) >= (+f.score || 0); }).sort((a, b) => Math.abs(b.chg) - Math.abs(a.chg));
    el.querySelector('#sn').textContent = `${rows.length} of ${app.S().stocks.length} stocks match.`;
    el.querySelector('#sb').innerHTML = rows.length ? `<table class="j sig"><tbody><tr><th>Stock</th><th>Price</th><th>Change</th><th>Rel. volume</th><th>Against VWAP</th><th>Conviction</th><th>Build-up</th></tr>${rows.map((s) => `<tr data-sym="${esc(s.sym)}">${sym(s.sym, s.sector)}<td class="n">${fmt(s.price)}</td><td class="n ${cls(s.chg)}">${pct(s.chg)}</td><td class="n">${s.rvol ? `${fmt(s.rvol)}×` : '—'}</td><td class="n ${cls(s.dvwap)}">${pct(s.dvwap)}</td><td class="n ${cls(s.score)}">${s.score}</td><td>${esc(s.buildup || eod.get(s.sym) || '—')}</td></tr>`).join('')}</tbody></table>` : '<p class="empty">No stock matches. Loosen a filter.</p>';
    sortable(el.querySelector('table')); bindRows(el, app);
  };
  el.querySelectorAll('[data-f]').forEach((x) => (x.oninput = () => { f[x.dataset.f] = x.value; try { localStorage.setItem('screen', JSON.stringify(f)); } catch {} draw(); })); el.querySelector('[data-clear]').onclick = () => { try { localStorage.removeItem('screen'); } catch {} custom(el, app, list); };
  draw(); return () => { if (!el.querySelector('th[data-dir]')) draw(); };
}
const tabs = (list, id) => `<div class="tabs-mini wrap"><button data-go="custom" class="${id === 'custom' ? 'on' : ''}">My filter</button>${list.map((s) => `<button data-go="${s.id}" class="${s.id === id ? 'on' : ''}">${s.label} <em data-n="${s.id}">${s.count}</em></button>`).join('')}</div>`;
const bindTabs = (el, app) => el.querySelectorAll('[data-go]').forEach((b) => (b.onclick = () => app.go(`/screener/${b.dataset.go}`)));
export async function render(el, { sub, app }) {
  if (sub === 'custom') return custom(el, app, await api('screener'));
  const list = await api('screener'), id = list.some((s) => s.id === sub) ? sub : 'long-build-up', cur = list.find((s) => s.id === id);
  el.innerHTML = page('F&amp;O screener', 'Thirteen ready-made screens over every F&amp;O stock.', `${tabs(list, id)}<div class="card"><h3>${cur.label}</h3><p id="sn"></p><div class="scroll" id="sb"></div></div>`);
  bindTabs(el, app);
  const oi = /build|cover|unwind/.test(id), extra = /delivery/.test(id) ? ['Delivery', (r) => (r.deliv == null ? '—' : `${fmt(r.deliv, 1)}% <small>avg ${fmt(r.delivAvg, 1)}%</small>`)] : /high$/.test(id) ? ['52-week high', (r) => fmt(r.high52)] : /low$/.test(id) ? ['52-week low', (r) => fmt(r.low52)] : /gap/.test(id) ? ['Opening gap', (r) => pct(r.gap)] : ['OI change', (r) => pct(r.dOIpct)];
  const draw = async () => {
    const [rows, counts] = await Promise.all([api(`screener/${id}`), api('screener')]);
    counts.forEach((c) => { const n = el.querySelector(`[data-n="${c.id}"]`); if (n) n.textContent = c.count; });
    el.querySelector('#sn').textContent = `${cur.note}${oi ? (app.S()?.oi.loggedIn ? ' Live open interest.' : ' Uses NSE’s last end-of-day open interest; connect Angel One in Settings for live figures.') : ''}`;
    el.querySelector('#sb').innerHTML = rows.length ? `<table class="j sig"><tbody><tr><th>Stock</th><th>Price</th><th>Change</th><th>Rel. volume</th><th>${extra[0]}</th><th>Build-up</th></tr>${rows.map((r) => `<tr data-sym="${esc(r.sym)}">${sym(r.sym, r.sector + (r.ban ? ' · in ban' : ''))}<td class="n">${fmt(r.price)}</td><td class="n ${cls(r.chg)}">${pct(r.chg)}</td><td class="n">${r.rvol ? `${fmt(r.rvol)}×` : '—'}</td><td class="n">${extra[1](r)}</td><td>${esc(r.buildup || '—')}</td></tr>`).join('')}</tbody></table>` : '<p class="empty">No stock matches right now.</p>';
    sortable(el.querySelector('table')); bindRows(el, app);
  };
  await draw(); return () => { if (!el.querySelector('th[data-dir]')) draw().catch(() => {}); };
}
