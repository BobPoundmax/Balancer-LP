'use client';

import { useLocale, useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useCallback } from 'react';
import type { Locale } from '../i18n/request';

const LOCALES: { code: Locale; labelKey: string }[] = [
  { code: 'en', labelKey: 'en' },
  { code: 'es', labelKey: 'es' },
  { code: 'zh', labelKey: 'zh' },
  { code: 'hi', labelKey: 'hi' },
  { code: 'ar', labelKey: 'ar' },
  { code: 'pt', labelKey: 'pt' },
  { code: 'bn', labelKey: 'bn' },
  { code: 'ru', labelKey: 'ru' },
  { code: 'ja', labelKey: 'ja' },
  { code: 'fr', labelKey: 'fr' },
];

export function LanguageSelector() {
  const locale = useLocale() as Locale;
  const t = useTranslations('language');
  const router = useRouter();

  const handleChange = useCallback(
    (e: React.ChangeEvent<HTMLSelectElement>) => {
      const newLocale = e.target.value as Locale;
      document.cookie = `locale=${newLocale};path=/;max-age=31536000`;
      router.refresh();
    },
    [router]
  );

  return (
    <div className="languageSelector">
      <label htmlFor="locale-select" className="languageSelectorLabel">
        {t('label')}:
      </label>
      <select
        id="locale-select"
        value={locale}
        onChange={handleChange}
        className="languageSelectorSelect"
        aria-label={t('label')}
      >
        {LOCALES.map(({ code, labelKey }) => (
          <option key={code} value={code}>
            {t(labelKey)}
          </option>
        ))}
      </select>
    </div>
  );
}
