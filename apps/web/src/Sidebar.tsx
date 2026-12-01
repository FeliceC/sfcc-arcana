import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { can, type Grant, type Site, type User } from "./api";
import { useI18n } from "./i18n";
import type { MessageKey } from "./i18n/en";
import { Seal } from "./Seal";
import { Avatar } from "./ui";
import { LangSwitch } from "./LangSwitch";

const I = {
  prefs: <path d="M3 4.5h10M3 8h10M3 11.5h6" />,
  changesets: <><path d="M4 2.5h5l3 3v8H4z" /><path d="M9 2.5v3h3" /></>,
  import: <><path d="M8 2.5v7m0 0-3-3m3 3 3-3" /><path d="M3 10.5v2a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1v-2" /></>,
  backups: <><ellipse cx="8" cy="4" rx="5" ry="1.8" /><path d="M3 4v8c0 1 2.2 1.8 5 1.8s5-.8 5-1.8V4" /><path d="M3 8c0 1 2.2 1.8 5 1.8S13 9 13 8" /></>,
  sites: <><rect x="2.5" y="3" width="11" height="10" rx="1.5" /><path d="M2.5 6h11" /></>,
  connections: <><path d="M6 10 10 6" /><path d="M7.5 4.5 9 3a2.5 2.5 0 0 1 3.5 3.5L11 8" /><path d="M8.5 11.5 7 13a2.5 2.5 0 0 1-3.5-3.5L5 8" /></>,
  access: <><circle cx="6" cy="5.5" r="2.3" /><path d="M2 13c.4-2.2 2-3.5 4-3.5s3.6 1.3 4 3.5" /><path d="M10.5 3.5a2.2 2.2 0 0 1 0 4.2M12 9.8c1 .5 1.8 1.6 2 3.2" /></>,
  rules: <><path d="M8 1.8 13 4v3.6c0 3-2.1 5.4-5 6.6-2.9-1.2-5-3.6-5-6.6V4z" /><path d="m5.8 8 1.6 1.6 3-3.2" /></>,
  audit: <><circle cx="8" cy="8" r="5.5" /><path d="M8 5v3l2 1.5" /></>,
  assistant: <><path d="M3 4.5A1.5 1.5 0 0 1 4.5 3h7A1.5 1.5 0 0 1 13 4.5v5a1.5 1.5 0 0 1-1.5 1.5H7l-3 2.5V11h0A1 1 0 0 1 3 10z" /></>,
  tokens: <><circle cx="5.5" cy="10.5" r="2.5" /><path d="m7.3 8.7 5.2-5.2M10.5 5.5l1.5 1.5" /></>,
  drift: <><path d="M2.5 8h2l1.5-4 3 8 1.5-4h3" /></>,
  sso: <><circle cx="5.5" cy="8" r="2.5" /><path d="M8 8h6M12 8v2.5M14 8v2" /></>,
  webhooks: <><circle cx="4" cy="11.5" r="1.8" /><circle cx="12" cy="11.5" r="1.8" /><circle cx="8" cy="4" r="1.8" /><path d="M7 5.6 4.9 9.9M9 5.6l2.1 4.3M5.8 11.5h4.4" /></>,
  logout: <><path d="M6 13.5H3.5a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1H6" /><path d="M10 11l3-3-3-3M13 8H6" /></>,
  chevron: <path d="m4.5 6.25 3.5 3.5 3.5-3.5" />,
  check: <path d="m4 8.4 2.6 2.6L12 5.4" />,
  menu: <path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11" />,
  close: <path d="m4 4 8 8M12 4l-8 8" />,
};
const Icon = ({ d }: { d: ReactNode }) => <svg className="ico" viewBox="0 0 16 16" aria-hidden="true">{d}</svg>;

