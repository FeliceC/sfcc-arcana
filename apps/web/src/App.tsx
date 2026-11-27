import { useCallback, useEffect, useState } from "react";
import { api, ApiError, can, type Changeset, type ChangesetItem, type Definition, type Grant, type Site, type User } from "./api";
import { Auth } from "./Auth";
import { Seal } from "./Seal";
import { Preferences } from "./Preferences";
import { ChangesetDetail, ChangesetList } from "./Changesets";
import { Backups } from "./Backups";

function useHash() {
  const [hash, setHash] = useState(location.hash || "#/");
  useEffect(() => {
    const on = () => setHash(location.hash || "#/");
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return [hash, (h: string) => { location.hash = h; }] as const;
}

export function App() {
  const [phase, setPhase] = useState<"loading" | "setup" | "login" | "ready">("loading");
  const [me, setMe] = useState<User | null>(null);
  const [grants, setGrants] = useState<Grant[]>([]);
  const [sites, setSites] = useState<Site[]>([]);
  const [defs, setDefs] = useState<Definition[]>([]);
  const [draft, setDraft] = useState<{ changeset: Changeset; items: ChangesetItem[] } | null>(null);
  const [inReview, setInReview] = useState(0);
  const [demo, setDemo] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [hash, navigate] = useHash();

  const toast = useCallback((m: string) => { setToastMsg(m); setTimeout(() => setToastMsg(null), 2600); }, []);

  const refreshChangesets = useCallback(async (user: User | null = me) => {
    if (!user) return;
    const list = await api.changesets();
    setInReview(list.filter((c) => c.status === "in_review").length);
    const mine = list.find((c) => c.authorId === user.id && c.status === "draft");
    setDraft(mine ? await api.changeset(mine.id) : null);
  }, [me]);

  const boot = useCallback(async () => {
    try {
      api.status().then((st) => setDemo(st.demo)).catch(() => {});
      const m = await api.me();
      setMe(m.user); setGrants(m.grants);
      const [s, d] = await Promise.all([api.sites(), api.definitions()]);
      setSites(s); setDefs(d);
      await refreshChangesets(m.user);
      setPhase("ready");
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        const { needsSetup } = await api.status();
        setPhase(needsSetup ? "setup" : "login");
      } else throw e;
    }
  }, [refreshChangesets]);

  useEffect(() => { boot(); }, []);

  if (phase === "loading") return null;
  if (phase !== "ready" || !me) return <Auth needsSetup={phase === "setup"} onDone={() => boot()} />;

  const [, section, id] = hash.replace(/^#/, "").split("/");
  const site = section === "sites" ? sites.find((s) => s.id === id) : undefined;
  if (!section && sites[0]) { navigate(`#/sites/${sites[0].id}`); return null; }

  let view;
  if (section === "sites" && site) {
    view = <Preferences key={site.id} site={site} defs={defs} me={me} grants={grants} draft={draft}
      onDraftChange={() => refreshChangesets()} navigate={navigate} toast={toast} />;
  } else if (section === "changesets" && id) {
    view = <ChangesetDetail key={id} id={id} me={me} grants={grants} sites={sites} defs={defs} onChange={() => refreshChangesets()} toast={toast} />;
  } else if (section === "changesets") {
    view = <ChangesetList navigate={navigate} />;
  } else if (section === "backups") {
    view = <Backups toast={toast} />;
  } else {
    view = <div className="page"><p className="note">No sites yet. They will be imported from SFCC once a sandbox is connected.</p></div>;
  }

  const link = (h: string, label: string, extra?: React.ReactNode) => (
    <a href={h} aria-current={hash === h || (h !== "#/changesets" && hash.startsWith(h + "/")) || (h === "#/changesets" && hash.startsWith("#/changesets")) ? "page" : undefined}
      onClick={(e) => { e.preventDefault(); navigate(h); }}>{label}{extra}</a>
  );

  return (
    <div className="shell">
      <aside className="rail">
        <div className="brand"><Seal />sfcc-arcana</div>
        <div>
          <h6>Sites</h6>
          <nav>{sites.map((s) => <span key={s.id}>{link(`#/sites/${s.id}`, s.name)}</span>)}</nav>
        </div>
        <div>
          <h6>Workflow</h6>
          <nav>
            {link("#/changesets", "Changesets", inReview > 0 ? <span className="count">{inReview} to review</span> : null)}
            {can(grants, "backup") && link("#/backups", "Backups")}
          </nav>
        </div>
        {demo && <div><span className="demo">Demo data, no SFCC</span></div>}
        <div className="me">
          <div style={{ fontWeight: 600 }}>{me.displayName}</div>
          <div className="mono muted" style={{ fontSize: 12 }}>{me.email}</div>
          <button onClick={async () => { await api.logout(); setMe(null); setPhase("login"); }}>Sign out</button>
        </div>
      </aside>
      <main className="main">{view}</main>
      {toastMsg && <div className="toast" role="status">{toastMsg}</div>}
    </div>
  );
}
