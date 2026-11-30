import { useCallback, useEffect, useState } from "react";
import { api, ApiError, can, type Changeset, type ChangesetItem, type Definition, type Grant, type Site, type User } from "./api";
import { Auth } from "./Auth";
import { Preferences } from "./Preferences";
import { ChangesetDetail, ChangesetList } from "./Changesets";
import { Backups } from "./Backups";
import { Access } from "./Access";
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
  const [draft, setDraft] = useState<{ changeset: Changeset; items: ChangesetItem[] } | null>(null);
  const [inReview, setInReview] = useState(0);
  const [demo, setDemo] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [hash, navigate] = useHash();
  const [lastSite, setLastSite] = useState<string | null>(() => { try { return localStorage.getItem("arcana.site"); } catch { return null; } });
  const rememberSite = (id: string) => { setTimeout(() => setLastSite(id)); try { localStorage.setItem("arcana.site", id); } catch { /* ignore */ } };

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

  const [, section, id] = hash.replace(/^#/, "").split("/");
  const site = section === "sites" ? sites.find((s) => s.id === id) : undefined;
  if (site && site.id !== lastSite) rememberSite(site.id);
  const currentSite = site ?? sites.find((s) => s.id === lastSite) ?? sites[0];
  if (!section && sites[0]) { navigate(`#/sites/${(sites.find((x) => x.id === lastSite) ?? sites[0]).id}`); return null; }

  const isAdmin = can(grants, "admin");
  let view;
  if (section === "sites" && site) {
    view = <Preferences key={site.id} site={site} defs={defs} me={me} grants={grants} draft={draft}
      onDraftChange={() => refreshChangesets()} navigate={navigate} toast={toast} />;
  } else if (section === "changesets" && id) {
    view = <ChangesetDetail key={id} id={id} me={me} grants={grants} sites={sites} defs={defs} onChange={() => refreshChangesets()} toast={toast} />;
  } else if (section === "changesets") {
    view = <ChangesetList navigate={navigate} me={me} />;
  } else if (section === "import" && can(grants, "edit")) {
    view = <Import sites={sites} defs={defs} isAdmin={isAdmin} navigate={navigate} onDone={reloadCatalog} />;
  } else if (section === "manage-sites" && can(grants, "manage_sites")) {
    view = <SitesAdmin sites={sites} isAdmin={isAdmin} onChanged={reloadCatalog} toast={toast} navigate={navigate} />;
  } else if (section === "drift" && can(grants, "read")) {
    view = <Drift grants={grants} navigate={navigate} toast={toast} />;
  } else if (section === "assistant-settings" && isAdmin) {
    view = <AssistantAdmin toast={toast} />;
  } else if (section === "tokens" && grants.length > 0) {
    view = <Tokens toast={toast} />;
  } else if (section === "backups") {
    view = <Backups toast={toast} sites={sites} grants={grants} navigate={navigate} />;
  } else if (section === "access" && isAdmin) {
    view = <Access me={me} sites={sites} defs={defs} toast={toast} onChanged={() => { api.me().then((m) => setGrants(m.grants)); }} />;
  } else if (section === "rules" && isAdmin) {
    view = <Rules sites={sites} defs={defs} toast={toast} />;
  } else if (section === "connections" && isAdmin) {
    view = <Connections toast={toast} />;
  } else if (section === "webhooks" && isAdmin) {
    view = <Webhooks toast={toast} />;
  } else if (section === "sso" && isAdmin) {
    view = <Sso toast={toast} />;
  } else if (section === "audit" && isAdmin) {
    view = <Audit sites={sites} defs={defs} />;
  } else if (grants.length === 0) {
    view = <div className="page"><div className="page-head"><div><h1>{t("auth.noRoleTitle")}</h1><p style={{ maxWidth: "60ch" }}>{t("auth.noRoleText")}</p></div></div></div>;
  } else {
    view = <div className="page"><p className="note">{t("nav.noSites")}</p></div>;
  }

  return (
    <div className="shell">
      <Sidebar hash={hash} navigate={navigate} me={me} grants={grants} sites={sites} currentSite={currentSite}
        inReview={inReview} demo={demo} onLogout={async () => { await api.logout(); live.stop(); setMe(null); setPhase("login"); }} />
      <main className="main">
        <BulkOperationBanner />
        <Presence sites={sites} defs={defs} hash={hash} navigate={navigate} />
        {view}
      </main>
      {grants.length > 0 && <AssistantDock navigate={navigate} site={currentSite?.sfccSiteId} />}
      {toastMsg && <div className="toast" role="status">{toastMsg}</div>}
    </div>
  );
}
