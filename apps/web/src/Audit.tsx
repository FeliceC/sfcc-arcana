import { Fragment, useEffect, useMemo, useState } from "react";
import { api, type AuditEntry, type Definition, type Site } from "./api";
import { useI18n, formatDate } from "./i18n";
import type { MessageKey } from "./i18n/en";
import { Avatar, Chip, SideItem, Win, ago, dayLabel, type ChipKind } from "./ui";

type Cat = "all" | "changesets" | "secrets" | "signins" | "people" | "sfcc" | "backups";
const CATS: Cat[] = ["all", "changesets", "secrets", "signins", "people", "sfcc", "backups"];

function category(action: string): Exclude<Cat, "all"> {
  const p = action.split(".")[0];
  if (p === "changeset") return "changesets";
  if (p === "secret") return "secrets";
  if (p === "auth" || p === "setup") return "signins";
  if (p === "user" || p === "role" || p === "policies") return "people";
  if (p === "environment" || p === "export" || p === "import" || p === "site") return "sfcc";
  return "backups";
}

type D = Record<string, unknown>;

/** What a row's chip says: failures and refusals stand out, a shown secret is marked, the rest is quiet. */
function outcome(e: AuditEntry): { kind: ChipKind; key: MessageKey } {
  const d = (e.details ?? {}) as D;
  switch (e.action) {
    case "auth.login_failed": return { kind: "bad", key: "audit.st.failed" };
    case "secret.reveal_denied": return { kind: "bad", key: "audit.st.denied" };
    case "changeset.scheduled_failed": return { kind: "bad", key: "audit.st.failed" };
    case "changeset.rejected": return { kind: "bad", key: "audit.st.rejected" };
    case "environment.tested": return d.ok ? { kind: "done", key: "audit.st.ok" } : { kind: "bad", key: "audit.st.failed" };
    case "secret.revealed": return { kind: "you", key: "audit.st.shown" };
    case "changeset.approved": case "changeset.published": case "changeset.scheduled_published":
      return { kind: "done", key: "audit.st.done" };
    case "changeset.scheduled": return { kind: "work", key: "audit.st.scheduled" };
    default: return { kind: "plain", key: `audit.cat.${category(e.action)}` as MessageKey };
  }
}

