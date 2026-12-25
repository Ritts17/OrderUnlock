import { drawStrip, drawFlow, drawFunnel, drawTile, drawSpark, drawOB, ringSVG, fmt, pct, istTime, logo } from './charts.js';
import { initPipeline, renderPipeline, spotlight, fmtL } from './pipeline.js';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};

let S = null;            // latest server state
let FLOW = {};           // per-stock intraday % series
const bySym = new Map();
const stockCache = new Map(); // sym -> { data, at }
let flowHL = null, flowHover = null, stripHits = [], flowApi = null;
let sheet = null;        // { type, sym, list, idx }

// ------------------------------------------------------------------ theme
function setTheme(t) {
  document.documentElement.dataset.theme = t; store.set('theme', t);
  $$('[data-set-theme]').forEach((b) => b.classList.toggle('on', b.dataset.setTheme === t));
  if (S) renderAll(true);
}
setTheme(store.get('theme', 'dark'));
$$('[data-set-theme]').forEach((b) => (b.onclick = () => setTheme(b.dataset.setTheme)));
$$('[data-theme-toggle]').forEach((b) => (b.onclick = () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark')));

// ------------------------------------------------------------------ nav
const nav = $('#nav'), scrim = $('#scrim');
$('#menuBtn').onclick = () => { nav.classList.add('open'); scrim.classList.add('on'); };
scrim.onclick = () => { nav.classList.remove('open'); scrim.classList.remove('on'); };
$$('.nav-item').forEach((a) => (a.onclick = () => { go(pathOf(a.dataset.page)); scrim.onclick(); }));
// Pages rendered by a module in /pages. The rest (scanner, signals, journal, learn, settings) live in this file.
const TOOLS = { 'smart-picks': 'smart-picks', watchlist: 'watchlist', screener: 'screener', heatmap: 'heatmap', radar: 'radar', zones: 'zones', options: 'options', market: 'market', fo: 'fo', calendar: 'calendar', trades: 'trades', calculators: 'calculators', article: 'article', info: 'info', 'daily-pick': 'daily-pick', orderflow: 'orderflow', rotation: 'rotation', premarket: 'premarket', 'money-flow': 'money-flow', 'options-lab': 'options-lab', 'oi-timeline': 'oi-timeline', tools: 'tools' };
// Short public-style addresses that open the matching page.
const ALIAS = { 'market-tools': '/tools', 'brokerage-calculator': '/calculators/brokerage', 'fo-turnover-calculator': '/calculators/fo-turnover', 'option-payoff-calculator': '/calculators/option-payoff', 'swp-calculator': '/calculators/swp', 'stock-average-calculator': '/calculators/stock-average', 'cagr-calculator': '/calculators/cagr', 'fo-lot-size': '/fo/lot-size', 'fo-expiry-calendar': '/calendar/expiry', 'nse-holidays-2026': '/calendar/holidays', 'muhurat-trading-2026': '/calendar/muhurat', 'fii-dii-data': '/market/fii-dii', 'nifty-max-pain-pcr': '/options/NIFTY', 'nifty-pivot-points': '/market/pivots', 'india-vix': '/market/vix', 'fo-ban-list': '/fo/ban-list', 'fo-stocks': '/fo/stocks', 'fo-delivery': '/fo/delivery', 'fo-screener': '/screener', 'market-flow': '/', momentum: '/radar', 'sector-flow': '/rotation/intraday', 'index-options': '/options/NIFTY', contact: '/info/contact', disclaimer: '/info/disclaimer', terms: '/info/terms', privacy: '/info/privacy' };
const BUILTIN = ['signals', 'journal', 'learn', 'settings'];
let pageRun = 0, pageTick = null;
function showPage(p, sub = '') {
  const tool = TOOLS[p], shown = tool ? 'tool' : p, run = ++pageRun; clearInterval(pageTick);
  $$('.page').forEach((el) => el.classList.toggle('hidden', el.id !== shown));
  $('#pipeline').classList.toggle('hidden', p !== 'home');
  $$('.nav-item').forEach((a) => a.classList.toggle('active', a.dataset.page === (p === 'article' ? 'learn' : p)));
  $('#tabs').classList.toggle('hidden', p !== 'home');
  document.body.classList.toggle('subview', p !== 'home');
  if (p === 'journal') renderJournal();
  if (p === 'learn') renderLearn();
  if (p === 'settings') renderSettings();
  if (p === 'signals') renderSignals();
  if (p === 'home' && S) requestAnimationFrame(() => renderAll(true));
  if (tool) openTool(tool, sub, run);
  window.scrollTo({ top: 0 });
}
async function openTool(name, sub, run) {
  const host = $('#tool'), el = document.createElement('div'); host.replaceChildren(el); el.innerHTML = '<div class="subpage"><p class="empty">Loading…</p></div>';
  try {
    await firstState;
    const m = await import(`/pages/${name}.js`); if (run !== pageRun) return;
    const tick = await m.render(el, { sub, app });
    if (run === pageRun && typeof tick === 'function') pageTick = setInterval(() => { if (!document.hidden) tick(); }, 5000);
  } catch (e) { console.error(e); if (run === pageRun) { el.innerHTML = '<div class="subpage"><div class="card"><h3>This page could not load</h3><p></p></div></div>'; el.querySelector('p').textContent = e.message; } }
}

// ------------------------------------------------------------------ addresses: every page has a link
const pathOf = (p) => (p === 'home' ? '/' : `/${p}`);
function go(path, replace) { if (path !== location.pathname) history[replace ? 'replaceState' : 'pushState'](null, '', path); route(); }
function route() {
  const [a = '', b = ''] = location.pathname.split('/').filter(Boolean);
  if (Object.hasOwn(ALIAS, a)) return go(b ? `${ALIAS[a]}/${b}` : ALIAS[a], true);
  if (a === 'stock' && b) { showPage('home'); let sym = b; try { sym = decodeURIComponent(b); } catch {} firstState.then(() => openStock(sym.toUpperCase())); return; }
  if (a === 'learn' && b) return showPage('article', b);
  if (location.hash === '#settings') return showPage('settings');
  if (TOOLS[a] && a !== 'article') return showPage(a, b);
  showPage(BUILTIN.includes(a) ? a : 'home');
}
addEventListener('popstate', () => { closeSheet(); route(); });
$$('[data-info]').forEach((a) => (a.onclick = () => { go(`/info/${a.dataset.info}`); scrim.onclick(); }));

// ------------------------------------------------------------------ watchlist (shared by every page)
const watch = {
  list: new Set(), has: (s) => watch.list.has(s),
  async toggle(s) {
    const next = new Set(watch.list); next.has(s) ? next.delete(s) : next.add(s);
    const r = await fetch('/api/watchlist', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ symbols: [...next] }) }).catch(() => null);
    if (r?.ok) watch.list = new Set(await r.json());
  },
};
fetch('/api/watchlist').then((r) => r.json()).then((l) => { watch.list = new Set(l); }).catch(() => {});
let gotState; const firstState = new Promise((ok) => { gotState = ok; });
const app = { S: () => S, FLOW: () => FLOW, bySym, watch, go, openStock: (s, list) => openStock(s, list), getStock: (s, age) => getStock(s, age), closeSheet: () => closeSheet() };

