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

interface SentenceContext {
  entry: AuditEntry; details: D; locale: string;
  t: ReturnType<typeof useI18n>["t"];
  definitionById: Map<string, Definition>; siteById: Map<string, Site>;
}

const SENTENCE_VARIABLES: Record<string, (context: SentenceContext) => Record<string, string | number>> = {
  "changeset.item_set": ({ details, t, definitionById, siteById }) => ({
    attr: definitionById.get(String(details.definitionId))?.attributeId ?? t("audit.removed"),
    site: siteById.get(String(details.siteId))?.name ?? t("audit.siteRemoved"),
    inst: t(`inst.${String(details.instanceType)}` as MessageKey),
  }),
  "changeset.published": ({ details }) => ({ n: Number(details.items ?? 0) }),
  "changeset.scheduled": ({ details, locale }): Record<string, string> => (details.at ? { at: formatDate(String(details.at), locale) } : {}),
  "auth.login_failed": ({ details }) => ({ email: String(details.email ?? "") }),
  "site.deleted": ({ details }) => ({ name: String(details.name ?? details.sfccSiteId ?? "") }),
  "import.xml": ({ details }) => ({ file: String(details.file ?? "XML") }),
  "export.xml": ({ details }) => ({ sites: Array.isArray(details.sites) ? details.sites.join(", ") : "" }),
  "backup.created": ({ entry, details, t }) => ({
    trigger: t(`backup.trigger.${String(details.trigger ?? entry.targetLabel ?? "manual")}` as MessageKey),
  }),
};

function dayHeads(rows: AuditEntry[], dayOf: (row: AuditEntry) => string): (string | null)[] {
  const days = rows.map(dayOf);
  return days.map((day, index) => (day !== (index === 0 ? "" : days[index - 1]) ? day : null));
}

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
    case "changeset.scheduled": case "changeset.waiting_for_release": return { kind: "work", key: "audit.st.scheduled" };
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
    const variablesOf = Object.hasOwn(SENTENCE_VARIABLES, e.action) ? SENTENCE_VARIABLES[e.action] : undefined;
    const extra = variablesOf?.({ entry: e, details: d, locale, t, definitionById: defById, siteById }) ?? {};
    const s = t(key, { target, ...extra });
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

  const heads = dayHeads(shown, (r) => dayLabel(r.createdAt, locale, t("audit.today"), t("audit.yesterday")));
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
              {shown.map((r, index) => {
                const head = heads[index];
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
