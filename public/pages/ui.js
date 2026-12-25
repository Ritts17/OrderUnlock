// Shared helpers for the tool pages.
import { fmt, pct, logo } from '../charts.js';
export { fmt, pct, logo };
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const cls = (n) => (n > 0 ? 'up' : n < 0 ? 'dn' : '');
export const inr = (n, d = 0) => (n == null ? '—' : `${n < 0 ? '-' : ''}₹${fmt(Math.abs(n), d)}`);
export const signed = (n, d = 2) => (n == null ? '—' : `${n > 0 ? '+' : ''}${fmt(n, d)}`);
export const big = (n) => { if (n == null) return '—'; const a = Math.abs(n), s = n < 0 ? '-' : ''; return a >= 1e7 ? `${s}${(a / 1e7).toFixed(2)} Cr` : a >= 1e5 ? `${s}${(a / 1e5).toFixed(2)} L` : `${s}${Math.round(a).toLocaleString('en-IN')}`; };
export const date = (iso, o = { day: 'numeric', month: 'short', year: 'numeric' }) => (iso ? new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-IN', { timeZone: 'UTC', ...o }) : '—');
export const today = () => new Date(Date.now() + 19800000).toISOString().slice(0, 10);
export const daysTo = (iso) => Math.round((Date.parse(iso) - Date.parse(today())) / 86400000);
export async function api(path, opt) {
  const r = await fetch(`/api/${path}`, opt && { method: opt.method, headers: { 'Content-Type': 'application/json' }, body: opt.body && JSON.stringify(opt.body) });
  const j = await r.json().catch(() => null); if (!r.ok) throw new Error(j?.error || `Request failed (${r.status})`); return j;
}
export const page = (title, lead, inner) => `<div class="subpage wide"><h1>${title}</h1><p class="lead">${lead}</p>${inner}</div>`;
export const stat = (label, value, sub = '', c = '') => `<div class="card stat"><small>${label}</small><b class="${c}">${value}</b>${sub ? `<span>${sub}</span>` : ''}</div>`;
export const empty = (t) => `<p class="empty">${t}</p>`;
export const chips = (items, on) => `<div class="tabs-mini wrap">${items.map(([id, l]) => `<button data-tab="${esc(id)}" class="${id === on ? 'on' : ''}">${l}</button>`).join('')}</div>`;
export const sym = (s, sub) => `<td><b>${logo(s)}${esc(s)}</b>${sub ? `<small>${esc(sub)}</small>` : ''}</td>`;
export const bindRows = (el, app) => el.querySelectorAll('[data-sym]').forEach((r) => { r.onclick = () => app.openStock(r.dataset.sym, [...el.querySelectorAll('[data-sym]')].map((x) => x.dataset.sym)); });
// Click a header to sort a table by that column.
export function sortable(table) {
  if (!table) return;
  table.querySelectorAll('th').forEach((th, i) => { th.tabIndex = 0; th.onclick = () => {
    const body = table.tBodies[0], rows = [...body.rows].filter((r) => !r.querySelector('th')), desc = th.dataset.dir !== 'desc'; table.querySelectorAll('th').forEach((x) => delete x.dataset.dir); th.dataset.dir = desc ? 'desc' : 'asc';
    const v = (r) => { const c = r.cells[i], x = c?.dataset.v ?? c?.textContent.trim(); const n = parseFloat(String(x).replace(/[₹,%+×]/g, '')); return Number.isNaN(n) ? x : n; };
    rows.sort((a, b) => { const x = v(a), y = v(b); const c = typeof x === 'number' && typeof y === 'number' ? x - y : typeof x === 'number' ? 1 : typeof y === 'number' ? -1 : String(x).localeCompare(String(y)); return desc ? -c : c; }).forEach((r) => body.append(r));
  }; th.onkeydown = (e) => { if (e.key === 'Enter') th.onclick(); }; });
}

// ---- charts (SVG, one axis, crosshair or per-bar tooltip)
const NS = 'http://www.w3.org/2000/svg';
const S = (n, a, p) => { const e = document.createElementNS(NS, n); for (const k in a) e.setAttribute(k, a[k]); p?.append(e); return e; };
const nice = (lo, hi, n = 4) => { const raw = (hi - lo) / n || 1, m = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 2.5, 5, 10].find((k) => k * m >= raw) * m, out = []; for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-6; v += step) out.push(+v.toPrecision(12)); return out; };
function tipFor(host) { let t = host.querySelector('.ch-tip'); if (!t) { t = document.createElement('div'); t.className = 'ch-tip'; t.hidden = true; host.append(t); } return t; }
function showTip(host, x, title, rows) {
  const t = tipFor(host); t.replaceChildren(); const h = document.createElement('small'); h.textContent = title; t.append(h);
  for (const [name, value, color] of rows) { const r = document.createElement('div'), k = document.createElement('i'), b = document.createElement('b'), s = document.createElement('span'); k.style.background = color || 'transparent'; b.textContent = value; s.textContent = name; r.append(k, b, s); t.append(r); }
  t.hidden = false; t.style.left = `${Math.min(host.clientWidth - t.offsetWidth - 4, Math.max(4, x + 12))}px`;
}
const legend = (series) => (series.length > 1 ? `<div class="ch-leg">${series.map((s) => `<span><i style="background:${s.color}"></i>${esc(s.name)}</span>`).join('')}</div>` : '');

