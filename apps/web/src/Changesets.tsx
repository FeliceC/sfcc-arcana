import { useEffect, useState } from "react";
import {
  api, can, formatValue, type Changeset, type ChangesetItem, type CurrentValue,
  type Definition, type Grant, type Policy, type Site, type User,
} from "./api";
import { useI18n, formatDate } from "./i18n";


export function ChangesetList({ navigate }: { navigate: (h: string) => void }) {
  const [rows, setRows] = useState<Changeset[] | null>(null);
  const { t, locale } = useI18n();
  useEffect(() => { api.changesets().then(setRows); }, []);
  return (
    <div className="page">
      <div className="page-head"><div><h1>{t("cs.title")}</h1><p>{t("cs.intro")}</p></div></div>
      {rows === null ? <p className="muted">{t("common.loading")}</p> : rows.length === 0 ? <p className="note">{t("cs.none")}</p> : (
        <div className="list">
          <div className="head"><span>{t("cs.colTitle")}</span><span>{t("cs.colAuthor")}</span><span>{t("cs.colStatus")}</span><span>{t("cs.colChanges")}</span><span>{t("cs.colCreated")}</span></div>
          {rows.map((c) => (
            <a key={c.id} className="rowlink" href={`#/changesets/${c.id}`} onClick={(e) => { e.preventDefault(); navigate(`#/changesets/${c.id}`); }}>
              <span style={{ fontWeight: 600 }}>{c.title}</span>
              <span className="muted">{c.author}</span>
              <span className={`pill ${c.status}`}>{t(`status.${c.status}`)}</span>
              <span className="mono">{c.itemCount}</span>
              <span className="mono muted">{formatDate(c.createdAt, locale)}</span>
            </a>
          ))}
        </div>
      )}
    </div>
  );
}

