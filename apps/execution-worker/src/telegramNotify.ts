/**
 * Optional Telegram bot notifications (e.g. rebalance completed/failed).
 * When TELEGRAM_BOT_TOKEN is set, sendMessage is called; otherwise no-op.
 */

const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN?.trim() ?? '';
const TELEGRAM_API = TELEGRAM_BOT_TOKEN
  ? `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`
  : '';

export async function notifyTelegram(chatId: string, text: string): Promise<void> {
  if (!TELEGRAM_API || !chatId) return;
  try {
    const res = await fetch(TELEGRAM_API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
      }),
    });
    if (!res.ok) {
      const err = await res.text();
      console.warn('[ExecutionWorker] Telegram notify failed:', res.status, err);
    }
  } catch (e) {
    console.warn('[ExecutionWorker] Telegram notify error:', e);
  }
}
