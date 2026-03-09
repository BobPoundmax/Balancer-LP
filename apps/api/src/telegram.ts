/**
 * Optional Telegram Mini App initData verification.
 * When TELEGRAM_BOT_TOKEN is set, use verifyTelegramInitData() to validate the
 * X-Telegram-Init-Data header and parse the Telegram user.
 *
 * @see https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
 */

import crypto from 'crypto';

export interface TelegramWebAppUser {
  id: number;
  first_name?: string;
  last_name?: string;
  username?: string;
  language_code?: string;
  is_premium?: boolean;
  allows_write_to_pm?: boolean;
}

/**
 * Verify that initData was signed by Telegram using the bot token.
 * Secret key = HMAC-SHA256("WebAppData", botToken).
 * Hash = HMAC-SHA256(secret_key, data_check_string) where data_check_string
 * is all params except hash, sorted alphabetically, joined by \n as key=value.
 */
export function verifyTelegramInitData(initData: string, botToken: string): boolean {
  if (!initData?.trim() || !botToken?.trim()) return false;
  try {
    const encoded = decodeURIComponent(initData.trim());
    const params = new URLSearchParams(encoded);
    const hash = params.get('hash');
    if (!hash) return false;
    params.delete('hash');
    const sortedKeys = [...params.keys()].sort();
    const dataCheckString = sortedKeys.map((k) => `${k}=${params.get(k)}`).join('\n');
    const secret = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
    const computed = crypto.createHmac('sha256', secret).update(dataCheckString).digest('hex');
    return computed === hash;
  } catch {
    return false;
  }
}

/**
 * Parse Telegram user from validated initData (query string).
 * Call verifyTelegramInitData first; only call this when verification passed.
 */
export function parseTelegramUserFromInitData(initData: string): TelegramWebAppUser | null {
  if (!initData?.trim()) return null;
  try {
    const encoded = decodeURIComponent(initData.trim());
    const params = new URLSearchParams(encoded);
    const userStr = params.get('user');
    if (!userStr) return null;
    const user = JSON.parse(userStr) as unknown;
    if (user && typeof user === 'object' && typeof (user as { id?: unknown }).id === 'number') {
      return user as TelegramWebAppUser;
    }
    return null;
  } catch {
    return null;
  }
}
