import { useEffect, useState } from "react";
import {
  api, can, formatValue, instanceLabel, type Changeset, type ChangesetItem, type CurrentValue,
  type Definition, type Grant, type Policy, type Site, type User,
} from "./api";

const statusLabel: Record<string, string> = {
  draft: "draft", in_review: "in review", approved: "approved", rejected: "rejected", published: "published", rolled_back: "rolled back",
};

export function ChangesetList({ navigate }: { navigate: (h: string) => void }) {
  const [rows, setRows] = useState<Changeset[] | null>(null);
  useEffect(() => { api.changesets().then(setRows); }, []);
  return (
    <div className="page">
      <div className="page-head"><div><h1>Changesets</h1><p>Every change goes through here: draft, review, approval, publication.</p></div></div>
      {rows === null ? <p className="muted">Loading…</p> : rows.length === 0 ? <p className="note">No changesets yet. Edit a value in a site to start one.</p> : (
        <div className="list">
          <div className="head"><span>Title</span><span>Author</span><span>Status</span><span>Changes</span><span>Created</span></div>
          {rows.map((c) => (
            <a key={c.id} className="rowlink" href={`#/changesets/${c.id}`} onClick={(e) => { e.preventDefault(); navigate(`#/changesets/${c.id}`); }}>
              <span style={{ fontWeight: 600 }}>{c.title}</span>
              <span className="muted">{c.author}</span>
              <span className={`pill ${c.status}`}>{statusLabel[c.status]}</span>
              <span className="mono">{c.itemCount}</span>
              <span className="mono muted">{new Date(c.createdAt).toLocaleString()}</span>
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

  if (!data) return <div className="page">{error ? <p className="error">{error}</p> : <p className="muted">Loading…</p>}</div>;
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
          <span className={`pill ${cs.status}`}>{statusLabel[cs.status]}</span>
          <h1 style={{ marginTop: 10 }}>{cs.title}</h1>
          <p>By {cs.author ?? (mine ? me.displayName : "someone")} · {new Date(cs.createdAt).toLocaleString()}</p>
        </div>
      </div>

      <div className="diff">
        <div className="h">Preference</div><div className="h">Where</div><div className="h">Live now</div><div className="h">Proposed</div>
        {items.map((i) => {
          const d = defById.get(i.definitionId);
          const cur = current.get(`${i.definitionId}|${i.instanceType}|${i.locale}`);
          return [
            <div key={i.id + "a"}><strong>{d?.attributeId}</strong><div className="mono muted">{siteById.get(i.siteId)?.name} · {d?.groupId}</div></div>,
            <div key={i.id + "b"}>{instanceLabel[i.instanceType]}</div>,
            (() => {
              const live = i.secret ? (cur ? "••••••••" : "") : formatValue(cur?.value);
              return live ? <div key={i.id + "c"} className="old">{live}</div> : <div key={i.id + "c"} className="unset">not set</div>;
            })(),
            <div key={i.id + "d"} className="new">{i.secret ? "new secret (encrypted)" : formatValue(i.valuePlain) || "empty"}</div>,
          ];
        })}
      </div>

      {touchesProd && <p className="note">Production values are never written to production directly. On publication they go to staging, and reach production with your next replication.</p>}

      {error && <p className="error" style={{ marginTop: 14 }}>{error}</p>}
      <div className="actions">
        {mine && (cs.status === "draft" || cs.status === "rejected") && (
          <button className="btn primary" disabled={busy || items.length === 0} onClick={() => act(() => api.submit(id), "Submitted for review")}>Submit for review</button>
        )}
        {cs.status === "in_review" && mayApprove && (
          <>
            <input className="input" style={{ maxWidth: 320 }} placeholder="Comment (optional)" value={comment} onChange={(e) => setComment(e.target.value)} />
            <button className="btn primary" disabled={busy} onClick={() => act(() => api.review(id, "approved", comment || undefined), "Approved")}>Approve</button>
            <button className="btn danger" disabled={busy} onClick={() => act(() => api.review(id, "rejected", comment || undefined), "Rejected")}>Reject</button>
          </>
        )}
        {cs.status === "in_review" && blockedAsAuthor && mayApproveScope && (
          <span className="muted">You wrote this changeset, and the rules for these environments need {required === 1 ? "another person" : `${required} other people`} to approve it.</span>
        )}
        {cs.status === "in_review" && !mayApproveScope && <span className="muted">Waiting for someone with approve permission on every change.</span>}
        {cs.status === "approved" && mayPublish && (
          <button className="btn primary" disabled={busy} onClick={() => act(() => api.publish(id), "Published")}>Publish</button>
        )}
        {cs.status === "approved" && !mayPublish && <span className="muted">Approved. Waiting for someone with publish permission.</span>}
        {cs.status === "published" && <span className="muted">Published. The values are now the current ones in sfcc-arcana. Pushing them to SFCC is the next development step.</span>}
      </div>
      {mine && cs.status === "draft" && <p className="hint" style={{ marginTop: 10 }}>Editing a changeset after submission sends it back to draft, and earlier approvals no longer count.</p>}
    </div>
  );
}