// ------------------------------------------------------------------ tabs / scroll spy
$$('#tabs [data-jump]').forEach((b) => (b.onclick = () => jump(b.dataset.jump)));
function jump(id) { document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
const spy = new IntersectionObserver((es) => {
  for (const e of es) if (e.isIntersecting) {
    const id = e.target.id;
    const key = id.startsWith('bull') || id === 'top-bull' ? 'top-bull' : id.startsWith('bear') || id === 'top-bear' ? 'top-bear' : id;
    $$('#tabs [data-jump]').forEach((b) => b.classList.toggle('on', b.dataset.jump === key));
  }
}, { rootMargin: '-45% 0px -50% 0px' });
['market', 'flow', 'bull-contenders', 'top-bull', 'bear-contenders', 'top-bear'].forEach((id) => spy.observe(document.getElementById(id)));

// ------------------------------------------------------------------ desktop pipeline vs mobile stack
const wide = matchMedia('(min-width: 1200px)');
const isPipe = () => wide.matches && !$('#home').dataset.sub;
function applyMode() {
  document.body.classList.toggle('pipe', wide.matches);
  if (S) renderAll(true);
}
wide.addEventListener('change', applyMode);

// ------------------------------------------------------------------ data stream
function connect() {
  const es = new EventSource('/api/stream');
  es.addEventListener('state', (e) => { S = JSON.parse(e.data); bySym.clear(); S.stocks.forEach((s) => bySym.set(s.sym, s)); gotState(); patchFlow(); renderAll(); });
  es.addEventListener('flow', (e) => { FLOW = JSON.parse(e.data); patchFlow(); if (wide.matches) renderPipeline(); else renderFlow(); });
  es.onerror = () => { $('#banner').classList.remove('hidden'); $('#banner span').textContent = 'Reconnecting to live feed…'; };
}
// keep the newest flow point in step with the 1s ticks
function patchFlow() {
  if (!S) return;
  for (const s of S.stocks) {
    const f = FLOW[s.sym]; if (!f || !f.t.length) continue;
    const t = Math.floor(S.asOf / 1000);
    if (t - f.t.at(-1) >= 180) { f.t.push(t); f.p.push(+s.chg.toFixed(3)); }
    else f.p[f.p.length - 1] = +s.chg.toFixed(3);
  }
}

// ------------------------------------------------------------------ render
const side = (s) => (s.side === 'bear' ? 'bear' : 'bull');
const statusLabel = (s) => (s.status === 'TOP' ? (s.side === 'bear' ? '▼ BEARISH' : '▲ BULLISH') : s.status);
let lastTiersKey = '', lastSetupKey = '', lastSectorKey = '';

function renderAll(force) {
  if (!S) return;
  renderHeader();
  if ($('#home').classList.contains('hidden')) return;
  if (wide.matches) { renderPipeline(force); if (sheet && sheet.type === 'stock') liveSheet(); return; }
  stripHits = drawStrip($('#strip'), S.stocks);
  renderSetups(force);
  renderSectors(force);
  renderFlow();
  renderTiers(force);
  renderTop('bull', force); renderTop('bear', force);
  if (sheet && sheet.type === 'stock') liveSheet();
}

function renderHeader() {
  const open = S.market === 'open';
  $$('[data-mkt]').forEach((el) => { el.classList.toggle('closed', !open); el.querySelector('b').textContent = open ? 'Open' : S.market === 'pre-open' ? 'Pre-open' : 'Closed'; });
  const stale = Date.now() - S.ts > 5000;
  const b = $('#banner');
  if (!open) { b.classList.remove('hidden'); $('#banner span').textContent = `Market closed · showing last session as of ${istTime(S.asOf / 1000)} IST`; }
  else if (stale) { b.classList.remove('hidden'); $('#banner span').textContent = 'Waiting for the next update…'; }
  else b.classList.add('hidden');
  $('#mktMeta').textContent = `${S.counts.total} STOCKS · AS OF ${new Date(S.asOf).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false })}`;
  if (S.session) { const pp = $('#phasePill'); pp.textContent = S.session.label; pp.title = S.session.tip; pp.dataset.phase = S.session.id; }
  $('#nBull').textContent = S.counts.bull; $('#nBear').textContent = S.counts.bear;
  $('#tFlow').textContent = S.counts.total; $('#tBull').textContent = S.counts.bull; $('#tBear').textContent = S.counts.bear;
  $('#stockCount').textContent = S.counts.total;
  $('#idxRow').innerHTML = Object.entries(S.indices).map(([k, v]) => `<span class="idx">${k} <b>${fmt(v.price)}</b> <span class="${v.chg >= 0 ? 'up' : 'dn'}">${pct(v.chg)}</span></span>`).join('');
}

function renderSetups(force) {
  const bulls = S.stocks.filter((s) => s.side === 'bull').sort((a, b) => a.rank - b.rank).slice(0, 3);
  const bears = S.stocks.filter((s) => s.side === 'bear').sort((a, b) => a.rank - b.rank).slice(0, 3);
  const list = [...bulls, ...bears];
  const key = list.map((s) => s.sym).join();
  if (force || key !== lastSetupKey) {
    lastSetupKey = key;
    $('#setups').innerHTML = list.map((s) => `<div class="setup ${side(s)}" data-sym="${s.sym}"><div class="av">${logo(s.sym)}</div><div><b>${s.sym}</b><small></small></div></div>`).join('');
    $$('#setups .setup').forEach((el) => bindHold(el, () => jumpToTile(el.dataset.sym), () => openStock(el.dataset.sym, list.map((s) => s.sym))));
  }
  $$('#setups .setup').forEach((el) => { const s = bySym.get(el.dataset.sym); if (s) { const sm = el.querySelector('small'); sm.textContent = `${fmt(s.price)} ${pct(s.chg)}`; sm.className = s.chg >= 0 ? 'up' : 'dn'; } });
  $('#nSetups').textContent = list.length;
}

function bindHold(el, tap, hold) {
  let t = null, held = false;
  const start = () => { held = false; t = setTimeout(() => { held = true; hold(); }, 450); };
  const end = () => { clearTimeout(t); if (!held) tap(); };
  el.addEventListener('pointerdown', start);
  el.addEventListener('pointerup', end);
  el.addEventListener('pointerleave', () => clearTimeout(t));
  el.addEventListener('contextmenu', (e) => { e.preventDefault(); clearTimeout(t); held = true; hold(); });
}

function sectors() {
  const m = new Map();
  for (const s of S.stocks) { const a = m.get(s.sector) || []; a.push(s); m.set(s.sector, a); }
  return [...m.entries()].map(([name, list]) => ({ name, list: list.sort((a, b) => b.chg - a.chg), avg: list.reduce((x, s) => x + s.chg, 0) / list.length })).sort((a, b) => b.avg - a.avg);
}
function renderSectors(force) {
  const secs = sectors();
  $('#nSectors').textContent = `${secs.length} SECTORS`;
  const key = secs.map((s) => s.name + s.list.length).join();
  if (force || key !== lastSectorKey) {
    lastSectorKey = key;
    $('#sectors').innerHTML = secs.map((s) => `<div class="sector" data-sec="${s.name}"><div class="hd"><b>${s.name}</b><span class="sec-cnt">${s.list.length}</span><span class="sec-pct"></span></div><div class="segbar"></div></div>`).join('');
    $$('#sectors .sector').forEach((el) => (el.onclick = () => openSector(el.dataset.sec)));
  }
  for (const s of secs) {
    const el = $(`#sectors [data-sec="${CSS.escape(s.name)}"]`); if (!el) continue;
    const sp = el.querySelector('.sec-pct'); sp.textContent = pct(s.avg);
    sp.className = `sec-pct ${s.avg >= 0 ? 'up' : 'dn'}`; sp.style.background = s.avg >= 0 ? 'var(--gbg)' : 'var(--rbg)';
    el.querySelector('.segbar').innerHTML = s.list.map((x) => `<i style="background:${x.chg >= 0 ? 'var(--g)' : 'var(--r)'};opacity:${0.45 + Math.min(0.55, Math.abs(x.chg) / 3)}"></i>`).join('');
  }
}

function renderFlow() {
  if (!S) return;
  const syms = Object.keys(FLOW);
  if (syms.length) {
    const t = Math.max(...syms.map((k) => FLOW[k].t.at(-1) || 0));
    $('#flowRange').textContent = `09:15 → ${istTime(t)}`;
  }
  flowApi = drawFlow($('#flowCv'), FLOW, S.stocks, { highlight: flowHover || flowHL, indices: S.indices, watch: watch.list });
}

// tiers: ranks 2–5, 6–10, 11–20 (wide→narrow towards the #1 card)
const TIERS = [[11, 20, 4], [6, 10, 3], [2, 5, 2]];
function renderTiers(force) {
  for (const sd of ['bull', 'bear']) {
    const list = S.stocks.filter((s) => s.side === sd && s.status !== 'HERD').sort((a, b) => a.rank - b.rank);
    $(sd === 'bull' ? '#nBullC' : '#nBearC').textContent = Math.max(0, list.length - 1);
    const key = sd + list.map((s) => s.sym).join();
    const host = $(sd === 'bull' ? '#tiersBull' : '#tiersBear');
    if (force || !host.dataset.key || host.dataset.key !== key) {
      host.dataset.key = key;
      host.innerHTML = TIERS.map(([a, b, cols]) => {
        const items = list.filter((s) => s.rank >= a && s.rank <= b);
        if (!items.length) return '';
        const h = cols === 4 ? 104 : cols === 3 ? 124 : 150;
        return `<div class="tier ${sd}-c"><div class="tier-h">RANK ${a}–${b}</div><div class="tier-grid" style="grid-template-columns:repeat(${cols},minmax(0,1fr))">${items.map((s) => `
          <div class="tile ${sd}-c" data-sym="${s.sym}" style="height:${h}px"><canvas></canvas>
            <div class="lbl">${logo(s.sym)}${s.sym}<small class="${s.chg >= 0 ? 'up' : 'dn'}"></small></div><span class="rk">#${s.rank}</span>
            ${cols <= 2 ? `<span class="tg" style="color:var(--${sd === 'bull' ? 'g' : 'r'})">${s.tag || ''}</span>` : ''}</div>`).join('')}</div></div>`;
      }).join('');
      $$('.tile', host).forEach((el) => (el.onclick = () => openStock(el.dataset.sym, list.map((s) => s.sym))));
    }
    $$('.tile', host).forEach((el) => {
      const s = bySym.get(el.dataset.sym); if (!s) return;
      el.querySelector('small').textContent = `${fmt(s.price)} ${pct(s.chg)}`;
      drawTile(el.querySelector('canvas'), s);
    });
  }
}

async function getStock(sym, maxAge = 12000) {
  const c = stockCache.get(sym);
  if (c && Date.now() - c.at < maxAge) return c.data;
  const r = await fetch(`/api/stock/${encodeURIComponent(sym)}?bars=90`).catch(() => null);
  if (!r || !r.ok) return c?.data || null;
  const data = await r.json();
  stockCache.set(sym, { data, at: Date.now() });
  return data;
}

async function renderTop(sd, force) {
  const host = $(sd === 'bull' ? '#topBull' : '#topBear');
  const s = S.stocks.find((x) => x.side === sd && x.rank === 1);
  if (!s) { host.innerHTML = '<p class="muted">No setup yet</p>'; return; }
  host.className = `top-card ${sd}-c`;
  if (force || host.dataset.sym !== s.sym) {
    host.dataset.sym = s.sym;
    host.innerHTML = `
      <div class="tc-head"><div class="badge ${sd}">${sd === 'bull' ? 'BULLISH' : 'BEARISH'}</div><span data-ring></span>
        <div class="tc-sym">${logo(s.sym)}${s.sym}<small>${s.name} · ${s.sector}</small></div><div class="tc-px" data-px></div></div>
      <div class="tc-chart" style="--tcol:var(--${sd === 'bull' ? 'g' : 'r'})"><div class="tc-tag"><b data-tag></b><div data-sub></div></div><canvas></canvas></div>
      <div class="tc-levels" data-lv></div>`;
    host.onclick = () => openStock(s.sym, S.stocks.filter((x) => x.side === sd && x.status !== 'HERD').sort((a, b) => a.rank - b.rank).map((x) => x.sym));
  }
  host.querySelector('[data-ring]').innerHTML = ringSVG(s.score, sd);
  host.querySelector('[data-px]').innerHTML = `${fmt(s.price)}<small class="${s.chg >= 0 ? 'up' : 'dn'}">${pct(s.chg)} · ${s.chg >= 0 ? '+' : ''}${fmt(s.price - s.prev)}</small>`;
  host.querySelector('[data-tag]').textContent = s.tag || '';
  host.querySelector('[data-sub]').textContent = s.oi != null ? `OI ${fmtL(s.oi)} · Δ ${pct(s.dOIpct)} · RVOL ${s.rvol?.toFixed(2)}×` : `RVOL ${s.rvol?.toFixed(2)}× · Δ VWAP ${pct(s.dvwap)}`;
  if (s.zone) host.querySelector('[data-lv]').innerHTML = `
    <div><span>Z</span>${fmt(s.zone.bot)} – ${fmt(s.zone.top)}</div><div class="s"><span>S1</span>${fmt(s.S[0])}</div>
    <div class="r"><span>R1</span>${fmt(s.R[0])}</div><div class="r"><span>R2</span>${fmt(s.R[1])}</div><div><span>R:R</span>${s.rr.toFixed(2)}</div>`;
  const data = await getStock(s.sym);
  if (data && host.dataset.sym === s.sym) drawOB(host.querySelector('canvas'), { ...data, analysis: { ...data.analysis, ...pick(s) } }, s);
}
const pick = (s) => ({ zone: s.zone, R: s.R, S: s.S, bias: s.bias });

function jumpToTile(sym) {
  const s = bySym.get(sym);
  let el = s && s.rank === 1 ? $(s.side === 'bear' ? '#topBear' : '#topBull') : $(`.tile[data-sym="${CSS.escape(sym)}"]`);
  if (!el) return openStock(sym);
  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash');
}

// ------------------------------------------------------------------ strip + flow interaction
const tip = $('#tip');
function showTip(e, html) { tip.innerHTML = html; tip.classList.remove('hidden'); tip.style.left = `${Math.min(innerWidth - 180, e.clientX + 12)}px`; tip.style.top = `${e.clientY + 12}px`; }
const hideTip = () => tip.classList.add('hidden');
function stripHit(e) {
  const r = e.target.getBoundingClientRect(); const mx = e.clientX - r.left, my = e.clientY - r.top;
  let best = null, bd = 10;
  for (const h of stripHits) { const d = Math.hypot(h.x - mx, h.y - my); if (d < (h.r || bd)) { bd = d; best = h.s; } }
  return best;
}
$('#strip').addEventListener('mousemove', (e) => { const s = stripHit(e); s ? showTip(e, `<b>${logo(s.sym)}${s.sym}</b> ${pct(s.chg)}<br>${s.sector}`) : hideTip(); });
$('#strip').addEventListener('mouseleave', hideTip);
$('#strip').addEventListener('click', (e) => { const s = stripHit(e); if (s) openStock(s.sym); });

const flowCv = $('#flowCv');
// hover spotlights the line under the pointer, exactly like a click does
let hoverRaf = 0;
flowCv.addEventListener('mousemove', (e) => {
  if (!flowApi) return; const r = flowCv.getBoundingClientRect();
  const sym = flowApi.hit(e.clientX - r.left, e.clientY - r.top);
  const s = sym && bySym.get(sym);
  s ? showTip(e, `<b>${logo(s.sym)}${s.sym}</b> ${pct(s.chg)} · ${s.sector}`) : hideTip();
  if (sym && sym !== flowHover) {
    flowHover = sym;
    cancelAnimationFrame(hoverRaf); hoverRaf = requestAnimationFrame(renderFlow);
  }
});
flowCv.addEventListener('mouseleave', () => { hideTip(); flowHover = null; renderFlow(); });
flowCv.addEventListener('click', (e) => {
  if (!flowApi) return; const r = flowCv.getBoundingClientRect();
  const sym = flowApi.hit(e.clientX - r.left, e.clientY - r.top);
  flowHL = sym; renderFlow();
  if (sym) openStock(sym, null, 'compact');
});
$('#flowReset').onclick = () => { flowHL = null; flowHover = null; renderFlow(); };

// ------------------------------------------------------------------ sheet
const sheetEl = $('#sheet'), sheetScrim = $('#sheetScrim');
function openSheet(html) { $('#sheetBody').innerHTML = html; sheetEl.classList.add('on'); sheetScrim.classList.add('on'); sheetEl.scrollTop = 0; }
function closeSheet() { sheetEl.classList.remove('on'); sheetScrim.classList.remove('on'); sheet = null; }
sheetScrim.onclick = closeSheet;
addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { if (!$('#search').classList.contains('hidden')) closeSearch(); else closeSheet(); }
  if (sheet?.list && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) step(e.key === 'ArrowRight' ? 1 : -1);
  if (e.key === '/' && document.activeElement.tagName !== 'INPUT') { e.preventDefault(); openSearch(); }
});
function step(d) { const { list, idx, mode } = sheet; const n = (idx + d + list.length) % list.length; openStock(list[n], list, mode); }

