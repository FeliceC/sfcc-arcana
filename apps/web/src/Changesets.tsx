import { useEffect, useState, type ReactNode } from "react";
import { useChanged } from "./live";
import {
  api, can, type Changeset, type ChangesetItem,
  type Definition, type Grant, type Policy, type Site, type Suggestion, type User,
} from "./api";
import { useI18n, formatDate } from "./i18n";
import { Avatar, Chip, SideItem, Win, ago, type ChipKind } from "./ui";
import { ReviewList } from "./ReviewList";
import { SfccSend } from "./SfccSend";
import { ItemSuggestions, OpenSuggestionsChip, valueKey } from "./Suggestions";
import { RevertAction, RevertLinks } from "./Revert";
import { ApprovedActions, toLocalInput } from "./PublishActions";
import { beforeKey, type BeforeValue } from "./ReviewList";
import { ChangesetActivity, ChangesetDetails } from "./ChangesetRecord";


type CsFilter = "review" | "open" | "mine" | "approved" | "scheduled" | "published" | "all";
const CS_FILTERS: CsFilter[] = ["review", "open", "mine", "approved", "scheduled", "published", "all"];

function csMatches(c: Changeset, f: CsFilter, me: User) {
  switch (f) {
    case "review": return c.status === "in_review" && c.authorId !== me.id;
    case "open": return c.status === "draft" || c.status === "in_review" || c.status === "rejected";
    case "mine": return c.authorId === me.id;
    case "approved": return c.status === "approved";
    case "scheduled": return !!c.scheduledAt || !!c.releaseTag;
    case "published": return c.status === "published";
    default: return true;
  }
}

export function statusChip(c: Changeset): ChipKind {
  if (c.scheduledAt || c.releaseTag) return "work";
  if (c.status === "in_review") return "you";
  if (c.status === "approved") return "work";
  if (c.status === "published") return "done";
  if (c.status === "rejected") return "bad";
  return "plain";
}

