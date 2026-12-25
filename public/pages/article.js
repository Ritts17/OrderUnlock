import { page, esc } from './ui.js';
import { ARTICLES, TESTED } from './learn-articles.js';
export async function render(el, { sub, app }) {
  const a = ARTICLES[sub]; if (!a) return app.go('/learn', true);
  const table = `<div class="scroll"><table class="j"><tr><th>Rule</th><th>Trades</th><th>Win rate</th><th>Average after costs</th></tr>${TESTED.map((r) => `<tr><td>${esc(r[0])}</td><td class="n">${r[1]}</td><td class="n">${r[2]}</td><td class="n ${r[3][0] === '+' ? 'up' : 'dn'}">${r[3]}</td></tr>`).join('')}</table></div>`;
  el.innerHTML = page(esc(a[0]), esc(a[1]), `<div class="card prose">${a[2].map((p) => (p === 'TABLE' ? table : `<p>${esc(p)}</p>`)).join('')}</div><p><button class="pill-btn" data-back>ALL ARTICLES</button></p>`);
  el.querySelector('[data-back]').onclick = () => app.go('/learn');
}
