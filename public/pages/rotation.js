// Sector rotation: 24 NSE sector indices against NIFTY 50, plus an intraday view from live F&O stocks.
import { page, api, chips, esc, pct, cls, date, bindRows, sym, fmt } from './ui.js';
const TABS = [['daily', 'Daily'], ['weekly', 'Weekly'], ['intraday', 'Today, live']], Q = { Leading: ['Stronger than NIFTY, and gaining', '--g'], Weakening: ['Still stronger, but losing pace', '--amber'], Improving: ['Still weaker, but picking up', '--c1'], Lagging: ['Weaker, and falling behind', '--r'] };
const quad = (s, m) => (s >= 100 ? (m >= 100 ? 'Leading' : 'Weakening') : m >= 100 ? 'Improving' : 'Lagging');
// Today: average of each sector's F&O stocks minus NIFTY. Momentum = change over the last half hour.
function intraday(app) {
  const F = app.FLOW(), S = app.S(), nifty = S.indices.NIFTY?.chg, by = new Map(); if (nifty == null) return { rows: [] };
  for (const s of S.stocks) { const f = F[s.sym]; if (!f?.p.length) continue; if (!by.has(s.sector)) by.set(s.sector, []); by.get(s.sector).push(f); }
  const all = [...by.values()].flat(), at = (f, back) => { const t = f.t.at(-1) - back; let i = f.t.findIndex((x) => x > t); if (i < 0) i = f.t.length; return f.p[Math.max(0, i - 1)]; }, avg = (l, b) => l.reduce((t, f) => t + at(f, b), 0) / l.length;
  const steps = [7200, 5400, 3600, 1800, 0], rel = (l, b) => avg(l, b) - avg(all, b);
  return { rows: [...by].filter(([, l]) => l.length > 2).map(([name, l]) => { const trail = steps.map((b) => [100 + rel(l, b), 100 + rel(l, b) - rel(l, b + 1800)]), [s, m] = trail.at(-1); return { name, sectors: [name], strength: s, momentum: m, quadrant: quad(s, m), trail, chg1: avg(l, 0) }; }) };
}
export async function render(el, { sub, app }) {
  const id = TABS.some(([k]) => k === sub) ? sub : 'daily'; let pick = null;
  el.innerHTML = page('Sector rotation', 'Which sectors are leading NIFTY 50, which are picking up and which are fading.', `${chips(TABS, id)}<div id="rq"></div><div class="card"><div id="rg"></div><p class="muted-p" id="rn"></p></div><div id="rs"></div>`);
  el.querySelectorAll('[data-tab]').forEach((b) => (b.onclick = () => app.go(`/rotation/${b.dataset.tab}`)));
  const draw = async () => {
    const d = id === 'intraday' ? intraday(app) : await api(`rotation?every=${id === 'weekly' ? 'week' : 'day'}`); if (!d.rows.length) { el.querySelector('#rq').innerHTML = '<div class="card"><p>Sector index history is still loading from NSE. It takes about a minute the first time.</p></div>'; return; }
    el.querySelector('#rq').innerHTML = `<div class="grid4">${Object.entries(Q).map(([q, [t, c]]) => { const l = d.rows.filter((r) => r.quadrant === q).sort((a, b) => b.strength - a.strength); return `<div class="card stat" style="border-top:2px solid var(${c})"><b>${q} <small class="muted">${l.length}</small></b><span>${t}</span>${l.map((r) => `<button class="lnk" data-n="${esc(r.name)}">${esc(r.name)} <em class="${cls(r.chg5 ?? r.chg1)}">${pct(r.chg5 ?? r.chg1)}</em></button>`).join('')}</div>`; }).join('')}</div>`;
    scatter(el.querySelector('#rg'), d.rows, pick);
    el.querySelector('#rn').textContent = id === 'intraday' ? 'Average move of each sector’s F&O stocks against all F&O stocks today. Upward = gained in the last half hour. Tails show the last hour; pick a sector to see two hours and its stocks.' : `As of the ${date(d.day)} close. Percentages are moves over 5 sessions. Right = stronger than its recent average against NIFTY, up = strength rising. Tails show the last three ${id === 'weekly' ? 'weeks' : 'sessions'}; pick a sector to see six and its stocks. Usual path: improving → leading → weakening → lagging. It describes the past and does not predict the next step.`;
    const r = d.rows.find((x) => x.name === pick), st = r ? app.S().stocks.filter((s) => r.sectors.includes(s.sector)).sort((a, b) => b.chg - a.chg) : [];
    el.querySelector('#rs').innerHTML = r ? `<div class="card"><h3>${esc(r.name)}: F&amp;O stocks inside</h3>${st.length ? `<div class="scroll"><table class="j sig"><tr><th>Stock</th><th>Price</th><th>Change</th><th>Against sector</th></tr>${st.map((s) => `<tr data-sym="${esc(s.sym)}">${sym(s.sym, s.sector)}<td class="n">${fmt(s.price)}</td><td class="n ${cls(s.chg)}">${pct(s.chg)}</td><td class="n ${cls(s.chg - r.chg1)}">${pct(s.chg - r.chg1)}</td></tr>`).join('')}</table></div>` : '<p>This index has no matching group in the app.</p>'}</div>` : '';
    bindRows(el, app); el.querySelectorAll('[data-n]').forEach((b) => { b.onclick = () => { pick = pick === b.dataset.n ? null : b.dataset.n; draw(); }; });
  };
  await draw(); return () => { if (id === 'intraday') draw(); };
}
function scatter(host, rows, pick) {
  const W = Math.max(320, host.clientWidth), H = Math.min(520, Math.max(340, W * 0.55)), pts = rows.flatMap((r) => (pick ? (r.name === pick ? r.trail : [r.trail.at(-1)]) : r.trail.slice(-3))), mx = Math.max(0.3, ...pts.map((p) => Math.abs(p[0] - 100))) * 1.15, my = Math.max(0.2, ...pts.map((p) => Math.abs(p[1] - 100))) * 1.15, X = (v) => W / 2 + ((v - 100) / mx) * (W / 2 - 12), Y = (v) => H / 2 - ((v - 100) / my) * (H / 2 - 12);
  const boxes = [], place = (x, y, t) => { const w = t.length * 6.4 + 4; for (const [dx, dy] of [[9, 4], [-w - 7, 4], [-w / 2, -10], [-w / 2, 18], [9, -9], [9, 17], [-w - 7, -9], [-w - 7, 17]]) { const b = [x + dx, y + dy - 11, x + dx + w, y + dy + 3]; if (b[0] < 2 || b[2] > W - 2 || b[1] < 2 || b[3] > H - 2) continue; if (boxes.every((o) => b[2] < o[0] || b[0] > o[2] || b[3] < o[1] || b[1] > o[3])) { boxes.push(b); return [x + dx, y + dy]; } } return null; };
  for (const r of rows) { const [s, m] = r.trail.at(-1); boxes.push([X(s) - 5, Y(m) - 5, X(s) + 5, Y(m) + 5]); }
  const col = (q) => `var(${Q[q][1]})`;
  host.innerHTML = `<div class="chart"><svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Sector strength and momentum against NIFTY 50"><line x1="${W / 2}" x2="${W / 2}" y1="0" y2="${H}" class="ch-zero"/><line x1="0" x2="${W}" y1="${H / 2}" y2="${H / 2}" class="ch-zero"/>
    ${[['IMPROVING', 10, 18, 'start'], ['LEADING', W - 10, 18, 'end'], ['LAGGING', 10, H - 10, 'start'], ['WEAKENING', W - 10, H - 10, 'end']].map(([t, x, y, a]) => `<text x="${x}" y="${y}" text-anchor="${a}" class="ch-t">${t}</text>`).join('')}
    ${rows.map((r) => { const on = !pick || r.name === pick, [s, m] = r.trail.at(-1), p = on ? place(X(s), Y(m), r.name) : null; return `<g data-n="${esc(r.name)}" style="cursor:pointer;opacity:${on ? 1 : 0.25}"><title>${esc(r.name)}: strength ${r.strength.toFixed(2)}, momentum ${r.momentum.toFixed(2)}</title>${on ? `<path d="${(pick ? r.trail : r.trail.slice(-3)).map(([a, b], i) => `${i ? 'L' : 'M'}${X(a).toFixed(1)},${Y(b).toFixed(1)}`).join('')}" stroke="${col(r.quadrant)}" stroke-width="${pick ? 2 : 1.2}" opacity="${pick ? 1 : 0.45}" fill="none"/>` : ''}<circle cx="${X(s)}" cy="${Y(m)}" r="5" fill="${col(r.quadrant)}" stroke="var(--panel)" stroke-width="2"/>${p ? `<text x="${p[0]}" y="${p[1]}" class="ch-t" style="fill:var(--tx2)">${esc(r.name)}</text>` : ''}</g>`; }).join('')}</svg></div>`;
}
