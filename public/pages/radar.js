import { page, api, fmt, signed, cls, sym, bindRows, chips, date, today, esc } from './ui.js';
import { istTime } from '../charts.js';
const K = { EARLY: 'Early move', BREAKOUT: 'Day-range breakout', SURGE: 'Volume surge' };
export async function render(el, { app }) {
  let f = 'all';
  el.innerHTML = page('Momentum radar', 'Unusual moves flagged on finished 5-minute candles, with how far each went afterwards.', '<div id="rb"></div><div class="card"><h3>What the flags mean</h3><p><b>Early move:</b> at least 0.6% in 15 minutes on above-normal volume. <b>Day-range breakout:</b> a close outside the day’s range so far on twice the usual volume. <b>Volume surge:</b> three times the usual volume for that time of day.</p></div>');
  const draw = async () => {
    const all = await api('radar'), rows = all.filter((r) => f === 'all' || r.kind === f), box = el.querySelector('#rb'), day = all[0]?.day;
    box.innerHTML = `${chips([['all', `All ${all.length}`], ...Object.entries(K).map(([k, l]) => [k, `${l} ${all.filter((r) => r.kind === k).length}`])], f)}<div class="card">${rows.length ? `${day !== today() ? `<p class="muted-p">Last session with flags: ${date(day)}</p>` : ''}<div class="scroll"><table class="j sig"><tr><th>Stock</th><th>Flag</th><th>Seen</th><th>Price then</th><th>Price now</th><th>Now, since flag</th><th>Best since</th><th>Outcome</th></tr>${rows.map((r) => { const now = app.bySym.get(r.sym)?.price, best = (r.best / r.price - 1) * 100, mv = now ? (now / r.price - 1) * 100 : null, d = r.dir === 'UP' ? 1 : -1, out = mv == null ? ['—', ''] : mv * d <= 0 ? ['Faded', 'dn'] : mv * d >= Math.abs(best) * 0.5 ? ['Holding', 'up'] : ['Gave back half', 'warn']; return `<tr data-sym="${esc(r.sym)}">${sym(r.sym)}<td class="${r.dir === 'UP' ? 'up' : 'dn'}">${r.dir === 'UP' ? '▲' : '▼'} ${K[r.kind]}</td><td class="n">${istTime(r.first_at)}</td><td class="n">${fmt(r.price)}</td><td class="n">${fmt(now)}</td><td class="n ${cls(mv)}">${mv == null ? '—' : `${signed(mv)}%`}</td><td class="n ${cls(best)}">${signed(best)}%</td><td class="${out[1]}">${out[0]}</td></tr>`; }).join('')}</table></div>` : '<p class="empty">Nothing flagged yet. The radar runs from about 09:35 on trading days.</p>'}</div>`;
    box.querySelectorAll('[data-tab]').forEach((b) => (b.onclick = () => { f = b.dataset.tab; draw(); })); bindRows(box, app);
  };
  await draw(); return () => draw().catch(() => {});
}
