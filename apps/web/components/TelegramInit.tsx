'use client';

import { useEffect } from 'react';

/**
 * When the app is opened inside Telegram WebView, init Telegram Mini App SDK
 * (expand viewport, ready for future use of Telegram.WebApp).
 */
export function TelegramInit() {
  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      const script = document.createElement('script');
      script.src = 'https://telegram.org/js/telegram-web-app.js';
      script.async = true;
      document.body.appendChild(script);
      script.onload = () => {
        const tg = (window as any).Telegram?.WebApp;
        if (tg) {
          tg.ready();
          tg.expand();
        }
      };
      return () => {
        document.body.removeChild(script);
      };
    } catch {
      // Not in Telegram
    }
  }, []);
  return null;
}