async function openStock(sym, list, mode = 'full') {
  const s = bySym.get(sym); if (!s) return;
  list = list && list.includes(sym) ? list : S.stocks.slice().sort((a, b) => b.score - a.score).map((x) => x.sym);
  const idx = list.indexOf(sym);
  sheet = { type: 'stock', sym, list, idx, mode };
  const sd = s.side === 'bear' ? 'bear' : 'bull';
  const st = s.status === 'HERD' ? 'herd' : '';
  openSheet(`
    <div class="sh-head ${sd}-c" style="--tcol:var(--${sd === 'bull' ? 'g' : 'r'})">
      <div class="sh-av">${logo(sym)}</div>
      <div class="sh-title"><b>${sym}</b><span class="st-badge ${st}">${statusLabel(s)}${s.rank ? ` #${s.rank}` : ''}</span><small>${s.name} · ${s.sector}</small></div>
      <div class="sh-nav"><button class="icon-btn star" data-star aria-label="Watchlist" aria-pressed="${watch.has(sym)}">★</button><button class="icon-btn" data-prev>‹</button><button class="icon-btn" data-next>›</button><button class="icon-btn x" data-close>✕</button></div>
    </div>
    <div class="sh-px"><b data-px></b><span data-chg></span>
      <div class="btns"><button class="pill-btn" data-go="flow">FLOW</button>${s.status !== 'HERD' ? '<button class="pill-btn" data-go="tile">TILE</button>' : ''}<button class="pill-btn" data-go="setup">SETUP</button><span class="muted">${idx + 1}/${list.length}</span></div></div>
    <div class="sh-spark"><canvas></canvas></div>
    ${mode === 'full' ? '<div class="sh-chart"><canvas></canvas></div>' : ''}
    <div class="plan-box" data-plan></div>
    <div class="stats" data-stats></div>
    ${mode === 'full' ? '<div data-extra style="margin-top:14px"></div>' : ''}
    ${mode === 'compact' ? '<p style="text-align:center;margin-top:14px"><button class="pill-btn" data-full>OPEN FULL CHART</button></p>' : ''}`);
  const b = $('#sheetBody');
  b.querySelector('[data-close]').onclick = closeSheet;
  b.querySelector('[data-star]').onclick = async (e) => { const t = e.currentTarget; await watch.toggle(sym); t.setAttribute('aria-pressed', watch.has(sym)); };
  b.querySelector('[data-prev]').onclick = () => step(-1);
  b.querySelector('[data-next]').onclick = () => step(1);
  const extra = b.querySelector('[data-extra]'); if (extra) import('/pages/stock-extra.js').then((m) => m.mount(extra, sym, app)).catch((e) => console.error(e));
  b.querySelector('[data-full]')?.addEventListener('click', () => openStock(sym, list, 'full'));
  $$('[data-go]', b).forEach((btn) => (btn.onclick = () => {
    const go = btn.dataset.go; closeSheet();
    if (wide.matches) { // one-screen pipeline: spotlight instead of scrolling
      spotlight(sym, go === 'flow');
      const el = document.querySelector(`.p-card[data-sym="${CSS.escape(sym)}"]`);
      if (el) { el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash'); }
      return;
    }
    if (go === 'flow') { flowHL = sym; renderFlow(); jump('flow'); }
    if (go === 'tile') jumpToTile(sym);
    if (go === 'setup') {
      const el = $(`#setups [data-sym="${CSS.escape(sym)}"]`);
      if (el) { el.scrollIntoView({ behavior: 'smooth', block: 'center' }); el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash'); }
      else jumpToTile(sym);
    }
  }));
  liveSheet(true);
}