export function ChangesetDetail({ id, me, grants, sites, defs, onChange, toast }: {
  id: string; me: User; grants: Grant[]; sites: Site[]; defs: Definition[];
  onChange: () => Promise<void>; toast: (m: string) => void;
}) {
  const [data, setData] = useState<{ changeset: Changeset; items: ChangesetItem[] } | null>(null);
  const [current, setCurrent] = useState<Map<string, CurrentValue>>(new Map());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [comment, setComment] = useState("");
  const { t, locale } = useI18n();
  const [policies, setPolicies] = useState<Policy[]>([]);
  useEffect(() => { api.policies().then(setPolicies).catch(() => {}); }, []);

  async function load() {
    const d = await api.changeset(id);
    setData(d);
    const siteIds = [...new Set(d.items.map((i) => i.siteId))];
    const all = (await Promise.all(siteIds.map((s) => api.values(s)))).flat();
    setCurrent(new Map(all.map((v) => [`${v.definitionId}|${v.instanceType}|${v.locale}`, v])));
  }
  useEffect(() => { load().catch((e) => setError(e.message)); }, [id]);

  async function act(fn: () => Promise<unknown>, msg: string) {
    setBusy(true); setError(null);
    try { await fn(); await load(); await onChange(); toast(msg); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }

  if (!data) return <div className="page">{error ? <p className="error">{error}</p> : <p className="muted">{t("common.loading")}</p>}</div>;
  const { changeset: cs, items } = data;
  const defById = new Map(defs.map((d) => [d.id, d]));
  const siteById = new Map(sites.map((s) => [s.id, s]));
  const mine = cs.authorId === me.id;
  const scopes = items.map((i) => ({ siteId: i.siteId, groupId: defById.get(i.definitionId)?.groupId, instanceType: i.instanceType }));
  const mayApproveScope = items.length > 0 && scopes.every((s) => can(grants, "approve", s));
  const matching = policies.filter((p) => scopes.some((s) =>
    (!p.siteId || p.siteId === s.siteId) && (!p.groupId || p.groupId === s.groupId) && (!p.instanceType || p.instanceType === s.instanceType)));
  const required = matching.length ? Math.max(...matching.map((p) => p.requiredApprovals)) : 1;
  const selfAllowed = matching.length > 0 && matching.every((p) => p.allowSelfApproval);
  const blockedAsAuthor = mine && !selfAllowed;
  const mayApprove = mayApproveScope && !blockedAsAuthor;
  const mayPublish = items.length > 0 && scopes.every((s) => can(grants, "publish", s));
  const touchesProd = items.some((i) => i.instanceType === "production");

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <span className={`pill ${cs.status}`}>{t(`status.${cs.status}`)}</span>
          <h1 style={{ marginTop: 10 }}>{cs.title}</h1>
          <p>{t("cs.by", { name: cs.author ?? me.displayName, date: formatDate(cs.createdAt, locale) })}</p>
        </div>
      </div>

      <div className="diff">
        <div className="h">{t("prefs.preference")}</div><div className="h">{t("cs.colWhere")}</div><div className="h">{t("cs.colLive")}</div><div className="h">{t("cs.colProposed")}</div>
        {items.map((i) => {
          const d = defById.get(i.definitionId);
          const cur = current.get(`${i.definitionId}|${i.instanceType}|${i.locale}`);
          return [
            <div key={i.id + "a"}><strong>{d?.attributeId}</strong><div className="mono muted">{siteById.get(i.siteId)?.name} · {d?.groupId}</div></div>,
            <div key={i.id + "b"}>{t(`inst.${i.instanceType}`)}</div>,
            (() => {
              const live = i.secret ? (cur ? "••••••••" : "") : formatValue(cur?.value);
              return live ? <div key={i.id + "c"} className="old">{live}</div> : <div key={i.id + "c"} className="unset">{t("common.notSet")}</div>;
            })(),
            <div key={i.id + "d"} className="new">{i.secret ? t("cs.newSecretEnc") : formatValue(i.valuePlain) || t("common.empty")}</div>,
          ];
        })}
      </div>

      {touchesProd && <p className="note">{t("cs.prodNote")}</p>}

      {error && <p className="error" style={{ marginTop: 14 }}>{error}</p>}
      <div className="actions">
        {mine && (cs.status === "draft" || cs.status === "rejected") && (
          <button className="btn primary" disabled={busy || items.length === 0} onClick={() => act(() => api.submit(id), t("cs.submitted"))}>{t("cs.submit")}</button>
        )}
        {cs.status === "in_review" && mayApprove && (
          <>
            <input className="input" style={{ maxWidth: 320 }} placeholder={t("cs.comment")} value={comment} onChange={(e) => setComment(e.target.value)} />
            <button className="btn primary" disabled={busy} onClick={() => act(() => api.review(id, "approved", comment || undefined), t("cs.approved"))}>{t("cs.approve")}</button>
            <button className="btn danger" disabled={busy} onClick={() => act(() => api.review(id, "rejected", comment || undefined), t("cs.rejected"))}>{t("cs.reject")}</button>
          </>
        )}
        {cs.status === "in_review" && blockedAsAuthor && mayApproveScope && (
          <span className="muted">{required === 1 ? t("cs.selfBlockedOne") : t("cs.selfBlockedMany", { n: required })}</span>
        )}
        {cs.status === "in_review" && !mayApproveScope && <span className="muted">{t("cs.waitingApprover")}</span>}
        {cs.status === "approved" && mayPublish && (
          <button className="btn primary" disabled={busy} onClick={() => act(() => api.publish(id), t("cs.publishedToast"))}>{t("cs.publish")}</button>
        )}
        {cs.status === "approved" && !mayPublish && <span className="muted">{t("cs.waitingPublisher")}</span>}
        {cs.status === "published" && <span className="muted">{t("cs.publishedNote")}</span>}
      </div>
      {mine && cs.status === "draft" && <p className="hint" style={{ marginTop: 10 }}>{t("cs.editHint")}</p>}
    </div>
  );
}
