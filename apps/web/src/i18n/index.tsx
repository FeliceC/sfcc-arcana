import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import { en, type MessageKey, type Messages } from "./en";
import { it } from "./it";

/** Add a language: create a file like it.ts typed as Messages and list it here. */
export const LOCALES: Record<string, Messages> = { en, it };
export type Locale = keyof typeof LOCALES;

function initialLocale(): Locale {
  try {
    const saved = localStorage.getItem("arcana.locale");
    if (saved && saved in LOCALES) return saved;
  } catch { /* storage unavailable */ }
  const nav = navigator.language.slice(0, 2);
  return nav in LOCALES ? nav : "en";
}

type T = (key: MessageKey, vars?: Record<string, string | number>) => string;
const Ctx = createContext<{ t: T; locale: Locale; setLocale: (l: Locale) => void } | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(initialLocale);
  const value = useMemo(() => {
    const dict = LOCALES[locale] ?? en;
    const t: T = (key, vars) => {
      let s = dict[key] ?? en[key] ?? key;
      if (vars) for (const [k, v] of Object.entries(vars)) s = s.replaceAll(`{${k}}`, String(v));
      return s;
    };
    const setLocale = (l: Locale) => {
      setLocaleState(l);
      try { localStorage.setItem("arcana.locale", l); } catch { /* ignore */ }
      document.documentElement.lang = l;
    };
    document.documentElement.lang = locale;
    return { t, locale, setLocale };
  }, [locale]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useI18n() {
  const c = useContext(Ctx);
  if (!c) throw new Error("I18nProvider missing");
  return c;
}

export function formatDate(d: string | Date, locale: string) {
  return new Date(d).toLocaleString(locale === "it" ? "it-IT" : "en-GB", { dateStyle: "medium", timeStyle: "short" });
}
