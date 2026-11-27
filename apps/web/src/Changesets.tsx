import { useEffect, useState } from "react";
import { useChanged } from "./live";
import {
  api, can, formatValue, type Changeset, type ChangesetItem, type CurrentValue,
  type Definition, type Grant, type Policy, type Site, type User,
} from "./api";
import { useI18n, formatDate } from "./i18n";
import { Avatar, Chip, SideItem, Win, ago, type ChipKind } from "./ui";


type CsFilter = "open" | "mine" | "approved" | "scheduled" | "published" | "all";
const CS_FILTERS: CsFilter[] = ["open", "mine", "approved", "scheduled", "published", "all"];

function csMatches(c: Changeset, f: CsFilter, me: User) {
  switch (f) {
    case "open": return c.status === "draft" || c.status === "in_review" || c.status === "rejected";
    case "mine": return c.authorId === me.id;
    case "approved": return c.status === "approved";
    case "scheduled": return !!c.scheduledAt;
    case "published": return c.status === "published";
    default: return true;
  }
}

export function statusChip(c: Changeset): ChipKind {
  if (c.scheduledAt) return "work";
  if (c.status === "in_review") return "you";
  if (c.status === "approved" || c.status === "published") return "done";
  if (c.status === "rejected") return "bad";
  return "plain";
}

