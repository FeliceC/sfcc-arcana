import { useEffect, useRef, useState } from "react";
import { useI18n, formatDate } from "./i18n";
import { api, can, formatValue, INSTANCES, type Definition, type Grant, type HistoryEntry, type InstanceType, type Site } from "./api";

export function History({ site, def, grants, initial, onClose }: {
  site: Site; def: Definition; grants: Grant[]; initial: InstanceType; onClose: () => void;
}) {
  const [tab, setTab] = useState<InstanceType>(initial);
  const [rows, setRows] = useState<HistoryEntry[] | null>(null);
  const [revealed, setRevealed] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const { t, locale } = useI18n();
  const closeButton = useRef<HTMLButtonElement>(null);
  const mayReveal = can(grants, "reveal_secret", { siteId: site.id, groupId: def.groupId, instanceType: tab });

  useEffect(() => {
    setRows(null);
    api.history(site.id, def.id, tab).then(setRows).catch((e) => setError(e.message));
  }, [site.id, def.id, tab]);

  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeButton.current?.focus();
    return () => opener?.focus();
  }, []);

  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onClose]);

  async function reveal(versionId: string) {
    try {
      const { value } = await api.reveal(versionId);
      setRevealed((r) => ({ ...r, [versionId]: value }));
      setTimeout(() => setRevealed((r) => { const n = { ...r }; delete n[versionId]; return n; }), 30_000);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <>
      <div className="scrim" onClick={onClose} />
      <aside className="drawer" role="dialog" aria-modal="true" aria-label={t("history.title", { attr: def.attributeId })}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "start" }}>
          <div>
            <h2>{def.attributeId}</h2>
            <span className="mono muted">{def.groupId} · {def.valueType}</span>
          </div>
          <button ref={closeButton} className="btn ghost" onClick={onClose} aria-label={t("common.close")}>{t("common.close")}</button>
        </div>
        <div className="tabs" role="tablist">
          {INSTANCES.map((i) => (
            <button key={i} role="tab" aria-selected={tab === i} onClick={() => setTab(i)}>{t(`inst.${i}`)}</button>
          ))}
        </div>
        {error && <p className="error">{error}</p>}
        {rows === null ? <p className="muted">{t("common.loading")}</p> : rows.length === 0 ? (
          <p className="muted">{t("history.none", { inst: t(`inst.${tab}`) })}</p>
        ) : (
          <ol className="timeline">
            {rows.map((r) => (
              <li key={r.versionId}>
                <div className="meta">v{r.version} · {r.author} · {formatDate(r.createdAt, locale)}</div>
                {r.reason && <div style={{ fontSize: 14 }}>{r.reason}</div>}
                {r.secret ? (
                  <div className="v" style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "center" }}>
                    <span>{revealed[r.versionId] ?? "••••••••••••"}</span>
                    {mayReveal && !revealed[r.versionId] && <button className="btn ghost" onClick={() => reveal(r.versionId)}>{t("history.reveal")}</button>}
                  </div>
                ) : <div className="v">{formatValue(r.value) || <span className="muted">{t("common.empty")}</span>}</div>}
              </li>
            ))}
          </ol>
        )}
        {def.isSecret && !mayReveal && <p className="note">{t("history.cannotReveal")}</p>}
        {def.isSecret && mayReveal && <p className="note">{t("history.revealNote")}</p>}
      </aside>
    </>
  );
}
