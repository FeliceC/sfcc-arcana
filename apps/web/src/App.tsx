import { useCallback, useEffect, useState, type ReactNode } from "react";
import { api, ApiError, can, countDriftAlerts, type Changeset, type ChangesetItem, type Definition, type Grant, type Site, type User } from "./api";
import { Auth } from "./Auth";
import { Preferences } from "./Preferences";
import { ChangesetDetail, ChangesetList } from "./Changesets";
import { Backups } from "./Backups";
import { Access } from "./Access";
import { Account } from "./Account";
import { Rules } from "./Rules";
import { Audit } from "./Audit";
import { Connections } from "./Connections";
import { Sso } from "./Sso";
import { Drift } from "./Drift";
import { Tokens } from "./Tokens";
import { AssistantAdmin, AssistantDock } from "./Assistant";
import { Webhooks } from "./Webhooks";
import { Import } from "./Import";
import { SitesAdmin } from "./SitesAdmin";
import { I18nProvider, useI18n } from "./i18n";
import { Sidebar } from "./Sidebar";
import { live, useChanged } from "./live";
import { Presence } from "./Presence";
import { BulkOperationBanner } from "./BulkOperationBanner";

/** What the presence socket reports for a route: the page, plus the site or changeset it is about. */
function hereOf(hash: string) {
  const [, section, id] = hash.replace(/^#/, "").split("/");
  if (section === "sites" && id) return { view: "prefs", siteId: id, changesetId: null };
  if (section === "changesets" && id) return { view: "changeset", siteId: null, changesetId: id };
  return { view: section || "home", siteId: null, changesetId: null };
}

function useHash() {
  const [hash, setHash] = useState(location.hash || "#/");
  useEffect(() => {
    const on = () => setHash(location.hash || "#/");
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return [hash, (h: string) => { location.hash = h; }] as const;
}

function routeOf(hash: string, sites: Site[], lastSite: string | null) {
  const [, section, id] = hash.replace(/^#/, "").split("/");
  const site = section === "sites" ? sites.find((s) => s.id === id) : undefined;
  const currentSite = site ?? sites.find((s) => s.id === lastSite) ?? sites[0];
  return { section, id, site, currentSite };
}

async function refreshChangesetsFor(user: User, setInReview: (count: number) => void, setDraft: (draft: Draft | null) => void) {
  const list = await api.changesets();
  setInReview(list.filter((c) => c.status === "in_review").length);
  // A revert draft undoes one changeset: new edits never go into it.
  const mine = list.find((c) => c.authorId === user.id && c.status === "draft" && !c.revertsChangesetId);
  setDraft(mine ? await api.changeset(mine.id) : null);
}

type Draft = { changeset: Changeset; items: ChangesetItem[] };

export function App() {
  return <I18nProvider><Shell /></I18nProvider>;
}

function Shell() {
  const { t } = useI18n();
  const [phase, setPhase] = useState<"loading" | "setup" | "login" | "ready">("loading");
  const [me, setMe] = useState<User | null>(null);
  const [grants, setGrants] = useState<Grant[]>([]);
  const [sites, setSites] = useState<Site[]>([]);
  const [defs, setDefs] = useState<Definition[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [inReview, setInReview] = useState(0);
  const [driftAlerts, setDriftAlerts] = useState(0);
  const [demo, setDemo] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [hash, navigate] = useHash();
  const [lastSite, setLastSite] = useState<string | null>(() => { try { return localStorage.getItem("arcana.site"); } catch { return null; } });
  const rememberSite = (id: string) => { setTimeout(() => setLastSite(id)); try { localStorage.setItem("arcana.site", id); } catch { /* ignore */ } };

  const toast = useCallback((m: string) => { setToastMsg(m); setTimeout(() => setToastMsg(null), 2600); }, []);

  const refreshChangesets = useCallback(async (user: User | null = me) => {
    if (!user) return;
    await refreshChangesetsFor(user, setInReview, setDraft);
  }, [me]);

  const boot = useCallback(async () => {
    try {
      api.status().then((st) => setDemo(st.demo)).catch(() => {});
      const m = await api.me();
      setMe(m.user); setGrants(m.grants);
      if (can(m.grants, "read")) api.driftOverview().then((o) => setDriftAlerts(countDriftAlerts(o))).catch(() => {});
      const [s, d] = await Promise.all([api.sites(), api.definitions()]);
      setSites(s); setDefs(d);
      await refreshChangesetsFor(m.user, setInReview, setDraft);
      setPhase("ready");
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        const { needsSetup } = await api.status();
        setPhase(needsSetup ? "setup" : "login");
      } else throw e;
    }
  }, []);

  useEffect(() => { boot(); }, [boot]);

  const reloadCatalog = useCallback(async () => {
    const [s, d] = await Promise.all([api.sites(), api.definitions()]);
    setSites(s); setDefs(d);
    await refreshChangesets();
  }, [refreshChangesets]);

  useEffect(() => {
    // A leftover sign-in error in the address bar means nothing once signed in.
    if (phase === "ready" && location.search.includes("oidc_error")) history.replaceState(null, "", location.pathname + location.hash);
    if (phase === "ready" && me) live.start(me.id);
    else live.stop();
  }, [phase, me]);
  useEffect(() => { live.set({ ...hereOf(hash), cell: null, editing: false }); }, [hash]);
  useChanged(["changesets", "values"], () => { if (me) void refreshChangesets(); });
  useChanged(["sites", "access"], () => {
    if (!me) return;
    void reloadCatalog();
    api.me().then((m) => setGrants(m.grants)).catch(() => {});
  });

  if (phase === "loading") return null;
  if (phase !== "ready" || !me) return <Auth needsSetup={phase === "setup"} onDone={() => boot()} />;

  const { section, id, site, currentSite } = routeOf(hash, sites, lastSite);
  if (site && site.id !== lastSite) rememberSite(site.id);
  if (!section && currentSite) { navigate(`#/sites/${currentSite.id}`); return null; }

  return (
    <div className="shell">
      <a className="skip-link" href="#main-content" onClick={(e) => { e.preventDefault(); document.getElementById("main-content")?.focus(); }}>{t("nav.skipToContent")}</a>
      <Sidebar hash={hash} navigate={navigate} me={me} grants={grants} sites={sites} currentSite={currentSite}
        inReview={inReview} driftAlerts={driftAlerts} demo={demo} onLogout={async () => { await api.logout(); live.stop(); setMe(null); setPhase("login"); }} />
      <main className="main" id="main-content" tabIndex={-1}>
        <BulkOperationBanner />
        <Presence sites={sites} defs={defs} hash={hash} navigate={navigate} />
        <SectionView section={section} id={id} site={site} me={me} grants={grants} sites={sites} defs={defs} draft={draft}
          navigate={navigate} toast={toast} refreshChangesets={refreshChangesets} reloadCatalog={reloadCatalog}
          refreshGrants={() => { api.me().then((m) => setGrants(m.grants)); }} onDriftAlerts={setDriftAlerts} />
      </main>
      {grants.length > 0 && <AssistantDock navigate={navigate} site={currentSite?.sfccSiteId} />}
      {toastMsg && <div className="toast" role="status">{toastMsg}</div>}
    </div>
  );
}

function SectionView({ section, id, site, me, grants, sites, defs, draft, navigate, toast, refreshChangesets, reloadCatalog, refreshGrants, onDriftAlerts }: {
  section: string | undefined; id: string | undefined; site: Site | undefined; me: User; grants: Grant[]; sites: Site[]; defs: Definition[];
  draft: Draft | null; navigate: (hash: string) => void; toast: (message: string) => void;
  refreshChangesets: () => Promise<void>; reloadCatalog: () => Promise<void>; refreshGrants: () => void; onDriftAlerts: (count: number) => void;
}) {
  const { t } = useI18n();
  const isAdmin = can(grants, "admin");
  if (section === "sites" && site) {
    return <Preferences key={site.id} site={site} sites={sites} defs={defs} me={me} grants={grants} draft={draft}
      onDraftChange={() => refreshChangesets()} navigate={navigate} toast={toast} />;
  }
  const routes: Record<string, { allowed: boolean; render: () => ReactNode }> = {
    changesets: {
      allowed: true,
      render: () => id
        ? <ChangesetDetail key={id} id={id} me={me} grants={grants} sites={sites} defs={defs} onChange={() => refreshChangesets()} toast={toast} />
        : <ChangesetList navigate={navigate} me={me} />,
    },
    import: { allowed: can(grants, "edit"), render: () => <Import sites={sites} defs={defs} isAdmin={isAdmin} navigate={navigate} onDone={reloadCatalog} /> },
    "manage-sites": { allowed: can(grants, "manage_sites"), render: () => <SitesAdmin sites={sites} isAdmin={isAdmin} onChanged={reloadCatalog} toast={toast} navigate={navigate} /> },
    drift: { allowed: can(grants, "read"), render: () => <Drift grants={grants} navigate={navigate} toast={toast} onAlerts={onDriftAlerts} /> },
    "assistant-settings": { allowed: isAdmin, render: () => <AssistantAdmin toast={toast} /> },
    account: { allowed: true, render: () => <Account toast={toast} /> },
    tokens: { allowed: grants.length > 0, render: () => <Tokens toast={toast} /> },
    backups: { allowed: true, render: () => <Backups toast={toast} sites={sites} grants={grants} navigate={navigate} /> },
    access: { allowed: isAdmin, render: () => <Access me={me} sites={sites} defs={defs} toast={toast} onChanged={refreshGrants} /> },
    rules: { allowed: isAdmin, render: () => <Rules sites={sites} defs={defs} toast={toast} /> },
    connections: { allowed: isAdmin, render: () => <Connections toast={toast} /> },
    webhooks: { allowed: isAdmin, render: () => <Webhooks toast={toast} /> },
    sso: { allowed: isAdmin, render: () => <Sso toast={toast} /> },
    audit: { allowed: isAdmin, render: () => <Audit sites={sites} defs={defs} /> },
  };
  const route = section && Object.hasOwn(routes, section) ? routes[section] : undefined;
  if (route?.allowed) return route.render();
  if (grants.length === 0) {
    return <div className="page"><div className="page-head"><div><h1>{t("auth.noRoleTitle")}</h1><p style={{ maxWidth: "60ch" }}>{t("auth.noRoleText")}</p></div></div></div>;
  }
  return <div className="page"><p className="note">{t("nav.noSites")}</p></div>;
}