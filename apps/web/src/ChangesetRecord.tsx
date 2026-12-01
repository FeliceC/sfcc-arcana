import { useEffect, useState } from "react";
import { api, type Changeset } from "./api";
import { formatDate, useI18n } from "./i18n";
import type { MessageKey } from "./i18n/en";

type RunAction = (fn: () => Promise<unknown>, message: string) => Promise<void>;
type Activity = Awaited<ReturnType<typeof api.changesetActivity>>;

/** The author's intent under the title; the author can rewrite both until the changeset is published. */
export function ChangesetDetails({ changeset, mine, busy, act }: { changeset: Changeset; mine: boolean; busy: boolean; act: RunAction }) {
  const { t } = useI18n();
  const mayEdit = mine && changeset.status !== "published" && changeset.status !== "rolled_back";
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(changeset.title);
  const [description, setDescription] = useState(changeset.description ?? "");
  if (!editing) {
    return (
      <>
        {changeset.description && <p style={{ whiteSpace: "pre-line" }}>{changeset.description}</p>}
        {mayEdit && (
          <button type="button" className="btn ghost small" onClick={() => { setTitle(changeset.title); setDescription(changeset.description ?? ""); setEditing(true); }}>
            {changeset.description ? t("cs.detailsEdit") : t("cs.detailsAdd")}
          </button>
        )}
      </>
    );
  }
  return (
    <form className="imp-section" onSubmit={(e) => { e.preventDefault(); void act(() => api.setChangesetDetails(changeset.id, { title, description: description || null }), t("cs.detailsSaved")).then(() => setEditing(false)); }}>
      <label className="label"><span>{t("cs.colTitle")}</span>
        <input className="input" value={title} maxLength={200} required onChange={(e) => setTitle(e.target.value)} />
      </label>
      <label className="label"><span>{t("cs.description")}</span>
        <textarea className="input" rows={3} maxLength={2000} value={description} placeholder={t("cs.descriptionPlaceholder")} onChange={(e) => setDescription(e.target.value)} />
      </label>
      <div className="row" style={{ justifyContent: "flex-start", gap: 8 }}>
        <button type="submit" className="btn primary" disabled={busy || !title.trim()}>{t("common.save")}</button>
        <button type="button" className="btn ghost" disabled={busy} onClick={() => setEditing(false)}>{t("common.cancel")}</button>
      </div>
    </form>
  );
}

/** What happened to the changeset, oldest first, with what reviewers wrote. */
export function ChangesetActivity({ changesetId, version }: { changesetId: string; version: string }) {
  const { t, locale } = useI18n();
  const [entries, setEntries] = useState<Activity>([]);
  useEffect(() => { api.changesetActivity(changesetId).then(setEntries).catch(() => setEntries([])); }, [changesetId, version]);
  if (!entries.length) return null;
  return (
    <section className="imp-section">
      <h2>{t("cs.activity")}</h2>
      <ol className="del-list">
        {entries.map((entry, index) => (
          <li key={index}>
            <span><b>{entry.actor ?? t("cs.activitySystem")}</b> {t(`cs.act.${entry.action}` as MessageKey, { tag: entry.releaseTag ?? "", at: entry.at ? formatDate(entry.at, locale) : "" })}</span>
            <time className="hint" dateTime={entry.createdAt}> · {formatDate(entry.createdAt, locale)}</time>
            {entry.comment && <p className="note">{entry.comment}</p>}
            {entry.error && <div className="bad-text">{entry.error}</div>}
          </li>
        ))}
      </ol>
    </section>
  );
}