async function liveSheet(fetchNow) {
  if (!sheet || sheet.type !== 'stock') return;
  const sym = sheet.sym, s = bySym.get(sym); if (!s) return;
  const b = $('#sheetBody');
  b.querySelector('[data-px]').textContent = fmt(s.price);
  const ch = b.querySelector('[data-chg]'); ch.textContent = `${pct(s.chg)} · ${s.chg >= 0 ? '+' : ''}${fmt(s.price - s.prev)}`; ch.className = s.chg >= 0 ? 'up' : 'dn';
  const conv = Math.abs(s.score);
  const sd = s.side === 'bear' ? 'r' : 'g';
  b.querySelector('[data-stats]').innerHTML = s.zone ? `
    <div><span>RANK</span><b>${s.rank ? `#${s.rank} ${s.side === 'bear' ? 'BEAR' : 'BULL'}` : '—'} · ${s.status}</b></div>
    <div><span>CONV</span><b>${s.score > 0 ? '+' : ''}${s.score}<i class="conv"><i style="width:${conv}%;background:var(--${sd})"></i></i></b></div>
    <div><span>OI</span><b>${s.oi != null ? `${fmtL(s.oi)} <span class="${s.dOIpct >= 0 ? 'up' : 'dn'}">${pct(s.dOIpct)}</span>` : '—'}</b></div>
    <div><span>BUILD-UP</span><b class="${/LONG BUILD|SHORT COVER/.test(s.buildup || '') ? 'up' : s.buildup ? 'dn' : ''}">${s.buildup || '—'}</b></div>
    <div><span>RVOL</span><b>${s.rvol.toFixed(2)}×</b></div>
    <div><span>Δ VWAP</span><b class="${s.dvwap >= 0 ? 'up' : 'dn'}">${pct(s.dvwap)}</b></div>
    <div><span>VWAP</span><b>${fmt(s.vwap)}</b></div>
    <div><span>OB</span><b>${fmt(s.zone.bot)} – ${fmt(s.zone.top)}</b></div>
    <div><span>Z / S1</span><b>${fmt(s.side === 'bear' ? s.zone.bot : s.zone.top)} / ${fmt(s.S[0])}</b></div>
    <div><span>R1 / R2</span><b>${fmt(s.R[0])} / ${fmt(s.R[1])}</b></div>
    <div><span>R:R</span><b>${s.rr.toFixed(2)}</b></div>
    <div><span>STRUCTURE</span><b>${s.structure === 'bull' ? 'BOS ↑' : s.structure === 'bear' ? 'BOS ↓' : '—'}</b></div>
    <div><span>DAY H / L</span><b>${fmt(s.dayHigh)} / ${fmt(s.dayLow)}</b></div>
    <div><span>PATTERN</span><b>${s.pattern || s.tag}</b></div>
    <div style="grid-column:1/-1"><span>RULE</span><b>${s.rule}</b></div>` : '<div><span>Loading analysis…</span></div>';
  const data = await getStock(sym, fetchNow ? 4000 : 10000);
  if (!data || !sheet || sheet.sym !== sym) return;
  drawSpark(b.querySelector('.sh-spark canvas'), { ...data.intraday, c: [...data.intraday.c.slice(0, -1), s.price] });
  const cv = b.querySelector('.sh-chart canvas');
  if (cv) drawOB(cv, { ...data, analysis: { ...data.analysis, ...pick(s) } }, s, { plan: data.plan?.plan });
  renderPlanBox(b.querySelector('[data-plan]'), s, data);
}

const STATE_CLS = { TRIGGERED: 'go', ARMED: 'armed', WAIT: 'wait', INVALID: 'bad', EXPIRED: 'off', LATE: 'off' };
function planText(sym, p) {
  return `${sym} — ${p.setup}\n${p.side} near ₹${p.entry}\nStop-loss ₹${p.stop}\nTarget 1 ₹${p.t1} (R:R ${p.rr})\nTarget 2 ₹${p.t2}\nRisk per share ₹${p.riskPerShare}\nConfidence ${p.conf}%`;
}
function renderPlanBox(el, s, data) {
  if (!el || !data.plan) return;
  const { story, plan: p } = data.plan, rp = data.replay;
  const key = JSON.stringify([p.state, p.entry, p.stop, p.conf, story.length, rp?.outcome]);
  if (el.dataset.key === key) return;
  el.dataset.key = key;
  el.innerHTML = `
    <div class="pb-col">
      <h4>TODAY'S STORY</h4>
      <ol class="story">${story.map((l) => `<li>${l}</li>`).join('')}</ol>
      ${rp && rp.side ? `<div class="replay"><b>Opening-range breakout replay</b> — ${rp.side} ₹${rp.entry} at ${rp.entryTime}, stop ₹${rp.stop}, targets ₹${rp.t1} / ₹${rp.t2} → <span class="${rp.r > 0 ? 'up' : rp.r < 0 ? 'dn' : ''}">${rp.outcome} ${rp.r > 0 ? '+' : ''}${rp.r}R</span> (exit ₹${rp.exit} at ${rp.exitTime})</div>` : rp ? '<div class="replay">No opening-range breakout today — the stock stayed in its first-15-minute range.</div>' : ''}
    </div>
    <div class="pb-col">
      <h4>INTRADAY PLAN <span class="st ${STATE_CLS[p.state]}">${p.state}</span></h4>
      <div class="pl-setup ${p.side === 'BUY' ? 'up' : 'dn'}">${p.side} · ${p.setup}</div>
      <p class="pl-action">${p.action}</p>
      <div class="pl-grid mono">
        <span>ENTRY</span><b>₹${fmt(p.entry)}</b><span>STOP-LOSS</span><b class="dn">₹${fmt(p.stop)}</b>
        <span>TARGET 1</span><b class="up">₹${fmt(p.t1)}</b><span>TARGET 2</span><b class="up">₹${fmt(p.t2)}</b>
        <span>R:R</span><b>${p.rr} / ${p.rr2}</b><span>CONFIDENCE</span><b>${p.conf}%</b>
      </div>
      <div class="conf-bar"><i style="width:${p.conf}%"></i></div>
      <ul class="checks">${p.reasons.map((r) => `<li class="ok">✓ ${r}</li>`).join('')}${p.warnings.map((w) => `<li class="warn">⚠ ${w}</li>`).join('')}</ul>
      <div class="pl-foot"><button class="pill-btn" data-copy>COPY PLAN</button><small>Risk ₹${fmt(p.riskPerShare)}/share — to risk ₹500, trade ${Math.max(1, Math.floor(500 / p.riskPerShare))} shares.</small></div>
    </div>`;
  el.querySelector('[data-copy]').onclick = (e) => {
    navigator.clipboard?.writeText(planText(s.sym, { ...p, rr2: p.rr2 })).then(() => { e.target.textContent = 'COPIED ✓'; setTimeout(() => (e.target.textContent = 'COPY PLAN'), 1500); });
  };
}

function openSector(name) {
  const sec = sectors().find((x) => x.name === name); if (!sec) return;
  sheet = { type: 'sector', name };
  const up = sec.list.filter((s) => s.chg >= 0).length;
  openSheet(`
    <div class="sh-head"><div class="sh-title"><b>${name} <span class="${sec.avg >= 0 ? 'up' : 'dn'} mono">${pct(sec.avg)}</span></b>
      <small>${sec.list.length} STOCKS · <span class="up">▲ ${up}</span> <span class="dn">▼ ${sec.list.length - up}</span></small></div>
      <div class="sh-nav"><button class="icon-btn x" data-close>✕</button></div></div>
    <div class="segbar" style="height:6px;margin:14px 0 6px">${sec.list.map((x) => `<i style="background:${x.chg >= 0 ? 'var(--g)' : 'var(--r)'}"></i>`).join('')}</div>
    <div class="sec-list">${sec.list.map((s) => `<div class="row" data-sym="${s.sym}"><b>${logo(s.sym)}${s.sym}</b><span class="nm">${s.name}</span>
      <span class="mono ${s.chg >= 0 ? 'up' : 'dn'}">${pct(s.chg)}</span>
      <span class="st ${s.status === 'HERD' ? '' : s.side === 'bear' ? 'dn' : 'up'}" style="${s.status === 'HERD' ? 'color:var(--tx3)' : ''}">${statusLabel(s)}${s.status !== 'HERD' ? ` #${s.rank}` : ''}</span></div>`).join('')}</div>`);
  $('#sheetBody [data-close]').onclick = closeSheet;
  $$('#sheetBody .row').forEach((r) => (r.onclick = () => openStock(r.dataset.sym, sec.list.map((s) => s.sym))));
}

// ------------------------------------------------------------------ search
const SEARCH_PAGE = 30; // rows rendered per lazy-load batch
const search = $('#search'), q = $('#q');
let searchAll = [];   // full sorted list for the current query
let searchShown = 0;  // how many rows are currently in the DOM

function openSearch() {
  search.classList.remove('hidden');
  // Prevent the page behind from scrolling while the overlay is open
  document.body.style.overflow = 'hidden';
  q.value = '';
  runSearch();
  q.focus();
}
function closeSearch() {
  search.classList.add('hidden');
  document.body.style.overflow = '';
  searchAll = [];
  searchShown = 0;
}
$('#searchBtn').onclick = openSearch; $('#topSearch').onclick = openSearch; $('#qClose').onclick = closeSearch;
q.oninput = runSearch;
q.onkeydown = (e) => { if (e.key === 'Enter') { const f = $('#qRes .q-row'); if (f) { closeSearch(); openStock(f.dataset.sym); } } };

function renderSearchRows(rows) {
  return rows.map((s) => `<div class="q-row" data-sym="${s.sym}"><b>${logo(s.sym)}${s.sym}</b><span class="nm">${s.name} · ${s.sector}</span><span class="mono">${fmt(s.price)}</span><span class="mono ${s.chg >= 0 ? 'up' : 'dn'}">${pct(s.chg)}</span></div>`).join('');
}

function bindSearchRows(container) {
  $$('.q-row', container).forEach((r) => (r.onclick = () => { closeSearch(); openStock(r.dataset.sym); }));
}

function appendSearchBatch() {
  if (!S || searchShown >= searchAll.length) return;
  const batch = searchAll.slice(searchShown, searchShown + SEARCH_PAGE);
  const qRes = $('#qRes');
  const frag = document.createElement('div');
  frag.innerHTML = renderSearchRows(batch);
  while (frag.firstChild) {
    const node = frag.firstChild;
    qRes.appendChild(node);
  }
  bindSearchRows(qRes);
  searchShown += batch.length;
}

function runSearch() {
  if (!S) return;
  const v = q.value.trim().toUpperCase();
  // Sort by absolute % change — highest mover first, regardless of direction
  searchAll = S.stocks
    .filter((s) => !v || s.sym.includes(v) || s.name.toUpperCase().includes(v) || s.sector.toUpperCase().includes(v))
    .sort((a, b) => Math.abs(b.chg) - Math.abs(a.chg));
  searchShown = 0;
  $('#qRes').innerHTML = '';
  appendSearchBatch();
}

// Lazy-load more rows when the results area is scrolled near the bottom
$('#qRes').addEventListener('scroll', () => {
  const el = $('#qRes');
  if (el.scrollTop + el.clientHeight >= el.scrollHeight - 60) appendSearchBatch();
}, { passive: true });

// ------------------------------------------------------------------ sub pages
async function renderJournal(date) {
  const container = $('#journal');
  container.innerHTML = `<div class="subpage"><h1>System Trade Journal &amp; ML Training Data</h1><p class="lead">Every signal and plan generated by OrderUnlock, stored daily on the server for performance review and self-learning analysis.</p><div class="card">Loading journal...</div></div>`;
  try {
    const res = await fetch(`/api/journal${date ? `?date=${date}` : ''}`);
    const data = await res.json();
    const day = data.day || {};
    const outcomes = day.outcomes || {};
    const signals = day.signals || [];
    const plans = day.plans || [];
    const stats = data.stats || {};
    const bySetup = day.performanceBySetup || {};

    container.innerHTML = `<div class="subpage">
      <h1>System Trade Journal &amp; ML Training Data</h1>
      <p class="lead">Every signal and plan generated by OrderUnlock, stored daily on the server. This dataset feeds self-learning analysis to identify setup mistakes and market condition patterns.</p>

      <!-- Date selector & Export -->
      <div class="card" style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px;">
        <div style="display:flex; align-items:center; gap:8px;">
          <label><b>Select Date:</b></label>
          <select id="jDateSel" style="padding:4px 8px; background:var(--panel2); color:var(--tx); border:1px solid var(--line); border-radius:4px;">
            ${(data.days || [data.date]).map(d => `<option value="${d}" ${d === data.date ? 'selected' : ''}>${d}</option>`).join('')}
          </select>
        </div>
        <div>
          <a class="btn" href="/api/journal/export" target="_blank" style="text-decoration:none; display:inline-flex; align-items:center; gap:6px;">📥 Export ML Training Dataset (JSON)</a>
        </div>
      </div>

      <!-- Summary Cards -->
      <div style="display:grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap:12px; margin-bottom:16px;">
        <div class="card" style="margin:0;">
          <small style="color:var(--tx3)">DATE</small>
          <h2 style="margin:4px 0 0 0">${data.date}</h2>
        </div>
        <div class="card" style="margin:0;">
          <small style="color:var(--tx3)">TOTAL SIGNALS GENERATED</small>
          <h2 style="margin:4px 0 0 0">${outcomes.totalSignals || signals.length}</h2>
        </div>
        <div class="card" style="margin:0;">
          <small style="color:var(--tx3)">CLOSED TRADES</small>
          <h2 style="margin:4px 0 0 0">${outcomes.closed || 0} <small style="font-size:12px; color:var(--tx3)">(${outcomes.wins || 0}W / ${outcomes.losses || 0}L)</small></h2>
        </div>
        <div class="card" style="margin:0;">
          <small style="color:var(--tx3)">WIN RATE</small>
          <h2 style="margin:4px 0 0 0; color:${(outcomes.winRate || 0) >= 50 ? 'var(--g)' : 'var(--r)'}">${outcomes.winRate || 0}%</h2>
        </div>
        <div class="card" style="margin:0;">
          <small style="color:var(--tx3)">TOTAL R MULTIPLE</small>
          <h2 style="margin:4px 0 0 0; color:${(outcomes.totalR || 0) >= 0 ? 'var(--g)' : 'var(--r)'}">${(outcomes.totalR || 0) >= 0 ? '+' : ''}${outcomes.totalR || 0}R</h2>
        </div>
      </div>

      <!-- Performance by Setup -->
      <div class="card">
        <h3>Performance by Setup Type (Self-Learning Breakdown)</h3>
        <p style="font-size:11px; color:var(--tx3); margin-top:2px;">Tracks which setups generated profit and which incurred losses today, enabling the system to learn pattern failures.</p>
        ${Object.keys(bySetup).length === 0 ? '<p style="color:var(--tx3); padding:12px 0;">No closed trades recorded for this date yet.</p>' : `
        <table class="j" style="margin-top:8px;">
          <tr><th>Setup</th><th>Trades</th><th>Wins</th><th>Losses</th><th>Win Rate</th><th>Total R</th><th>Avg R</th></tr>
          ${Object.entries(bySetup).map(([setup, v]) => `
            <tr>
              <td><b>${setup}</b></td>
              <td class="n">${v.count}</td>
              <td class="n up">${v.wins}</td>
              <td class="n dn">${v.losses}</td>
              <td class="n">${v.winRate}%</td>
              <td class="n ${v.totalR >= 0 ? 'up' : 'dn'}">${v.totalR >= 0 ? '+' : ''}${v.totalR}R</td>
              <td class="n ${v.avgR >= 0 ? 'up' : 'dn'}">${v.avgR >= 0 ? '+' : ''}${v.avgR}R</td>
            </tr>
          `).join('')}
        </table>`}
      </div>

      <!-- Signals Log Today -->
      <div class="card">
        <h3>All Signals Generated Today (${signals.length})</h3>
        <p style="font-size:11px; color:var(--tx3); margin-top:2px;">Every plan trigger captured intraday with its exact market context, entry, stop, targets, and final outcome.</p>
        ${signals.length === 0 ? '<p style="color:var(--tx3); padding:12px 0;">No signals triggered yet today.</p>' : `
        <div style="max-height:400px; overflow-y:auto; margin-top:8px;">
          <table class="j">
            <tr><th>Time</th><th>Stock</th><th>Setup</th><th>Side</th><th>Conf</th><th>Entry</th><th>Stop</th><th>Target 1</th><th>Status</th><th>Outcome R</th></tr>
            ${signals.map(s => `
              <tr>
                <td style="font-size:10px; color:var(--tx3);">${s.context?.generatedAt || '—'}</td>
                <td><b>${logo(s.sym)}${s.sym}</b><br><small style="color:var(--tx3)">${s.sector}</small></td>
                <td>${s.setup}</td>
                <td><span class="badge ${s.side === 'BUY' ? 'g' : 'r'}">${s.side}</span></td>
                <td class="n">${s.confidence}%</td>
                <td class="n">₹${fmt(s.entry)}</td>
                <td class="n">₹${fmt(s.stop)}</td>
                <td class="n">₹${fmt(s.t1)}</td>
                <td><span class="st ${s.outcome?.status === 'T1' || s.outcome?.status === 'T2' ? 'up' : s.outcome?.status === 'SL' ? 'dn' : ''}">${s.outcome?.status || 'OPEN'}</span></td>
                <td class="n ${(s.outcome?.r || 0) > 0 ? 'up' : (s.outcome?.r || 0) < 0 ? 'dn' : ''}">${(s.outcome?.r || 0) > 0 ? '+' : ''}${s.outcome?.r || 0}R</td>
              </tr>
            `).join('')}
          </table>
        </div>`}
      </div>

      <!-- Plans Snapshot History -->
      <div class="card">
        <h3>Triggered Plans Snapshots (${plans.length})</h3>
        <p style="font-size:11px; color:var(--tx3); margin-top:2px;">Periodic snapshots of trade plans when they reached TRIGGERED state, capturing market structure, VWAP distance, OI buildup, and conviction score.</p>
        ${plans.length === 0 ? '<p style="color:var(--tx3); padding:12px 0;">No plan snapshots recorded yet today.</p>' : `
        <div style="max-height:300px; overflow-y:auto; margin-top:8px;">
          <table class="j">
            <tr><th>Time</th><th>Stock</th><th>Setup</th><th>Score</th><th>Δ VWAP</th><th>OI Buildup</th><th>R:R</th><th>Action</th></tr>
            ${plans.map(p => `
              <tr>
                <td style="font-size:10px; color:var(--tx3);">${p.generatedAt}</td>
                <td><b>${logo(p.sym)}${p.sym}</b></td>
                <td>${p.setup}</td>
                <td class="n ${p.stockContext?.score >= 0 ? 'up' : 'dn'}">${p.stockContext?.score > 0 ? '+' : ''}${p.stockContext?.score || 0}</td>
                <td class="n ${p.stockContext?.dvwap >= 0 ? 'up' : 'dn'}">${pct(p.stockContext?.dvwap || 0)}</td>
                <td style="font-size:10px;">${p.stockContext?.buildup || '—'}</td>
                <td class="n">${p.rr}</td>
                <td style="font-size:11px; color:var(--tx2); max-width:250px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${p.action}</td>
              </tr>
            `).join('')}
          </table>
        </div>`}
      </div>

      <!-- Running Stats (All Days) -->
      ${stats.days ? `
      <div class="card">
        <h3>Multi-Day Learning Stats (${stats.days} recorded days)</h3>
        <div style="display:grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap:10px; margin-top:8px;">
          <div><small style="color:var(--tx3)">TOTAL TRADES</small><div style="font-size:18px; font-weight:700">${stats.totalSignals}</div></div>
          <div><small style="color:var(--tx3)">CUMULATIVE R</small><div style="font-size:18px; font-weight:700; color:${stats.totalR >= 0 ? 'var(--g)' : 'var(--r)'}">${stats.totalR >= 0 ? '+' : ''}${stats.totalR}R</div></div>
          <div><small style="color:var(--tx3)">OVERALL WIN RATE</small><div style="font-size:18px; font-weight:700">${stats.winRate}%</div></div>
          <div><small style="color:var(--tx3)">AVG R / DAY</small><div style="font-size:18px; font-weight:700">${stats.avgR}R</div></div>
        </div>
      </div>` : ''}

    </div>`;

    $('#jDateSel').onchange = (e) => renderJournal(e.target.value);
  } catch (err) {
    container.innerHTML = `<div class="subpage"><h1>Trading Journal</h1><div class="card">Failed to load journal: ${err.message}</div></div>`;
  }
}

function renderLearn() {
  const items = [
    ['Order Block (OB)', 'The last opposite-colour candle before an impulsive move that breaks market structure. Bullish OB = last red candle before a rally that closes above a swing high; bearish OB = last green candle before a drop below a swing low. Price often revisits these zones.'],
    ['Break of Structure (BOS)', 'A close beyond the most recent fractal swing high (bullish) or swing low (bearish). The direction of the latest BOS is the stock\'s structure.'],
    ['Mitigation', 'An order block is mitigated (invalidated) once a candle closes through it. Only unmitigated blocks are used for the active zone Z.'],
    ['Z / S1–S3 / R1–R3', 'Z is the active order block edge. S levels are swing lows / supports below price, R levels are swing highs / resistances above. All are derived from 5-minute candles over the last 5 sessions.'],
    ['Fair Value Gap (FVG)', 'A three-candle imbalance where candle 1 and candle 3 do not overlap. Unfilled gaps are shaded faintly on the chart.'],
    ['VWAP & Δ VWAP', 'Volume-weighted average price for today (blue dashed line). Δ VWAP is the distance of price from VWAP in %.'],
    ['Conviction score', 'A −100…+100 blend of day change, distance from VWAP, EMA-20 slope, EMA 20/50 trend, last BOS direction, proximity to a live order block, scaled by relative volume.'],
    ['TOP · CONTENDER · HERD', 'Stocks are ranked per side by conviction. #1 is the TOP setup, ranks 2–20 are contenders shown as tiles, everyone else is herd.'],
    ['R:R', 'Reward-to-risk: distance from price to the first target at least 1 ATR away, divided by distance to the stop just beyond the order block.'],
    ['Flow', 'Every stock\'s % change from previous close through the session. Green lines finish up, red finish down; blue lines are NIFTY and BANKNIFTY. Click any line to isolate it.'],
    ['Trade plan & states', 'Each stock gets one intraday plan: opening-range breakout (ORB), order-block pullback, or VWAP pullback. WAIT = price not at entry yet · ARMED = close to entry · TRIGGERED = at the entry zone · INVALID = stop already broken · EXPIRED = after 14:30, no new trades.'],
    ['Confidence', 'How many independent checks agree with the plan: side of VWAP, market structure, day direction, volume, futures OI build-up, conviction and sector direction. 100% means all seven agree. It is agreement, not probability of profit.'],
    ['Opening range (ORB)', 'High and low of the first 15 minutes (09:15–09:30). A 5-min close above the high is a long breakout, below the low a short breakout. The other side of the range is the natural stop.'],
    ['Session timing', 'Prime time 09:30–11:00 has the cleanest moves. 11:00–13:30 is a lull with fake moves. No new trades after 14:30; intraday positions are squared off at 15:15.'],
    ['Replay & scorecard', 'The Signals page replays today\'s ORB rule on every stock and records live signals with their real outcome — use it to see how often a rule actually works before trusting it.'],
    ['Tiles', 'Volume-by-price profile: green bars from the left are up-candle volume, red bars from the right are down-candle volume. Dashed line = live price, shaded band = active OB.'],
  ];
  $('#learn').innerHTML = `<div class="subpage"><h1>Learn</h1><p class="lead">How OrderUnlock reads the market.</p><div id="arts"></div>${items.map(([h, p]) => `<div class="card"><h3>${h}</h3><p>${p}</p></div>`).join('')}</div>`;
  import('/pages/learn-articles.js').then(({ ARTICLES }) => {
    const box = $('#arts'); if (!box) return;
    box.innerHTML = `<div class="arts">${Object.entries(ARTICLES).map(([id, [t, d]]) => `<button class="card" data-art="${id}"><b>${t}</b><small>${d}</small></button>`).join('')}</div>`;
    $$('[data-art]', box).forEach((x) => (x.onclick = () => go(`/learn/${x.dataset.art}`)));
  });
}

// ------------------------------------------------------------------ signals & plans page
const PHASE_BAR = [['09:00', 'Pre-open', 15], ['09:15', 'Opening range', 15], ['09:30', 'Prime time', 90], ['11:00', 'Midday lull', 150], ['13:30', 'Afternoon trend', 60], ['14:30', 'No new trades', 45], ['15:15', 'Square-off', 15]];
let sigTimer = null, sigFilter = 'ready';
async function renderSignals() {
  clearTimeout(sigTimer);
  if ($('#signals').classList.contains('hidden')) return;
  const d = await fetch('/api/signals').then((r) => r.json()).catch(() => null);
  if (!d) return;
  const ses = d.session, sm = d.summary, rs = d.replaySummary;
  const nowMin = ses.min;
  const rows = d.plans.filter((p) => sigFilter === 'all' || (sigFilter === 'ready' ? ['TRIGGERED', 'ARMED'].includes(p.state) : sigFilter === 'wait' ? p.state === 'WAIT' : true))
    .sort((a, b) => (a.state === 'TRIGGERED' ? -1 : 0) - (b.state === 'TRIGGERED' ? -1 : 0) || b.conf - a.conf || Math.abs(b.score) - Math.abs(a.score));
  const pct2 = (m) => ((m - 540) / 390) * 100;
  $('#signals').innerHTML = `<div class="subpage">
    <h1>Signals &amp; Plans</h1>
    <p class="lead">Rule-based intraday setups for all ${d.plans.length} stocks, plus an honest record of how they actually played out. These are conditions with defined risk, not predictions.</p>
    <div class="card phase-card">
      <div class="phase-h"><b>${ses.label}</b><span>${ses.tip}</span></div>
      <div class="timeline">${PHASE_BAR.map(([t, l, w]) => `<div style="flex:${w}" class="${l === ses.label ? 'on' : ''}"><small>${t}</small><span>${l}</span></div>`).join('')}
        ${nowMin >= 540 && nowMin <= 930 ? `<i class="now" style="left:${pct2(nowMin)}%"></i>` : ''}</div>
    </div>
    <div class="score-row">
      <div class="card"><h3>Live signals today</h3><div class="big">${sm.total}</div><p>${sm.closed} closed · ${sm.open} open · ${sm.winRate == null ? 'no results yet' : `${sm.winRate}% winners`} · total ${sm.totalR >= 0 ? '+' : ''}${sm.totalR}R</p></div>
      <div class="card"><h3>Opening-range breakout replay</h3><div class="big ${rs.totalR >= 0 ? 'up' : 'dn'}">${rs.totalR >= 0 ? '+' : ''}${rs.totalR}R</div><p>${rs.trades} breakouts · ${rs.wins} won · ${rs.losses} lost · ${rs.winRate ?? '—'}% win rate · avg ${rs.avgR}R per trade</p></div>
      <div class="card"><h3>What is "R"?</h3><p>R = the amount you risk on one trade (entry to stop-loss). −1R is a normal loss. A +2R winner pays for two losers, so you can be profitable while winning fewer than half your trades.</p></div>
    </div>
    <div class="card">
      <div class="tabs-mini">${[['ready', 'Ready now'], ['wait', 'Waiting'], ['all', 'All']].map(([k, l]) => `<button data-f="${k}" class="${sigFilter === k ? 'on' : ''}">${l}</button>`).join('')}</div>
      <table class="j sig"><tr><th>Stock</th><th>Setup</th><th>State</th><th>LTP</th><th>Entry</th><th>Stop</th><th>Target 1</th><th>R:R</th><th>Conf</th></tr>
      ${rows.slice(0, 60).map((p) => `<tr data-sym="${p.sym}"><td><b>${logo(p.sym)}${p.sym}</b><small>${p.sector}</small></td><td class="${p.side === 'BUY' ? 'up' : 'dn'}">${p.side} · ${p.setup.replace(/ (LONG|SHORT)$/, '')}</td><td><span class="st ${STATE_CLS[p.state]}">${p.state}</span></td>
        <td class="n">${fmt(p.price)}</td><td class="n">${fmt(p.entry)}</td><td class="n dn">${fmt(p.stop)}</td><td class="n up">${fmt(p.t1)}</td><td class="n">${p.rr}</td><td class="n"><span class="conf-mini"><i style="width:${p.conf}%"></i></span>${p.conf}%</td></tr>`).join('') || `<tr><td colspan="9" class="muted" style="padding:18px">${ses.canEnter ? 'Nothing is at its entry right now. Patience is part of the strategy.' : `No entries during "${ses.label}". Switch to "All" to study the plans.`}</td></tr>`}
      </table>
    </div>
    <div class="card"><h3>Today's opening-range breakout replay</h3>
      <p class="muted-p">Every stock that closed a 5-min candle outside its 09:15–09:30 range before 14:30, taken mechanically: stop at the other side of the range, half booked at 1.5R, rest at 3R or 15:15. If a candle touched both stop and target, it counts as a loss.</p>
      <table class="j sig"><tr><th>Stock</th><th>Side</th><th>Entry</th><th>Range</th><th>Stop</th><th>Exit</th><th>Outcome</th><th>R</th></tr>
      ${d.replay.map((x) => `<tr data-sym="${x.sym}"><td><b>${logo(x.sym)}${x.sym}</b><small>${x.sector}</small></td><td class="${x.side === 'BUY' ? 'up' : 'dn'}">${x.side}</td><td class="n">₹${fmt(x.entry)} <small>${x.entryTime}</small></td><td class="n">${fmt(x.orL)} – ${fmt(x.orH)}</td><td class="n">${fmt(x.stop)}</td><td class="n">₹${fmt(x.exit)} <small>${x.exitTime}</small></td><td>${x.outcome}</td><td class="n ${x.r > 0 ? 'up' : x.r < 0 ? 'dn' : ''}">${x.r > 0 ? '+' : ''}${x.r}</td></tr>`).join('')}
      </table></div>
    ${d.list.length ? `<div class="card"><h3>Signals recorded live today</h3><table class="j sig"><tr><th>Time</th><th>Stock</th><th>Setup</th><th>Entry</th><th>Stop</th><th>T1</th><th>Status</th><th>R</th></tr>
      ${d.list.slice().reverse().map((x) => `<tr data-sym="${x.sym}"><td class="n">${istTime(x.at / 1000)}</td><td><b>${logo(x.sym)}${x.sym}</b></td><td class="${x.side === 'BUY' ? 'up' : 'dn'}">${x.setup}</td><td class="n">${fmt(x.entry)}</td><td class="n">${fmt(x.stop)}</td><td class="n">${fmt(x.t1)}</td><td>${x.status}</td><td class="n ${x.r > 0 ? 'up' : x.r < 0 ? 'dn' : ''}">${x.r}</td></tr>`).join('')}</table></div>` : ''}
    <p class="muted-p">Educational tool, not investment advice. Past results of a rule do not guarantee future results.</p>
  </div>`;
  $$('#signals [data-f]').forEach((b) => (b.onclick = () => { sigFilter = b.dataset.f; renderSignals(); }));
  $$('#signals tr[data-sym]').forEach((tr) => (tr.onclick = () => openStock(tr.dataset.sym)));
  sigTimer = setTimeout(renderSignals, 5000);
}

function renderSettings() {
  $('#settings').innerHTML = `<div class="subpage"><h1>Settings</h1><p class="lead">Everything is free and unlocked. Preferences stay in this browser.</p>
    <div class="card"><h3>Theme</h3><p><button class="pill-btn" data-t="dark">Dark</button> <button class="pill-btn" data-t="light">Light</button></p></div>
    <div class="card"><h3>Data</h3><p>Prices: Yahoo Finance public NSE feed, polled about once a second for ${S?.counts.total ?? '—'} F&amp;O stocks. Structure: 5-minute candles, last 5 sessions, refreshed continuously.</p></div>
    <div class="card"><h3>Futures OI · Angel One</h3><p id="oiStatus">Checking…</p></div>
    <div class="card"><h3>Live order feed</h3><p id="feedStatus">Checking…</p></div>
    <div class="card"><h3>Shortcuts</h3><p><b>/</b> search · <b>←/→</b> previous / next stock in a modal · <b>Esc</b> close</p></div></div>`;
  $$('[data-t]').forEach((b) => (b.onclick = () => setTheme(b.dataset.t)));
  const f = S?.feed, FEED = { live: '<b class="up">Connected.</b> Order flow, live option chains and the OI timeline are being recorded.', off: S?.oi.configured ? 'Off. It connects by itself from 08:55 to 15:45 on trading days.' : 'Off. It needs Angel One credentials in <code>.env</code>.', 'login failed': '<b class="dn">Login failed three times.</b> Check the credentials, then restart the app.' };
  $('#feedStatus').innerHTML = f ? FEED[f.state] || 'Connecting…' : 'Starting…';
  fetch('/api/oi/status').then((r) => r.json()).then((o) => {
    const age = o.oldestSec != null ? ` · oldest reading ${Math.round(o.oldestSec / 60)} min old` : '';
    $('#oiStatus').innerHTML = o.loggedIn
      ? `<b class="up">Live</b> — signed in${o.user ? ` as ${o.user}` : ''}. OI for ${o.withOI}/${o.contracts} stock futures is fetched live from Angel One SmartAPI. <a href="/auth/angel/logout">Disconnect</a>`
      : `<b>Off</b> — OI for ${o.withOI}/${o.contracts} stock futures${age}.<br>` +
        (o.configured ? `<a class="btn" style="display:inline-block;margin-top:10px;text-decoration:none" href="/auth/angel/login">Connect Angel One</a>`
          : `Put <code>ANGEL_API_KEY</code>, <code>ANGEL_CLIENT_CODE</code>, <code>ANGEL_PASSWORD</code> and <code>ANGEL_TOTP_SECRET</code> in <code>.env</code> and restart.`);
  }).catch(() => {});
}

// ------------------------------------------------------------------ loops
let ft = 0;
function animate(t) {
  if (!$('#home').classList.contains('hidden') && S && !wide.matches) {
    const nb = S.stocks.filter((s) => s.side === 'bull' && s.status !== 'HERD').length;
    const nr = S.stocks.filter((s) => s.side === 'bear' && s.status !== 'HERD').length;
    if (t - ft > 33) { drawFunnel($('#funnelBull'), nb, '--g', t); drawFunnel($('#funnelBear'), nr, '--r', t); ft = t; }
  }
  requestAnimationFrame(animate);
}
requestAnimationFrame(animate);
addEventListener('resize', () => renderAll(true));
initPipeline({ getS: () => S, getFlow: () => FLOW, bySym, getStock, openStock: (sym, list) => openStock(sym, list), openSector: (n) => openSector(n), watch: () => watch.list });
applyMode();
connect();
route();
