import { useEffect, useRef, useState } from "react";
import type { Definition, Site } from "./api";
import { useI18n } from "./i18n";
import type { MessageKey } from "./i18n/en";
import { usePeers, type Peer } from "./live";
import { Avatar } from "./ui";

const VIEW_LABEL: Record<string, MessageKey> = {
  prefs: "side.prefs", changesets: "nav.changesets", changeset: "live.changeset", import: "nav.import",
  backups: "nav.backups", "manage-sites": "nav.manageSites", connections: "nav.connections",
  access: "nav.access", rules: "nav.rules", audit: "nav.audit",
};

export function hrefOf(p: Peer): string | null {
  if (p.view === "prefs" && p.siteId) return `#/sites/${p.siteId}`;
  if (p.view === "changeset" && p.changesetId) return `#/changesets/${p.changesetId}`;
  if (p.view in VIEW_LABEL) return `#/${p.view}`;
  return null;
}

/** Who else is in the app right now, Figma-style: an avatar stack top right; the people on your page come first. */
export function Presence({ sites, defs, hash, navigate }: { sites: Site[]; defs: Definition[]; hash: string; navigate: (h: string) => void }) {
  const { t } = useI18n();
  const { peers, connected } = usePeers();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", close); document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", esc); };
  }, [open]);

  const here = (p: Peer) => { const h = hrefOf(p); return h !== null && (hash === h || hash.startsWith(h + "/")); };
  const sorted = [...peers].sort((a, b) => Number(here(b)) - Number(here(a)) || a.name.localeCompare(b.name));
  const nearby = sorted.filter(here).length;
  const where = (p: Peer) => {
    if (p.view === "elsewhere" || !(p.view in VIEW_LABEL)) return t("live.elsewhere");
    const page = t(VIEW_LABEL[p.view]!);
    const site = p.siteId ? sites.find((s) => s.id === p.siteId)?.name : undefined;
    let out = site ? `${page} · ${site}` : page;
    if (p.cell) {
      const [defId, inst] = p.cell.split("|");
      const def = defs.find((d) => d.id === defId);
      if (def) out += ` · ${def.attributeId} (${t(`inst.${inst}` as MessageKey)})`;
    }
    return out;
  };
  const shown = sorted.slice(0, 4);

  return (
    <div className="presence" ref={box}>
      <span className={`live-dot${connected ? " on" : ""}`} title={connected ? t("live.connected") : t("live.reconnecting")} />
      {peers.length === 0 ? (
        <span className="presence-alone">{connected ? t("live.alone") : t("live.reconnecting")}</span>
      ) : (
        <button type="button" className="presence-stack" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(!open)}
          aria-label={t("live.online", { n: peers.length })}
          title={nearby ? t("live.onlineHere", { n: peers.length, here: nearby }) : t("live.online", { n: peers.length })}>
          {shown.map((p) => (
            <span key={p.userId} className={`presence-av${here(p) ? " here" : ""}${p.editing ? " editing" : ""}`}><Avatar name={p.name} /></span>
          ))}
          {peers.length > shown.length && <span className="presence-more">+{peers.length - shown.length}</span>}
        </button>
      )}
      {open && (
        <div className="presence-menu" role="dialog" aria-label={t("live.online", { n: peers.length })}>
          <div className="perm-label">{t("live.online", { n: peers.length })}</div>
          {sorted.map((p) => {
            const h = hrefOf(p);
            return (
              <div key={p.userId} className="presence-row">
                <Avatar name={p.name} />
                <span className="presence-text">
                  <b>{p.name}{p.tabs > 1 && <small className="muted"> · {t("live.tabs", { n: p.tabs })}</small>}</b>
                  <small>{p.editing ? t("live.editingIn", { where: where(p) }) : where(p)}{here(p) ? ` · ${t("live.withYou")}` : ""}</small>
                </span>
                {h && !here(p) && <button type="button" className="btn ghost" onClick={() => { setOpen(false); navigate(h); }}>{t("live.go")}</button>}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
