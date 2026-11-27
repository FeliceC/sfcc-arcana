import { useI18n } from "./i18n";
import { usePeers } from "./live";

/** A thin bar on every page while an import or a reset runs, for everyone connected. */
export function BulkOperationBanner() {
  const { bulkActivity } = usePeers();
  const { t } = useI18n();
  if (!bulkActivity) return null;
  const { state, by } = bulkActivity;
  const kind = bulkActivity.kind ?? "import";
  return (
    <div className={`import-banner is-${state}`} role="status" aria-live="polite">
      {state === "running" && <span className="spin" aria-hidden="true" />}
      {state === "running" ? t(`live.${kind}Running`, { name: by ?? "" }) : state === "done" ? t(`live.${kind}Done`) : t(`live.${kind}Failed`)}
    </div>
  );
}