export function Audit({ sites, defs }: { sites: Site[]; defs: Definition[] }) {
  const { t, locale } = useI18n();
  const [rows, setRows] = useState<AuditEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cat, setCat] = useState<Cat>("all");
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => { api.audit().then(setRows).catch((e) => setError(e.message)); }, []);

  const defById = useMemo(() => new Map(defs.map((d) => [d.id, d])), [defs]);
  const siteById = useMemo(() => new Map(sites.map((s) => [s.id, s])), [sites]);

  function sentence(e: AuditEntry): string {
    const d = (e.details ?? {}) as D;
    const target = e.targetLabel ?? (d.sfccSiteId ? String(d.sfccSiteId) : t("audit.removed"));
    const key = `audit.ev.${e.action}` as MessageKey;
    const vars: Record<string, string | number> = { target };
    if (e.action === "changeset.item_set") {
      vars.attr = defById.get(String(d.definitionId))?.attributeId ?? t("audit.removed");
      vars.site = siteById.get(String(d.siteId))?.name ?? t("audit.siteRemoved");
      vars.inst = t(`inst.${String(d.instanceType)}` as MessageKey);
    }
    if (e.action === "changeset.published") vars.n = Number(d.items ?? 0);
    if (e.action === "changeset.scheduled" && d.at) vars.at = formatDate(String(d.at), locale);
    if (e.action === "auth.login_failed") vars.email = String(d.email ?? "");
    if (e.action === "site.deleted") vars.name = String(d.name ?? d.sfccSiteId ?? "");
    if (e.action === "import.xml") vars.file = String(d.file ?? "XML");
    if (e.action === "export.xml") vars.sites = Array.isArray(d.sites) ? d.sites.join(", ") : "";
    if (e.action === "backup.created") vars.trigger = t(`backup.trigger.${String(d.trigger ?? e.targetLabel ?? "manual")}` as MessageKey);
    const s = t(key, vars);
    return s === key ? e.action : s;
  }

  const counts = useMemo(() => {
    const c = new Map<Cat, number>([["all", rows?.length ?? 0]]);
    for (const r of rows ?? []) c.set(category(r.action), (c.get(category(r.action)) ?? 0) + 1);
    return c;
  }, [rows]);

  const shown = (rows ?? []).filter((r) => {
    if (cat !== "all" && category(r.action) !== cat) return false;
    if (!q.trim()) return true;
    const hay = `${r.actor ?? ""} ${sentence(r)} ${r.targetLabel ?? ""} ${r.ip ?? ""}`.toLowerCase();
    return hay.includes(q.trim().toLowerCase());
  });

  let lastDay = "";
  return (
    <div className="page">
      <div className="page-head"><div><h1>{t("audit.title")}</h1><p>{t("audit.intro")}</p></div></div>
      {error && <p className="error">{error}</p>}
      <Win crumb={["sfcc-arcana", t("audit.title")]} search={q} onSearch={setQ} searchLabel={t("audit.search")}
        side={CATS.map((c) => (
          <SideItem key={c} on={cat === c} count={counts.get(c) ?? 0} onClick={() => setCat(c)}>{t(`audit.cat.${c}` as MessageKey)}</SideItem>
        ))}
        cols={<><span>{t("audit.colWho")}</span><span>{t("audit.colWhat")}</span><span>{t("audit.colStatus")}</span><span className="r">{t("audit.colWhen")}</span></>}>
        {rows === null ? <p className="win-empty">{t("common.loading")}</p>
          : shown.length === 0 ? <p className="win-empty">{t("audit.none")}</p>
          : (
            <ul className="win-rows">
              {shown.map((r) => {
                const day = dayLabel(r.createdAt, locale, t("audit.today"), t("audit.yesterday"));
                const head = day !== lastDay ? (lastDay = day) : null;
                const o = outcome(r);
                const isOpen = open === r.id;
                return (
                  <Fragment key={r.id}>
                    {head && <li className="win-day">{head}</li>}
                    <li>
                      <button type="button" className={`win-row${isOpen ? " is-sel" : ""}`} aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : r.id)}>
                        <Avatar name={r.actor} system={!r.actor} />
                        <span className="win-who">{r.actor ?? t("audit.system")}</span>
                        <span className="win-sub">{sentence(r)}</span>
                        <Chip kind={o.kind}>{t(o.key)}</Chip>
                        <time className="win-age" dateTime={r.createdAt} title={formatDate(r.createdAt, locale)}>{ago(r.createdAt, locale)}</time>
                      </button>
                      {isOpen && <Details e={r} />}
                    </li>
                  </Fragment>
                );
              })}
            </ul>
          )}
      </Win>
    </div>
  );
}

function Details({ e }: { e: AuditEntry }) {
  const { t, locale } = useI18n();
  const d = (e.details ?? {}) as D;
  const entries = Object.entries(d).filter(([, v]) => v !== undefined && v !== null && v !== "");
  return (
    <dl className="win-details">
      <dt>{t("audit.d.when")}</dt><dd>{formatDate(e.createdAt, locale)}</dd>
      <dt>{t("audit.d.event")}</dt><dd className="mono">{e.action}</dd>
      {e.ip && <><dt>{t("audit.d.ip")}</dt><dd className="mono">{e.ip}</dd></>}
      {e.target && <><dt>{t("audit.d.target")}</dt><dd className="mono">{e.targetLabel ? `${e.targetLabel} · ` : ""}{e.target}</dd></>}
      {entries.map(([k, v]) => (
        <Fragment key={k}><dt className="mono">{k}</dt><dd className="mono">{typeof v === "object" ? JSON.stringify(v) : String(v)}</dd></Fragment>
      ))}
    </dl>
  );
}
