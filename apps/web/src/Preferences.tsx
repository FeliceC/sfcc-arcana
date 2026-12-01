import { useCallback, useEffect, useMemo, useState } from "react";
import {
  api, can, formatValue, INSTANCES, type Changeset, type ChangesetItem, type CurrentValue,
  type Definition, type Grant, type InstanceType, type Site, type User,
} from "./api";
import { ValueEditor } from "./ValueEditor";
import { History } from "./History";
import { CopyInstances } from "./CopyInstances";
import { useI18n, formatDate } from "./i18n";
import { live, useChanged, usePeers, type Peer } from "./live";
import { initials, tone } from "./ui";

const keyOf = (definitionId: string, instance: string) => `${definitionId}|${instance}`;

export function Preferences({ site, sites, defs, me, grants, draft, onDraftChange, navigate, toast }: {
  site: Site; sites: Site[]; defs: Definition[]; me: User; grants: Grant[];
  draft: { changeset: Changeset; items: ChangesetItem[] } | null;
  onDraftChange: () => Promise<void>; navigate: (h: string) => void; toast: (m: string) => void;
}) {
  const [values, setValues] = useState<CurrentValue[] | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [history, setHistory] = useState<{ def: Definition; instance: InstanceType } | null>(null);
  const [filter, setFilter] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [copying, setCopying] = useState(false);
  const mayEditSomewhere = defs.some((definition) => INSTANCES.some((instance) => can(grants, "edit", { siteId: site.id, groupId: definition.groupId, instanceType: instance })));
  const { t, plural, locale } = useI18n();

  const load = useCallback(() => api.values(site.id).then(setValues).catch((e) => setError(e.message)), [site.id]);
  useEffect(() => { setValues(null); load(); }, [load]);
  useChanged(["values"], () => { void load(); });
  useEffect(() => { live.set({ cell: editing, editing: editing !== null }); }, [editing]);
  const { peers } = usePeers();
  const peersAt = useMemo(() => {
    const m = new Map<string, Peer[]>();
    for (const p of peers) if (p.view === "prefs" && p.siteId === site.id && p.cell) m.set(p.cell, [...(m.get(p.cell) ?? []), p]);
    return m;
  }, [peers, site.id]);

  const current = useMemo(() => new Map((values ?? []).filter((v) => v.locale === "").map((v) => [keyOf(v.definitionId, v.instanceType), v])), [values]);
  const pending = useMemo(() => new Map((draft?.items ?? []).filter((i) => i.siteId === site.id && i.locale === "")
    .map((i) => [keyOf(i.definitionId, i.instanceType), i])), [draft, site.id]);

  const groups = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const m = new Map<string, Definition[]>();
    for (const d of defs) {
      if (q && !d.attributeId.toLowerCase().includes(q) && !d.groupId.toLowerCase().includes(q)) continue;
      m.set(d.groupId, [...(m.get(d.groupId) ?? []), d]);
    }
    return [...m.entries()];
  }, [defs, filter]);

  const [exporting, setExporting] = useState(false);
  async function exportXml() {
    setExporting(true); setError(null);
    try {
      const res = await fetch(`/api/export/xml?sites=${site.id}`, { credentials: "same-origin" });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).message ?? res.statusText);
      const omitted = Number(res.headers.get("X-Arcana-Omitted-Secrets") ?? "0");
      const name = /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") ?? "")?.[1] ?? "preferences.zip";
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement("a");
      a.href = url; a.download = name; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast(omitted ? plural("export.omitted", omitted) : t("export.done"));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setExporting(false);
    }
  }

  async function save(def: Definition, instance: InstanceType, value: unknown) {
    try {
      let id = draft?.changeset.id;
      if (!id) id = (await api.createChangeset(t("prefs.draftTitle", { name: me.displayName, date: formatDate(new Date(), locale) }))).id;
      await api.setItem(id, { siteId: site.id, definitionId: def.id, instanceType: instance, value });
      setEditing(null);
      await onDraftChange();
      toast(t("prefs.addedToDraft", { attr: def.attributeId, inst: t(`inst.${instance}`) }));
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>{site.name}</h1>
          {site.sfccSiteId !== site.name && <p className="mono">{site.sfccSiteId}</p>}
        </div>
        <div className="head-actions">
          <input className="input search" placeholder={t("prefs.filter")} value={filter} onChange={(e) => setFilter(e.target.value)} aria-label={t("prefs.filter")} />
          <button className="btn" onClick={exportXml} disabled={exporting}>{t("export.xml")}</button>
          {mayEditSomewhere && <button className="btn" onClick={() => setCopying(true)}>{t("copy.open")}</button>}
        </div>
      </div>
      {error && <p className="error">{error}</p>}
      {values === null ? <p className="muted">{t("common.loading")}</p> : groups.map(([group, list]) => (
        <section className="group" key={group}>
          <header><h2>{group}</h2><span className="mono muted">{list.length}</span></header>
          <div className="matrix-scroll">
            <table className="matrix">
              <thead><tr><th className="attr">{t("prefs.preference")}</th>{INSTANCES.map((i) => <th key={i}>{t(`inst.${i}`)}</th>)}</tr></thead>
              <tbody>
                {list.map((d) => (
                  <tr key={d.id}>
                    <td className="attr-cell">
                      <button onClick={() => setHistory({ def: d, instance: "production" })} title={t("prefs.showHistory")}>{d.attributeId}</button>
                      {d.displayName && d.displayName !== d.attributeId && <span className="attr-label" title={d.description ?? undefined}>{d.displayName}</span>}
                      <span className="type">{d.valueType}{d.isSecret ? ` · ${t("prefs.secret")}` : ""}</span>
                    </td>
                    {INSTANCES.map((i) => {
                      const k = keyOf(d.id, i);
                      return (
                        <PreferenceCell key={i} definition={d} instanceLabel={t(`inst.${i}`)} current={current.get(k)} pending={pending.get(k)} peers={peersAt.get(k) ?? []}
                          editable={can(grants, "edit", { siteId: site.id, groupId: d.groupId, instanceType: i })} isEditing={editing === k}
                          onEdit={() => setEditing(k)} onCancel={() => setEditing(null)} onSave={(v) => save(d, i, v)} />
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ))}
      {draft && draft.items.length > 0 && (
        <div className="tray" role="status">
          <span><strong>{draft.items.length === 1 ? t("prefs.trayCountOne") : t("prefs.trayCount", { n: draft.items.length })}</strong> {t("prefs.trayText")} <span className="muted">{t("prefs.trayDraft", { title: draft.changeset.title })}</span></span>
          <button className="btn primary" onClick={() => navigate(`#/changesets/${draft.changeset.id}`)}>{t("prefs.reviewSubmit")}</button>
        </div>
      )}
      {copying && <CopyInstances site={site} sites={sites} defs={defs} grants={grants} navigate={navigate} onCreated={onDraftChange} onClose={() => setCopying(false)} />}
      {history && <History site={site} def={history.def} grants={grants} initial={history.instance} onClose={() => setHistory(null)} />}
    </div>
  );
}

function PreferenceCell({ definition, instanceLabel, current, pending, peers, editable, isEditing, onEdit, onCancel, onSave }: {
  definition: Definition; instanceLabel: string; current: CurrentValue | undefined; pending: ChangesetItem | undefined; peers: Peer[];
  editable: boolean; isEditing: boolean; onEdit: () => void; onCancel: () => void; onSave: (value: unknown) => void;
}) {
  const { t } = useI18n();
  const peerMarks = peers.length > 0 && <PeerMarks peers={peers} />;
  const peerClass = peers.length ? ` has-peer${peers.some((p) => p.editing) ? " peer-editing" : ""}` : "";
  const firstPeerTone = peers[0] ? String(tone(peers[0].name)) : undefined;
  if (isEditing) {
    return <td className={peerClass.trim() || undefined} data-tone={firstPeerTone}>{peerMarks}<ValueEditor def={definition} label={`${definition.attributeId}, ${instanceLabel}`} initial={pending ? pending.valuePlain : current?.value} onCancel={onCancel} onSave={onSave} /></td>;
  }
  const spokenValue = { attr: definition.attributeId, inst: instanceLabel, value: describeCell(definition, current, pending, t) };
  return (
    <td className={peerClass.trim() || undefined} data-tone={firstPeerTone}>
      {peerMarks}
      <button className={`cell${pending ? " pending" : ""}`} disabled={!editable} onClick={onEdit}
        title={editable ? t("prefs.edit") : t("prefs.cannotEdit")}
        aria-label={t(editable ? "prefs.cellLabel" : "prefs.cellLabelReadOnly", spokenValue)}>
        <CellValue definition={definition} current={current} pending={pending} />
      </button>
    </td>
  );
}

function PeerMarks({ peers }: { peers: Peer[] }) {
  const { t } = useI18n();
  return (
    <span className="cell-peers">
      {peers.map((p) => (
        <span key={p.userId} className={`cell-peer${p.editing ? " editing" : ""}`} data-tone={tone(p.name)}
          title={t(p.editing ? "live.editingCell" : "live.viewingCell", { name: p.name })}>{initials(p.name)}</span>
      ))}
    </span>
  );
}

type Translate = ReturnType<typeof useI18n>["t"];
const SPOKEN_VALUE_LENGTH = 80;

const shownValueOf = (definition: Definition, current: CurrentValue | undefined) =>
  definition.isSecret ? (current ? "••••••••" : "") : formatValue(current?.value);

const pendingValueOf = (definition: Definition, pending: ChangesetItem, t: Translate) =>
  definition.isSecret ? t("prefs.newSecret") : formatValue(pending.valuePlain) || t("common.empty");

/** The cell's content as a screen reader should hear it: masked secrets by name, long values cut short. */
function describeCell(definition: Definition, current: CurrentValue | undefined, pending: ChangesetItem | undefined, t: Translate) {
  if (pending) return `${pendingValueOf(definition, pending, t)}, ${t("prefs.inDraft")}`;
  const shownValue = shownValueOf(definition, current);
  if (!shownValue) return t("common.notSet");
  if (definition.isSecret) return t("prefs.secret");
  return shownValue.length > SPOKEN_VALUE_LENGTH ? `${shownValue.slice(0, SPOKEN_VALUE_LENGTH)}…` : shownValue;
}

function CellValue({ definition, current, pending }: { definition: Definition; current: CurrentValue | undefined; pending: ChangesetItem | undefined }) {
  const { t } = useI18n();
  const shownValue = shownValueOf(definition, current);
  if (pending) {
    return (
      <>
        {shownValue && <div className="was">{shownValue}</div>}
        <div className="val">{pendingValueOf(definition, pending, t)}</div>
        <div className="ver">{t("prefs.inDraft")}</div>
      </>
    );
  }
  if (!shownValue) return <span className="empty">{t("common.notSet")}</span>;
  return (
    <>
      <div className="val">{shownValue}</div>
      <div className="ver">v{current!.version}</div>
    </>
  );
}