function statusLabel(c: Changeset, t: ReturnType<typeof useI18n>["t"]) {
  return c.scheduledAt || c.releaseTag ? t("cs.scheduledChip") : t(`status.${c.status}`);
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
                      {c.scheduledAt && <> · {t("cs.schedFor", { at: formatDate(c.scheduledAt, locale) })}</>}
                      {c.releaseTag && <> · {t("cs.releaseFor", { tag: c.releaseTag })}</>}</span>
                    <Chip kind={statusChip(c)}>{statusLabel(c, t)}</Chip>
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

export type RunAction = (fn: () => Promise<unknown>, message: string) => Promise<void>;

type ChangesetData = { changeset: Changeset; items: ChangesetItem[]; suggestions: Suggestion[] };

async function loadChangeset(id: string, onData: (data: ChangesetData) => void, onBefore: (before: Map<string, BeforeValue>) => void) {
  const [detail, suggestions] = await Promise.all([api.changeset(id), api.suggestions(id)]);
  onData({ ...detail, suggestions });
  // Once published, "now" is the changeset itself: compare with what it replaced instead.
  if (isFinal(detail.changeset)) {
    onBefore(new Map((await api.valuesBefore(id)).map((v) => [beforeKey(v.siteId, v), v])));
    return;
  }
  const siteIds = [...new Set(detail.items.map((item) => item.siteId))];
  const bySite = await Promise.all(siteIds.map(async (siteId) => (await api.values(siteId)).map((v) => [beforeKey(siteId, v), v] as const)));
  onBefore(new Map(bySite.flat()));
}

function reviewPermissions({ items, defs, grants, policies, mine }: {
  items: ChangesetItem[]; defs: Definition[]; grants: Grant[]; policies: Policy[]; mine: boolean;
}) {
  const defById = new Map(defs.map((d) => [d.id, d]));
  const scopes = items.map((i) => ({ siteId: i.siteId, groupId: defById.get(i.definitionId)?.groupId, instanceType: i.instanceType }));
  const mayApproveScope = items.length > 0 && scopes.every((s) => can(grants, "approve", s));
  const matching = policies.filter((p) => scopes.some((s) =>
    (!p.siteId || p.siteId === s.siteId) && (!p.groupId || p.groupId === s.groupId) && (!p.instanceType || p.instanceType === s.instanceType)));
  const required = matching.length ? Math.max(...matching.map((p) => p.requiredApprovals)) : 1;
  const selfAllowed = matching.length > 0 && matching.every((p) => p.allowSelfApproval);
  const blockedAsAuthor = mine && !selfAllowed;
  return {
    mayApproveScope, required, blockedAsAuthor,
    mayApprove: mayApproveScope && !blockedAsAuthor,
    mayPublish: items.length > 0 && scopes.every((s) => can(grants, "publish", s)),
  };
}

export function ChangesetDetail({ id, me, grants, sites, defs, onChange, toast }: {
  id: string; me: User; grants: Grant[]; sites: Site[]; defs: Definition[];
  onChange: () => Promise<void>; toast: (m: string) => void;
}) {
  const [data, setData] = useState<ChangesetData | null>(null);
  const [current, setCurrent] = useState<Map<string, BeforeValue>>(new Map());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [comment, setComment] = useState("");
  const { t, locale } = useI18n();
  const [policies, setPolicies] = useState<Policy[]>([]);
  useEffect(() => { api.policies().then(setPolicies).catch(() => {}); }, []);

  const load = () => loadChangeset(id, setData, setCurrent);
  useEffect(() => { loadChangeset(id, setData, setCurrent).catch((e) => setError(e.message)); }, [id]);
  useChanged(["changesets", "values"], () => { if (!busy) load().catch(() => {}); });

  async function act(fn: () => Promise<unknown>, msg: string) {
    setBusy(true); setError(null);
    try { await fn(); await load(); await onChange(); toast(msg); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }

  async function discard() {
    if (!window.confirm(t("rl.discardConfirm"))) return;
    setBusy(true);
    try { await api.discardChangeset(id); await onChange(); toast(t("rl.discarded")); location.hash = "#/changesets"; }
    catch (e) { setError((e as Error).message); setBusy(false); }
  }

  if (!data) return <div className="page">{error ? <p className="error">{error}</p> : <p className="muted">{t("common.loading")}</p>}</div>;
  const { changeset: cs, items, suggestions } = data;
  const mine = cs.authorId === me.id;
  const permissions = reviewPermissions({ items, defs, grants, policies, mine });
  const touchesProd = items.some((i) => i.instanceType === "production");

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <Chip kind={statusChip(cs)}>{statusLabel(cs, t)}</Chip>
          {cs.proposedVia && <> <Chip kind="plain">{t("cs.proposedVia", { via: cs.proposedVia.replace(/^mcp:/, "") })}</Chip></>}
          <OpenSuggestionsChip suggestions={suggestions} items={items} />
          <h1 style={{ marginTop: 10 }}>{cs.title}</h1>
          <p>{t("cs.by", { name: cs.author ?? "", date: formatDate(cs.createdAt, locale) })}</p>
          <ChangesetDetails changeset={cs} mine={mine} busy={busy} act={act} />
        </div>
      </div>

      {cs.scheduleError && <p className="note bad">{t("cs.schedFailed", { error: cs.scheduleError })}</p>}
      <ExpiryNote changeset={cs} mine={mine} />
      <RevertLinks changeset={cs} defs={defs} sites={sites} />
      {error && <p className="error" style={{ marginTop: 14 }}>{error}</p>}
      <ReviewBar changeset={cs} items={items} me={me} grants={grants} permissions={permissions} busy={busy} act={act}
        comment={comment} setComment={setComment} onDiscard={discard}
        revertAction={<RevertAction changesetId={cs.id} defs={defs} sites={sites} toast={toast} />} />
      {cs.status === "published" && <SfccSend changesetId={cs.id} pushErrors={cs.pushErrors ?? []} mayPublish={permissions.mayPublish} toast={toast} />}
      <ReviewList csId={cs.id} contentHash={cs.contentHash ?? null} items={items} before={current} beforeLabel={isFinal(cs) ? t("rl.beforePublished") : t("rl.before")} defs={defs} sites={sites}
        canEdit={mine && !isFinal(cs)}
        onRemove={(ids) => act(() => api.removeItems(id, ids), t("rl.removed", { n: ids.length }))}
        rowFooter={(item, definition) => (
          <ItemSuggestions item={item} definition={definition} changeset={cs} me={me} grants={grants} busy={busy} act={act}
            suggestions={suggestions.filter((suggestion) => valueKey(suggestion) === valueKey(item))} />
        )} />

      {touchesProd && <p className="note">{t("cs.prodNote")}</p>}

      {mine && cs.status === "draft" && <p className="hint" style={{ marginTop: 10 }}>{t("cs.editHint")}</p>}
      <ChangesetActivity changesetId={cs.id} version={`${cs.status}|${cs.contentHash}|${cs.scheduledAt}|${cs.releaseTag}`} />
    </div>
  );
}

const isFinal = (changeset: Changeset) => changeset.status === "published" || changeset.status === "rolled_back";
const isEditable = (changeset: Changeset) => changeset.status === "draft" || changeset.status === "rejected";

/** The author sets the expiry while the changeset can still change, since reviewers approve it with the values. */
function ExpiryField({ changeset, busy, act }: { changeset: Changeset; busy: boolean; act: RunAction }) {
  const { t } = useI18n();
  const [expiresAt, setExpiresAt] = useState(() => (changeset.expiresAt ? toLocalInput(new Date(changeset.expiresAt)) : ""));
  return (
    <>
      <span className="actions-sep" aria-hidden="true" />
      <label className="sched" title={t("cs.expiryHint")}>
        <span>{t("cs.expiryLabel")}</span>
        <input className="input" type="datetime-local" value={expiresAt} min={toLocalInput(new Date())} onChange={(e) => setExpiresAt(e.target.value)} />
      </label>
      <button className="btn" disabled={busy}
        onClick={() => act(() => api.setExpiry(changeset.id, expiresAt ? new Date(expiresAt).toISOString() : null), t("cs.expirySaved"))}>{t("cs.expirySave")}</button>
    </>
  );
}

function ExpiryNote({ changeset, mine }: { changeset: Changeset; mine: boolean }) {
  const { t, locale } = useI18n();
  if (!changeset.expiresAt || (mine && isEditable(changeset))) return null;
  const at = formatDate(changeset.expiresAt, locale);
  if (!changeset.expiryHandledAt) return <p className="note">{t("cs.expiresOn", { at })}</p>;
  if (changeset.revertedBy) return <p className="note">{t("cs.expiredOn", { at })}</p>;
  return <p className="note bad">{t("cs.expiredNoRevert", { at })}</p>;
}

const mayRevert = (changeset: Changeset, grants: Grant[]) =>
  changeset.status === "published" && (!changeset.revertedBy || changeset.revertedBy.status === "rejected") && can(grants, "restore");
// A scheduled or waiting changeset is cancelled first, then discarded.
const mayDiscard = (changeset: Changeset, mine: boolean, grants: Grant[]) =>
  !isFinal(changeset) && !changeset.scheduledAt && !changeset.releaseTag && (mine || can(grants, "admin"));

function ReviewBar({ changeset, items, me, grants, permissions, busy, act, comment, setComment, onDiscard, revertAction }: {
  changeset: Changeset; items: ChangesetItem[]; me: User; grants: Grant[]; permissions: ReturnType<typeof reviewPermissions>;
  busy: boolean; act: RunAction; comment: string; setComment: (comment: string) => void; onDiscard: () => void; revertAction: ReactNode;
}) {
  const { t } = useI18n();
  const mine = changeset.authorId === me.id;
  return (
    <div className="actions review-bar">
      {mine && isEditable(changeset) && (
        <>
          <button className="btn primary" disabled={busy || items.length === 0} onClick={() => act(() => api.submit(changeset.id), t("cs.submitted"))}>{t("cs.submit")}</button>
          {!changeset.revertsChangesetId && <ExpiryField changeset={changeset} busy={busy} act={act} />}
        </>
      )}
      {changeset.status === "in_review" && <InReviewActions id={changeset.id} permissions={permissions} busy={busy} act={act} comment={comment} setComment={setComment} />}
      {changeset.status === "approved" && <ApprovedActions changeset={changeset} items={items} me={me} grants={grants} mayPublish={permissions.mayPublish} busy={busy} act={act} />}
      {changeset.status === "published" && <span className="muted">{t("cs.publishedNote")}</span>}
      {mayRevert(changeset, grants) && revertAction}
      {mayDiscard(changeset, mine, grants) && (
        <button className="btn ghost danger-text push-right" disabled={busy} onClick={onDiscard}>{t("rl.discard")}</button>
      )}
    </div>
  );
}

function InReviewActions({ id, permissions, busy, act, comment, setComment }: {
  id: string; permissions: ReturnType<typeof reviewPermissions>; busy: boolean; act: RunAction; comment: string; setComment: (comment: string) => void;
}) {
  const { t } = useI18n();
  const { mayApprove, mayApproveScope, blockedAsAuthor, required } = permissions;
  return (
    <>
      {mayApprove && (
        <>
          <input className="input" style={{ maxWidth: 320 }} placeholder={t("cs.comment")} value={comment} onChange={(e) => setComment(e.target.value)} />
          <button className="btn primary" disabled={busy} onClick={() => act(() => api.review(id, "approved", comment || undefined), t("cs.approved"))}>{t("cs.approve")}</button>
          <button className="btn danger" disabled={busy} onClick={() => act(() => api.review(id, "rejected", comment || undefined), t("cs.rejected"))}>{t("cs.reject")}</button>
        </>
      )}
      {blockedAsAuthor && mayApproveScope && (
        <span className="muted">{required === 1 ? t("cs.selfBlockedOne") : t("cs.selfBlockedMany", { n: required })}</span>
      )}
      {!mayApproveScope && <span className="muted">{t("cs.waitingApprover")}</span>}
    </>
  );
}
