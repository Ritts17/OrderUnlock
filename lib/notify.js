// Optional Telegram messages for the daily pick. Off unless both values are in .env:
//   TELEGRAM_BOT_TOKEN  from @BotFather      TELEGRAM_CHAT_ID  your chat or channel id
export function telegram({ token = process.env.TELEGRAM_BOT_TOKEN, chat = process.env.TELEGRAM_CHAT_ID, base = 'https://api.telegram.org' } = {}) {
  const on = Boolean(token && chat);
  return { on, lastError: null, async send(text) {
    if (!on) return false;
    try { const r = await fetch(`${base}/bot${token}/sendMessage`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chat_id: chat, text, disable_web_page_preview: true }), signal: AbortSignal.timeout(10000) }); this.lastError = r.ok ? null : `HTTP ${r.status}`; return r.ok; } catch (e) { this.lastError = e.name; return false; } // never log the URL: it holds the token
  } };
}