export function ChangesetList({ navigate, me }: { navigate: (h: string) => void; me: User }) {
  const [rows, setRows] = useState<Changeset[] | null>(null);
  const [filter, setFilter] = useState<CsFilter>("all");
  const [q, setQ] = useState("");
  const { t, locale } = useI18n();
  useEffect(() => { api.changesets().then(setRows); }, []);
  useChanged(["changesets"], () => { api.changesets().then(setRows).catch(() => {}); });
  const shown = (rows ?? []).filter((c) => csMatches(c, filter, me)
    && (!q.trim() || `${c.title} ${c.author ?? ""}`.toLowerCase().includes(q.trim().toLowerCase())));
  return (
    <div className="page">
      <div className="page-head"><div><h1>{t("cs.title")}</h1><p>{t("cs.intro")}</p></div></div>
      <Win crumb={["sfcc-arcana", t("cs.title")]} search={q} onSearch={setQ} searchLabel={t("common.search")}
        side={CS_FILTERS.map((f) => (
          <SideItem key={f} on={filter === f} count={(rows ?? []).filter((c) => csMatches(c, f, me)).length} onClick={() => setFilter(f)}>{t(`cs.f.${f}`)}</SideItem>
        ))}
        cols={<><span>{t("cs.colAuthor")}</span><span>{t("cs.colTitle")}</span><span>{t("cs.colStatus")}</span><span className="r">{t("cs.colAge")}</span></>}>
        {rows === null ? <p className="win-empty">{t("common.loading")}</p>
          : shown.length === 0 ? <p className="win-empty">{rows.length === 0 ? t("cs.none") : t("cs.noneFilter")}</p>
          : (
            <ul className="win-rows">
              {shown.map((c) => (
                <li key={c.id}>
                  <a className="win-row" href={`#/changesets/${c.id}`} onClick={(e) => { e.preventDefault(); navigate(`#/changesets/${c.id}`); }}>
                    <Avatar name={c.author} />
                    <span className="win-who">{c.author}</span>
                    <span className="win-sub"><b>{c.title}</b> · {t(c.itemCount === 1 ? "cs.values1" : "cs.valuesN", { n: c.itemCount ?? 0 })}
                      {c.scheduledAt && <> · {t("cs.schedFor", { at: formatDate(c.scheduledAt, locale) })}</>}</span>
                    <Chip kind={statusChip(c)}>{c.scheduledAt ? t("cs.scheduledChip") : t(`status.${c.status}`)}</Chip>
                    <time className="win-age" dateTime={c.createdAt} title={formatDate(c.createdAt, locale)}>{ago(c.createdAt, locale)}</time>
                  </a>
                </li>
              ))}
            </ul>
          )}
      </Win>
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
  const [when, setWhen] = useState(() => toLocalInput(nextHour()));
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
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
  useChanged(["changesets", "values"], () => { if (!busy) load().catch(() => {}); });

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
          <Chip kind={statusChip(cs)}>{cs.scheduledAt ? t("cs.scheduledChip") : t(`status.${cs.status}`)}</Chip>
          <h1 style={{ marginTop: 10 }}>{cs.title}</h1>
          <p>{t("cs.by", { name: cs.author ?? me.displayName, date: formatDate(cs.createdAt, locale) })}</p>
        </div>
      </div>

      <div className="rev">
        <div className="rev-head">
          <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 2.5h5l3 3v8H4z" /><path d="M9 2.5v3h3" /></svg>
          <span className="rev-path">{[...new Set(items.map((i) => siteById.get(i.siteId)?.name))].join(", ")}<i>/</i><b>{t("cs.revFile")}</b></span>
          <span className="spacer" />
          <span className="rev-stat"><b className="add">+{items.length}</b><b className="del">&minus;{items.filter((i) => current.has(`${i.definitionId}|${i.instanceType}|${i.locale}`)).length}</b></span>
        </div>
        {items.length === 0 && <p className="win-empty">{t("cs.empty")}</p>}
        {items.map((i) => {
          const d = defById.get(i.definitionId);
          const cur = current.get(`${i.definitionId}|${i.instanceType}|${i.locale}`);
          const live = i.secret ? (cur ? "••••••••" : "") : formatValue(cur?.value);
          const next = i.secret ? t("cs.newSecretEnc") : formatValue(i.valuePlain) || t("common.empty");
          return (
            <div className="rev-item" key={i.id}>
              <div className="rev-hunk">
                <span><b>{d?.attributeId}</b> <span className="muted">{siteById.get(i.siteId)?.name} · {d?.groupId}{i.locale && i.locale !== "default" ? ` · ${i.locale}` : ""}</span></span>
                <span className="inst" data-inst={i.instanceType}>{t(`inst.${i.instanceType}`)}</span>
              </div>
              {live ? <div className="rev-ln del"><i>&minus;</i><span>{live}</span></div>
                : <div className="rev-ln ctx"><i /><span className="muted">{t("common.notSet")}</span></div>}
              <div className="rev-ln add"><i>+</i><span>{next}</span></div>
            </div>
          );
        })}
      </div>

      {touchesProd && <p className="note">{t("cs.prodNote")}</p>}

      {cs.scheduleError && <p className="note bad">{t("cs.schedFailed", { error: cs.scheduleError })}</p>}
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
        {cs.status === "approved" && mayPublish && !cs.scheduledAt && (
          <>
            <button className="btn primary" disabled={busy} onClick={() => act(() => api.publish(id), t("cs.publishedToast"))}>{t("cs.publish")}</button>
            <span className="actions-sep" aria-hidden="true" />
            <label className="sched">
              <span>{t("cs.schedLabel")}</span>
              <input className="input" type="datetime-local" value={when} min={toLocalInput(new Date(Date.now() + 2 * 60_000))}
                onChange={(e) => setWhen(e.target.value)} />
            </label>
            <button className="btn" disabled={busy || !when} onClick={() => act(() => api.schedule(id, new Date(when).toISOString()), t("cs.schedToast"))}>{t("cs.schedule")}</button>
            <span className="hint">{t("cs.schedTz", { tz })}</span>
          </>
        )}
        {cs.status === "approved" && cs.scheduledAt && (
          <div className="sched-box">
            <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="5.5" /><path d="M8 5v3l2 1.5" /></svg>
            <div>
              <strong>{t("cs.schedFor", { at: formatDate(cs.scheduledAt, locale) })}</strong>
              <div className="hint">{t("cs.schedHow", { tz })}</div>
            </div>
            {(cs.scheduledBy === me.id || can(grants, "admin")) && (
              <button className="btn" disabled={busy} onClick={() => act(() => api.unschedule(id), t("cs.unschedToast"))}>{t("cs.unschedule")}</button>
            )}
          </div>
        )}
        {cs.status === "approved" && !mayPublish && <span className="muted">{t("cs.waitingPublisher")}</span>}
        {cs.status === "published" && <span className="muted">{t("cs.publishedNote")}</span>}
      </div>
      {mine && cs.status === "draft" && <p className="hint" style={{ marginTop: 10 }}>{t("cs.editHint")}</p>}
    </div>
  );
}

function nextHour() { const d = new Date(Date.now() + 60 * 60_000); d.setMinutes(0, 0, 0); return d; }
/** A Date as the value of a datetime-local input, in the browser's time zone. */
function toLocalInput(d: Date) {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
