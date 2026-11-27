import { useI18n } from "./i18n";
import { usePeers } from "./live";

/** A thin bar on every page while an import runs, for everyone connected. */
export function ImportBanner() {
  const { importActivity } = usePeers();
  const { t } = useI18n();
  if (!importActivity) return null;
  const { state, by } = importActivity;
  return (
    <div className={`import-banner is-${state}`} role="status" aria-live="polite">
      {state === "running" && <span className="spin" aria-hidden="true" />}
      {state === "running" ? t("live.importRunning", { name: by ?? "" }) : state === "done" ? t("live.importDone") : t("live.importFailed")}
    </div>
  );
}
