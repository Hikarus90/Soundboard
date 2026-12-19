import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';

export type Language = 'it' | 'en';

const STORAGE_KEY = 'hikasound_lang';

function detectInitialLanguage(): Language {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved === 'it' || saved === 'en') {
      return saved;
    }
    const browserLang = window.navigator.language?.toLowerCase() ?? '';
    if (browserLang.startsWith('en')) {
      return 'en';
    }
  } catch {
    // Ignore storage access errors
  }
  return 'it';
}

export function getStoredLang(): Language {
  if (typeof window === 'undefined') return 'it';
  return detectInitialLanguage();
}

export function tr(it: string, en: string, lang?: Language): string {
  const active = lang ?? getStoredLang();
  return active === 'en' ? en : it;
}

interface I18nContextValue {
  lang: Language;
  isEn: boolean;
  setLang: (lang: Language) => void;
  toggleLang: () => void;
  t: (it: string, en: string) => string;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export const I18nProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [lang, setLangState] = useState<Language>(() => {
    if (typeof window === 'undefined') return 'it';
    return detectInitialLanguage();
  });

  useEffect(() => {
    try {
      document.documentElement.lang = lang;
    } catch {
      // Ignore DOM errors
    }
  }, [lang]);

  const setLang = useCallback((next: Language) => {
    setLangState(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Ignore storage errors
    }
  }, []);

  const toggleLang = useCallback(() => {
    setLangState((prev) => {
      const next: Language = prev === 'it' ? 'en' : 'it';
      try {
        window.localStorage.setItem(STORAGE_KEY, next);
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  }, []);

  const t = useCallback(
    (it: string, en: string) => (lang === 'en' ? en : it),
    [lang]
  );

  const value = useMemo<I18nContextValue>(
    () => ({
      lang,
      isEn: lang === 'en',
      setLang,
      toggleLang,
      t,
    }),
    [lang, setLang, toggleLang, t]
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
};

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    throw new Error('useI18n must be used within an I18nProvider');
  }
  return ctx;
}
