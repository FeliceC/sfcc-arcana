import { useCallback, useEffect, useState } from "react";
import { api, ApiError, can, type Changeset, type ChangesetItem, type Definition, type Grant, type Site, type User } from "./api";
import { Auth } from "./Auth";
import { Seal } from "./Seal";
import { Preferences } from "./Preferences";
import { ChangesetDetail, ChangesetList } from "./Changesets";
import { Backups } from "./Backups";
import { Access } from "./Access";
import { Rules } from "./Rules";
import { Audit } from "./Audit";
import { Connections } from "./Connections";
import { Import } from "./Import";
import { SitesAdmin } from "./SitesAdmin";
import { I18nProvider, useI18n } from "./i18n";
import { LangSwitch } from "./LangSwitch";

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

  if (phase === "loading") return null;
  if (phase !== "ready" || !me) return <Auth needsSetup={phase === "setup"} onDone={() => boot()} />;

  const [, section, id] = hash.replace(/^#/, "").split("/");
  const site = section === "sites" ? sites.find((s) => s.id === id) : undefined;
  if (!section && sites[0]) { navigate(`#/sites/${sites[0].id}`); return null; }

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
    view = <Import sites={sites} navigate={navigate} onDone={reloadCatalog} />;
  } else if (section === "manage-sites" && can(grants, "manage_sites")) {
    view = <SitesAdmin sites={sites} onChanged={reloadCatalog} toast={toast} navigate={navigate} />;
  } else if (section === "backups") {
    view = <Backups toast={toast} />;
  } else if (section === "access" && isAdmin) {
    view = <Access me={me} sites={sites} defs={defs} toast={toast} onChanged={() => { api.me().then((m) => setGrants(m.grants)); }} />;
  } else if (section === "rules" && isAdmin) {
    view = <Rules sites={sites} defs={defs} toast={toast} />;
  } else if (section === "connections" && isAdmin) {
    view = <Connections toast={toast} />;
  } else if (section === "audit" && isAdmin) {
    view = <Audit sites={sites} defs={defs} />;
  } else {
    view = <div className="page"><p className="note">{t("nav.noSites")}</p></div>;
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
          <h6>{t("nav.sites")}</h6>
          <nav>{sites.map((s) => <span key={s.id}>{link(`#/sites/${s.id}`, s.name)}</span>)}</nav>
        </div>
        <div>
          <h6>{t("nav.workflow")}</h6>
          <nav>
            {link("#/changesets", t("nav.changesets"), inReview > 0 ? <span className="count">{t("nav.toReview", { n: inReview })}</span> : null)}
            {can(grants, "edit") && link("#/import", t("nav.import"))}
            {can(grants, "backup") && link("#/backups", t("nav.backups"))}
          </nav>
        </div>
        {isAdmin && (
          <div>
            <h6>{t("nav.admin")}</h6>
            <nav>
              {link("#/manage-sites", t("nav.manageSites"))}
              {link("#/connections", t("nav.connections"))}
              {link("#/access", t("nav.access"))}
              {link("#/rules", t("nav.rules"))}
              {link("#/audit", t("nav.audit"))}
            </nav>
          </div>
        )}
        {demo && <div><span className="demo">{t("nav.demo")}</span></div>}
        <div className="me">
          <div style={{ fontWeight: 600 }}>{me.displayName}</div>
          <div className="mono muted" style={{ fontSize: 12 }}>{me.email}</div>
          <button onClick={async () => { await api.logout(); setMe(null); setPhase("login"); }}>{t("auth.signOut")}</button>
          <div style={{ marginTop: 10 }}><LangSwitch /></div>
        </div>
      </aside>
      <main className="main">{view}</main>
      {toastMsg && <div className="toast" role="status">{toastMsg}</div>}
    </div>
  );
}