// opts: { x: [label], series: [{ name, color, y: [] }], kind: 'line'|'bar', h, fmt, marks: [{ at, label }], label }
export function chart(host, o) {
  const draw = () => {
    const W = host.clientWidth || 600, H = o.h || 220, L = 58, R = 14, T = 14, B = 26, f = o.fmt || ((v) => fmt(v, 0)), n = o.x.length;
    host.classList.add('chart'); host.innerHTML = legend(o.series); if (!n) { host.innerHTML = empty('No data yet.'); return; }
    const all = o.series.flatMap((s) => s.y).filter((v) => v != null); let lo = Math.min(...all), hi = Math.max(...all);
    if (o.kind === 'bar' || o.zero) { lo = Math.min(0, lo); hi = Math.max(0, hi); } const pad = (hi - lo) * 0.06 || 1; if (o.kind !== 'bar' || lo < 0) lo -= pad; hi += pad;
    const svg = S('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img', 'aria-label': o.label || 'chart' }, host);
    const Y = (v) => T + ((hi - v) / (hi - lo)) * (H - T - B), step = (W - L - R) / (o.kind === 'bar' ? n : Math.max(1, n - 1)), X = (i) => (o.kind === 'bar' ? L + step * (i + 0.5) : L + step * i);
    for (const v of nice(lo, hi)) { S('line', { x1: L, x2: W - R, y1: Y(v), y2: Y(v), class: v === 0 ? 'ch-zero' : 'ch-grid' }, svg); S('text', { x: L - 8, y: Y(v) + 4, class: 'ch-t', 'text-anchor': 'end' }, svg).textContent = f(v); }
    const every = Math.ceil(n / Math.max(2, Math.floor((W - L) / 90)));
    o.x.forEach((l, i) => { if (i % every === 0) S('text', { x: X(i), y: H - 7, class: 'ch-t', 'text-anchor': o.kind === 'bar' ? 'middle' : i === 0 ? 'start' : X(i) > W - R - 30 ? 'end' : 'middle' }, svg).textContent = l; });
    for (const m of o.marks || []) { const x = L + ((m.at - o.x0) / (o.x1 - o.x0)) * (W - L - R); if (x < L || x > W - R) continue; S('line', { x1: x, x2: x, y1: T, y2: H - B, class: 'ch-mark' }, svg); S('text', { x: x + 4, y: T + 10, class: 'ch-t' }, svg).textContent = m.label; }
    const rows = (i) => o.series.map((s) => [s.name, f(s.y[i]), s.colors?.[i] || s.color]);
    if (o.kind === 'bar') {
      const g = Math.min(24, (step * 0.7) / o.series.length), k = o.series.length;
      o.series.forEach((s, si) => s.y.forEach((v, i) => { if (v == null) return; const x = X(i) + (si - k / 2) * g + 1, y = Y(Math.max(0, v)), h = Math.max(1, Math.abs(Y(v) - Y(0))); S('rect', { x, y, width: Math.max(1, g - 2), height: h, rx: Math.min(3, g / 4, h / 2), fill: s.colors?.[i] || s.color }, svg); }));
      o.x.forEach((l, i) => { const r = S('rect', { x: L + step * i, y: T, width: step, height: H - T - B, class: 'ch-hit', tabindex: n <= 40 ? 0 : -1 }, svg); const on = () => showTip(host, X(i), o.titles?.[i] || l, rows(i)); r.onpointermove = on; r.onfocus = on; r.onpointerleave = r.onblur = () => { tipFor(host).hidden = true; }; });
    } else {
      for (const s of o.series) S('path', { d: s.y.map((v, i) => (v == null ? '' : `${i && s.y[i - 1] != null ? 'L' : 'M'}${X(i).toFixed(1)},${Y(v).toFixed(1)}`)).join(''), fill: 'none', stroke: s.color, 'stroke-width': 2, 'stroke-linejoin': 'round' }, svg);
      const cross = S('line', { y1: T, y2: H - B, class: 'ch-cross', visibility: 'hidden' }, svg), hit = S('rect', { x: L, y: T, width: W - L - R, height: H - T - B, class: 'ch-hit' }, svg);
      hit.onpointermove = (e) => { const r = svg.getBoundingClientRect(), i = Math.max(0, Math.min(n - 1, Math.round((e.clientX - r.left - L) / step))); cross.setAttribute('x1', X(i)); cross.setAttribute('x2', X(i)); cross.setAttribute('visibility', 'visible'); showTip(host, X(i), o.titles?.[i] || o.x[i], rows(i)); };
      hit.onpointerleave = () => { cross.setAttribute('visibility', 'hidden'); tipFor(host).hidden = true; };
    }
  };
  draw(); host._ro?.disconnect(); let w = host.clientWidth; host._ro = new ResizeObserver(() => { if (host.clientWidth && host.clientWidth !== w) { w = host.clientWidth; draw(); } }); host._ro.observe(host);
}
