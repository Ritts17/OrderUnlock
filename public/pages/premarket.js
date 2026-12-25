// Pre-market: one map of the levels that matter, plus the 09:00-09:08 auction.
import { page, api, fmt, pct, cls, signed, stat, date, esc, sym, bindRows, inr } from './ui.js';
export async function render(el, { app }) {
  el.innerHTML = page('Pre-market', 'What to know before 09:15: levels, global cues, institutional flows and opening gaps.', '<div id="pm"><p class="empty">Loading…</p></div>');
  const safe = (p) => api(p).catch(() => null), box = el.querySelector('#pm');
  const draw = async () => {
    const [n, b, on, ob, g, f, pre, part] = await Promise.all(['pivots/NIFTY', 'pivots/BANKNIFTY', 'options/NIFTY', 'options/BANKNIFTY', 'global', 'flows', 'premarket', 'participants'].map(safe)); if (!el.isConnected) return;
    const day = f?.[0]?.day, fl = (w) => f?.find((r) => r.day === day && r.who === w), rows = (pre?.rows || []).slice().sort((x, y) => y.chg - x.chg), fresh = pre?.at || '', last = part?.at(-1), fii = last?.FII, long = fii ? (100 * fii[0]) / (fii[0] + fii[1]) : null, up = rows.filter((r) => r.chg > 0).length;
    const gaps = (l) => `<table class="j sig"><tr><th>Stock</th><th>Opening price</th><th>Gap</th></tr>${l.map((r) => `<tr data-sym="${esc(r.sym)}">${sym(r.sym)}<td class="n">${fmt(r.iep)}</td><td class="n ${cls(r.chg)}">${pct(r.chg)}</td></tr>`).join('')}</table>`;
    box.innerHTML = `<div class="grid4">${stat('FII / FPI, CASH', fl('FII') ? `${inr(fl('FII').net)} Cr` : '—', day ? date(day) : 'Not loaded', cls(fl('FII')?.net))}${stat('DII, CASH', fl('DII') ? `${inr(fl('DII').net)} Cr` : '—', day ? date(day) : '', cls(fl('DII')?.net))}${stat('FII INDEX FUTURES', long == null ? '—' : `${fmt(long, 0)}% long`, last ? `${fmt(100 - long, 0)}% short · ${date(last.day)}` : 'Not loaded')}${stat('OPENING AUCTION', rows.length ? `${up} up, ${rows.length - up} down` : '—', esc(fresh))}</div>
      <div class="two">${map('NIFTY', n, on)}${map('BANKNIFTY', b, ob)}</div>
      <div class="card"><h3>Global cues</h3>${g?.length ? `<div class="chipsrow">${g.map((x) => `<span class="gcue"><small>${esc(x.name)}</small><b class="mono">${fmt(x.price)}</b><em class="mono ${cls(x.chg)}">${pct(x.chg)}</em></span>`).join('')}</div>` : '<p class="empty">Global prices did not load.</p>'}<p class="muted-p">GIFT Nifty is not on any free feed the app uses.</p></div>
      ${rows.length ? `<div class="two"><div class="card"><h3>Biggest gaps up</h3>${gaps(rows.slice(0, 8))}</div><div class="card"><h3>Biggest gaps down</h3>${gaps(rows.slice(-8).reverse())}</div></div>` : ''}<p class="muted-p">Gaps come from NSE’s 09:00–09:08 auction (${esc(fresh) || 'not published yet'}). Before 09:00 they show the previous session.</p>`;
    bindRows(box, app);
  };
  await draw(); let k = 0; return () => { if (++k % 12 === 0) draw().catch(() => {}); };
}
// Vertical ladder: pivots, option walls, max pain and the range option prices imply.
function map(name, p, o) {
  if (!p) return `<div class="card"><h3>${name} level map</h3><p class="empty">Levels are still loading.</p></div>`;
  const s = o?.summary, m = o?.smile, c = p.bar.c, L = [['R2', p.classic.r2, ''], ['R1', p.classic.r1, ''], ['Pivot', p.classic.p, 'k'], ['S1', p.classic.s1, ''], ['S2', p.classic.s2, ''], ['Previous high', p.bar.h, ''], ['Previous low', p.bar.l, ''], ['Close', c, 'c']];
  if (s) { if (s.maxPain) L.push(['Max pain', s.maxPain, 'k']); if (s.resistance) L.push(['Highest call OI', s.resistance, 'dn']); if (s.support) L.push(['Highest put OI', s.support, 'up']); } if (m?.move) L.push(['Expected high', c + m.move, 'x'], ['Expected low', c - m.move, 'x']);
  L.sort((a, b) => b[1] - a[1]);
  return `<div class="card"><h3>${name} level map</h3><p class="muted-p">After ${date(p.day)}${m?.move ? ` · option prices imply ±${fmt((m.move / c) * 100, 2)}% by ${date(o.expiry)}` : ''}</p><table class="j lvl">${L.map(([t, v, k]) => `<tr class="${k === 'c' ? 'atm' : ''}"><td class="${k === 'up' || k === 'dn' ? k : ''}">${k === 'c' || k === 'k' ? `<b>${t}</b>` : t}</td><td class="n">${fmt(v)}</td><td class="n ${cls(v - c)}">${k === 'c' ? '' : `${signed((v / c - 1) * 100)}%`}</td></tr>`).join('')}</table></div>`;
}