export function Sidebar({ hash, navigate, me, grants, sites, currentSite, inReview, driftAlerts, demo, onLogout }: {
  hash: string; navigate: (h: string) => void; me: User; grants: Grant[]; sites: Site[]; currentSite: Site | undefined;
  inReview: number; driftAlerts: number; demo: boolean; onLogout: () => void;
}) {
  const { t, plural } = useI18n();
  const [open, setOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const go = (h: string) => { setMenuOpen(false); navigate(h); };
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", close); document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", esc); };
  }, [open]);

  const isAdmin = can(grants, "admin");
  const item = (h: string, icon: keyof typeof I, label: string, opts: { active?: boolean; badge?: ReactNode } = {}) => {
    const active = opts.active ?? (hash === h || hash.startsWith(h + "/"));
    return (
      <a href={h} className={`nav-item${active ? " is-on" : ""}`} aria-current={active ? "page" : undefined}
        onClick={(e) => { e.preventDefault(); go(h); }}>
        <Icon d={I[icon]} /><span>{label}</span>{opts.badge}
      </a>
    );
  };

  return (
    <aside className="rail" data-menu-open={menuOpen}>
      <div className="rail-top">
        <div className="brand"><Seal />sfcc-arcana</div>
        <MenuButton open={menuOpen} onToggle={() => setMenuOpen(!menuOpen)} />
      </div>
      <div className="rail-body" id="rail-body">
        {sites.length > 0 && (
          <SiteSwitch sites={sites} currentSite={currentSite} open={open} setOpen={setOpen} boxRef={box}
            canManageSites={can(grants, "manage_sites")} navigate={go} />
        )}

        <nav className="nav-group" aria-label={t("side.work")}>
          {currentSite && item(`#/sites/${currentSite.id}`, "prefs", t("side.prefs" as MessageKey), { active: hash.startsWith("#/sites/") })}
          {grants.length > 0 && item("#/changesets", "changesets", t("nav.changesets"), {
            active: hash.startsWith("#/changesets"),
            badge: inReview > 0 ? <em className="nav-badge" title={t("nav.toReview", { n: inReview })}>{inReview}</em> : null,
          })}
          {can(grants, "edit") && item("#/import", "import", t("nav.import"))}
          {can(grants, "read") && item("#/drift", "drift", t("nav.drift"), {
            badge: driftAlerts > 0 ? <em className="nav-badge" title={plural("nav.driftAlerts", driftAlerts)}>{driftAlerts}</em> : null,
          })}
          {grants.length > 0 && item("#/tokens", "tokens", t("nav.tokens"))}
          {(can(grants, "backup") || can(grants, "restore")) && item("#/backups", "backups", t("nav.backups"))}
        </nav>

        {isAdmin && (
          <nav className="nav-group" aria-label={t("nav.admin")}>
            <div className="nav-label">{t("nav.admin")}</div>
            {item("#/manage-sites", "sites", t("nav.manageSites"))}
            {item("#/connections", "connections", t("nav.connections"))}
            {item("#/access", "access", t("nav.access"))}
            {item("#/sso", "sso", t("nav.sso"))}
            {item("#/assistant-settings", "assistant", t("nav.assistantSettings"))}
            {item("#/rules", "rules", t("nav.rules"))}
            {item("#/webhooks", "webhooks", t("nav.webhooks"))}
            {item("#/audit", "audit", t("nav.audit"))}
          </nav>
        )}
        {!isAdmin && can(grants, "manage_sites") && (
          <nav className="nav-group" aria-label={t("nav.admin")}>
            <div className="nav-label">{t("nav.admin")}</div>
            {item("#/manage-sites", "sites", t("nav.manageSites"))}
          </nav>
        )}

        <div className="rail-foot">
          {demo && <div className="demo" title={t("nav.demo")}><span className="dot" />{t("nav.demo")}</div>}
          <div className="me-card">
            <Avatar name={me.displayName} />
            <a href="#/account" className="me-text" onClick={() => setMenuOpen(false)} title={t("account.title")} style={{ color: "inherit", textDecoration: "none", flex: 1 }}><b>{me.displayName}</b><small className="mono">{me.email}</small></a>
            <button type="button" className="icon-btn" onClick={onLogout} aria-label={t("auth.signOut")} title={t("auth.signOut")}><Icon d={I.logout} /></button>
          </div>
          <LangSwitch />
        </div>
      </div>
    </aside>
  );
}
/** Shown only on narrow screens, where the sidebar folds away behind it. */
function MenuButton({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  const { t } = useI18n();
  return (
    <button type="button" className="icon-btn rail-menu" aria-expanded={open} aria-controls="rail-body"
      aria-label={t("nav.menu")} onClick={onToggle}><Icon d={open ? I.close : I.menu} /></button>
  );
}

function SiteSwitch({ sites, currentSite, open, setOpen, boxRef, canManageSites, navigate }: {
  sites: Site[]; currentSite: Site | undefined; open: boolean; setOpen: (open: boolean) => void;
  boxRef: RefObject<HTMLDivElement | null>; canManageSites: boolean; navigate: (h: string) => void;
}) {
  const { t } = useI18n();
  return (
    <div className="site-switch" ref={boxRef}>
      <button type="button" className="site-current" aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="site-badge" aria-hidden="true">{(currentSite?.sfccSiteId ?? "?").slice(0, 2).toUpperCase()}</span>
        <span className="site-text"><small>{t("side.site")}</small><b>{currentSite?.name ?? t("side.pickSite")}</b></span>
        <Icon d={I.chevron} />
      </button>
      {open && (
        <div className="site-menu" role="listbox" aria-label={t("side.site")}>
          {sites.map((s) => (
            <button key={s.id} type="button" role="option" aria-selected={s.id === currentSite?.id}
              onClick={() => { setOpen(false); navigate(`#/sites/${s.id}`); }}>
              <span className="site-badge" aria-hidden="true">{s.sfccSiteId.slice(0, 2).toUpperCase()}</span>
              <span className="site-text"><b>{s.name}</b><small className="mono">{s.sfccSiteId}</small></span>
              {s.id === currentSite?.id && <Icon d={I.check} />}
            </button>
          ))}
          {canManageSites && (
            <a href="#/manage-sites" className="site-manage" onClick={(e) => { e.preventDefault(); setOpen(false); navigate("#/manage-sites"); }}>{t("side.manageSites")}</a>
          )}
        </div>
      )}
    </div>
  );
}