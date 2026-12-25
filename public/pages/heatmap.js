// Heatmap with a time slider: drag back through the session to replay the whole market.
import { page, pct, esc, api, fmt } from './ui.js';
import { istTime, drawFlow } from '../charts.js';
export async function render(el, { app }) {
  el.innerHTML = page('Heatmap &amp; session replay', 'Every F&amp;O stock by sector. Drag the slider to see the market at any time of the session.', '<div class="card"><div class="replay-bar"><button class="pill-btn" id="hp">PLAY</button><input type="range" id="hr" min="0" max="100" value="100" aria-label="Session time"><b id="ht" class="mono"></b></div><div class="tabs-mini"><button data-v="map" class="on">Heatmap</button><button data-v="flow">Flow lines</button></div><label class="chk"><input type="checkbox" id="hz" checked> Size by market value</label><p class="muted-p" id="hb"></p></div><div id="hm" class="heat"></div><div class="card hidden" id="hf"><canvas></canvas><p class="muted-p">Every stock’s change from the previous close. Stocks on your watchlist glow gold.</p></div>');
  const $ = (s) => el.querySelector(s), sl = $('#hr'), cap = (await api('mcap').catch(() => ({ v: {} }))).v; let timer = null, view = 'map';
  el.querySelectorAll('[data-v]').forEach((b) => (b.onclick = () => { view = b.dataset.v; el.querySelectorAll('[data-v]').forEach((x) => x.classList.toggle('on', x === b)); $('#hm').classList.toggle('hidden', view !== 'map'); $('#hf').classList.toggle('hidden', view === 'map'); $('.chk').classList.toggle('hidden', view !== 'map'); draw(); }));
  const size = (s) => (!$('#hz').checked || !cap[s] ? '' : `;--z:${Math.max(0.8, Math.min(2.6, (cap[s] / 60000) ** 0.28)).toFixed(2)}`);
  const draw = () => {
    const S = app.S(), F = app.FLOW(); if (!S) return; const live = +sl.value === 100, ts = Object.values(F).flatMap((f) => [f.t[0], f.t.at(-1)]).filter(Boolean), a = Math.min(...ts), b = Math.max(...ts), t = a + ((b - a) * sl.value) / 100;
    const at = (s) => { if (live) return s.chg; const f = F[s.sym]; if (!f?.t.length) return null; let i = f.t.findIndex((x) => x > t); if (i < 0) i = f.t.length; return i ? f.p[i - 1] : null; };
    const m = new Map(); for (const s of S.stocks) { const v = at(s); if (v == null) continue; if (!m.has(s.sector)) m.set(s.sector, []); m.get(s.sector).push([s.sym, v]); }
    const sec = [...m].map(([n, l]) => [n, l.sort((x, y) => y[1] - x[1]), l.reduce((x, y) => x + y[1], 0) / l.length]).sort((x, y) => y[2] - x[2]), all = sec.flatMap((x) => x[1]), up = all.filter((x) => x[1] > 0).length;
    $('#ht').textContent = live ? 'Latest' : istTime(t); $('#hb').textContent = `${up} up · ${all.length - up} down or flat`;
    if (view === 'flow') { const cut = {}; for (const [s, f] of Object.entries(F)) { let i = live ? f.t.length : f.t.findIndex((x) => x > t); if (i < 0) i = f.t.length; if (i) cut[s] = { t: f.t.slice(0, i), p: f.p.slice(0, i) }; } const rk = all.slice().sort((x, y) => y[1] - x[1]), st = rk.map(([s, v], i) => ({ sym: s, side: v >= 0 ? 'bull' : 'bear', rank: v >= 0 ? i + 1 : rk.length - i, status: '' })); drawFlow($('#hf canvas'), cut, st, { watch: app.watch.list, indices: live ? S.indices : {} }); return; }
    $('#hm').innerHTML = sec.map(([n, l, avg]) => `<div class="card"><h3>${esc(n)} <span class="mono ${avg >= 0 ? 'up' : 'dn'}">${pct(avg)}</span></h3><div class="cells">${l.map(([s, v]) => `<button data-sym="${esc(s)}" style="--i:${Math.min(78, 10 + Math.abs(v) * 20)}%;--k:var(${v >= 0 ? '--g' : '--r'})${size(s)}"${cap[s] ? ` title="Market value ₹${fmt(cap[s], 0)} crore"` : ''}><b>${esc(s)}</b>${pct(v)}</button>`).join('')}</div></div>`).join('');
  };
  $('#hm').onclick = (e) => { const b = e.target.closest('[data-sym]'); if (b) app.openStock(b.dataset.sym); };
  sl.oninput = draw; $('#hz').onchange = draw;
  const stop = () => { clearInterval(timer); timer = null; if ($('#hp')) $('#hp').textContent = 'PLAY'; };
  $('#hp').onclick = () => { if (timer) return stop(); if (+sl.value >= 100) sl.value = 0; $('#hp').textContent = 'PAUSE'; timer = setInterval(() => { if (!el.isConnected || el.classList.contains('hidden')) return stop(); sl.value = +sl.value + 1; draw(); if (+sl.value >= 100) stop(); }, 150); };
  draw(); return () => { if (!timer && +sl.value === 100) draw(); };
}
