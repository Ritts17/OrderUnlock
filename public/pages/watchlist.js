import { page, fmt, pct, cls, sym, bindRows, esc } from './ui.js';
export async function render(el, { app }) {
  el.innerHTML = page('Watchlist', 'Your stocks with live price, plan and AI score. Stored on your server, so every device that opens this app sees the same list.', `<div class="card"><form id="wf" class="flds"><label class="fld"><span>Add a stock</span><input id="wi" list="wl" autocomplete="off" placeholder="RELIANCE"><datalist id="wl">${(app.S()?.stocks || []).map((s) => `<option value="${esc(s.sym)}">${esc(s.name)}</option>`).join('')}</datalist></label><button class="btn">Add</button></form><p class="warn" id="wm" role="status"></p><div class="scroll" id="wb"></div></div>`);
  const draw = () => {
    const rows = [...app.watch.list].map((s) => app.bySym.get(s)).filter(Boolean);
    el.querySelector('#wb').innerHTML = rows.length ? `<table class="j sig"><tr><th>Stock</th><th>Price</th><th>Change</th><th>Plan</th><th>State</th><th>AI score</th><th></th></tr>${rows.map((s) => `<tr data-sym="${esc(s.sym)}">${sym(s.sym, s.sector)}<td class="n">${fmt(s.price)}</td><td class="n ${cls(s.chg)}">${pct(s.chg)}</td><td>${s.plan ? `${s.plan.side} · ${s.plan.setup.replace(/ (LONG|SHORT)$/, '')}` : '—'}</td><td>${s.plan?.state || '—'}</td><td class="n">${s.ml ? s.ml.score : '—'}</td><td><button class="icon-btn" data-x="${esc(s.sym)}" aria-label="Remove ${esc(s.sym)}">✕</button></td></tr>`).join('')}</table>` : '<p class="empty">Nothing here yet. Add a stock above, or press the star on any stock.</p>';
    bindRows(el, app); el.querySelectorAll('[data-x]').forEach((b) => (b.onclick = async (e) => { e.stopPropagation(); await app.watch.toggle(b.dataset.x); draw(); }));
  };
  el.querySelector('#wf').onsubmit = async (e) => { e.preventDefault(); const i = el.querySelector('#wi'), s = i.value.trim().toUpperCase(), m = el.querySelector('#wm'); m.textContent = ''; if (!app.bySym.has(s)) { m.textContent = s ? `${s} is not an F&O stock in this app.` : 'Type a symbol first.'; return; } if (!app.watch.has(s)) await app.watch.toggle(s); i.value = ''; draw(); };
  draw(); return draw;
}
