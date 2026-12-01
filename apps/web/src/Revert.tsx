import { useEffect, useState } from "react";
import { api, formatValue, type Changeset, type Definition, type OverwrittenValue, type RestorePlan, type Site } from "./api";
import { useI18n } from "./i18n";
import type { MessageKey } from "./i18n/en";

type RevertPreview = RestorePlan & { overwritten: OverwrittenValue[] };

function OverwrittenList({ overwritten, defs, sites }: { overwritten: OverwrittenValue[]; defs: Definition[]; sites: Site[] }) {
  const { t } = useI18n();
  if (!overwritten.length) return null;
  const definitionById = new Map(defs.map((d) => [d.id, d]));
  const siteById = new Map(sites.map((s) => [s.id, s]));
  return (
    <div className="note bad" style={{ marginTop: 10 }}>
      <strong>{t("rv.overwrittenTitle")}</strong>
      <ul>
        {overwritten.map((value) => {
          const definition = definitionById.get(value.definitionId);
          return (
            <li key={`${value.siteId}|${value.definitionId}|${value.instanceType}|${value.locale}`}>
              <b>{definition?.displayName || definition?.attributeId || value.definitionId}</b>
              {" · "}{siteById.get(value.siteId)?.name ?? value.siteId}{" · "}{t(`inst.${value.instanceType}` as MessageKey)}{value.locale && ` · ${value.locale}`}
              {": "}<code>{value.isSecret ? t("rv.secret") : formatValue(value.lostValue)}</code>{" "}
              {value.changesetId
                ? <a href={`#/changesets/${value.changesetId}`}>{t("rv.overwrittenBy", { title: value.changesetTitle ?? value.changesetId })}</a>
                : <span className="muted">{t("rv.overwrittenOutside")}</span>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** The link between a changeset and its revert, both ways, and on the revert the later changes it overwrites. */
export function RevertLinks({ changeset, defs, sites }: { changeset: Changeset; defs: Definition[]; sites: Site[] }) {
  const { t } = useI18n();
  const [overwritten, setOverwritten] = useState<OverwrittenValue[]>([]);
  const pending = !!changeset.revertsChangesetId && changeset.status !== "published";
  useEffect(() => {
    if (!pending || !changeset.revertsChangesetId) return;
    api.revertOverwrites(changeset.revertsChangesetId).then(setOverwritten).catch(() => setOverwritten([]));
  }, [pending, changeset.revertsChangesetId]);
  return (
    <>
      {changeset.reverts && (
        <p className="note">{t("rv.reverts")} <a href={`#/changesets/${changeset.reverts.id}`}>{changeset.reverts.title}</a>.</p>
      )}
      {changeset.revertedBy && (
        <p className="note">
          {changeset.revertedBy.status === "published" ? t("rv.revertedBy") : t("rv.revertPending", { status: t(`status.${changeset.revertedBy.status}` as MessageKey) })}{" "}
          <a href={`#/changesets/${changeset.revertedBy.id}`}>{changeset.revertedBy.title}</a>.
        </p>
      )}
      {pending && <OverwrittenList overwritten={overwritten} defs={defs} sites={sites} />}
    </>
  );
}

/** "Revert…" on a published changeset: a preview first, then a draft that undoes it. */
export function RevertAction({ changesetId, defs, sites, toast }: { changesetId: string; defs: Definition[]; sites: Site[]; toast: (m: string) => void }) {
  const { t } = useI18n();
  const [preview, setPreview] = useState<RevertPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(dryRun: boolean) {
    setBusy(true); setError(null);
    try {
      const plan = await api.revertChangeset(changesetId, dryRun);
      if (dryRun) { setPreview(plan); return; }
      toast(t("rv.created"));
      if (plan.changesetId) location.hash = `#/changesets/${plan.changesetId}`;
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }

  if (!preview) {
    return (
      <>
        <button className="btn" disabled={busy} onClick={() => run(true)}>{t("rv.revert")}</button>
        {error && <span className="error">{error}</span>}
      </>
    );
  }
  return (
    <section className="imp-section" style={{ flexBasis: "100%" }}>
      {error && <p className="error">{error}</p>}
      {preview.changes === 0 ? <p className="note">{t("rv.nothing")}</p> : (
        <>
          <p>{t("rv.intro", { changes: preview.changes, cleared: preview.cleared })}</p>
          <OverwrittenList overwritten={preview.overwritten} defs={defs} sites={sites} />
          <p className="hint">{t("rv.sfccNote")}</p>
        </>
      )}
      <div className="row" style={{ justifyContent: "flex-start", gap: 8 }}>
        {preview.changes > 0 && <button className="btn primary" disabled={busy} onClick={() => run(false)}>{t("rv.create")}</button>}
        <button className="btn ghost" disabled={busy} onClick={() => setPreview(null)}>{t("common.cancel")}</button>
      </div>
    </section>
  );
}
