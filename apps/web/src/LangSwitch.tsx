import { LOCALES, useI18n } from "./i18n";

export function LangSwitch() {
  const { locale, setLocale } = useI18n();
  return (
    <div className="switch lang" role="group" aria-label="Language">
      {Object.keys(LOCALES).map((l) => (
        <button key={l} type="button" aria-pressed={locale === l} onClick={() => setLocale(l)} title={LOCALES[l]!["lang.name"]}>
          {l.toUpperCase()}
        </button>
      ))}
    </div>
  );
}
