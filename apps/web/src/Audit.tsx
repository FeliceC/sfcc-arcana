import { Fragment, useEffect, useMemo, useState } from "react";
import { api, type AuditEntry, type Definition, type Site } from "./api";
import { useI18n, formatDate } from "./i18n";
import type { MessageKey } from "./i18n/en";
import { Avatar, Chip, SideItem, Win, ago, dayLabel, type ChipKind } from "./ui";

type Cat = "all" | "changesets" | "secrets" | "signins" | "people" | "sfcc" | "backups" | "integrations";
const CATS: Cat[] = ["all", "changesets", "secrets", "signins", "people", "sfcc", "backups", "integrations"];

const CATEGORY_BY_PREFIX: Record<string, Exclude<Cat, "all">> = {
  changeset: "changesets", secret: "secrets", auth: "signins", setup: "signins",
  user: "people", role: "people", policies: "people",
  environment: "sfcc", export: "sfcc", import: "sfcc", site: "sfcc", drift: "sfcc",
  backup: "backups", restore: "backups", data: "backups",
  webhook: "integrations", token: "integrations", assistant: "integrations",
};

/** Unknown prefixes have no category: they show under "Everything" only. */
function category(action: string): Exclude<Cat, "all"> | undefined {
  const prefix = action.split(".")[0] ?? "";
  return Object.hasOwn(CATEGORY_BY_PREFIX, prefix) ? CATEGORY_BY_PREFIX[prefix] : undefined;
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
  "changeset.discarded": ({ details }) => ({ title: String(details.title ?? "") }),
  "drift.detected": ({ details }) => ({ environment: String(details.environment ?? "") }),
  "changeset.scheduled": ({ details, locale }): Record<string, string> => (details.at ? { at: formatDate(String(details.at), locale) } : {}),
  "auth.login_failed": ({ details }) => ({ email: String(details.email ?? "") }),
  "site.deleted": ({ details }) => ({ name: String(details.name ?? details.sfccSiteId ?? "") }),
  "import.xml": ({ details }) => ({ file: String(details.file ?? "XML") }),
  "import.analyzed": ({ details }) => ({ file: String(details.file ?? "XML") }),
  "export.xml": ({ details }) => ({ sites: Array.isArray(details.sites) ? details.sites.join(", ") : "" }),
  "backup.created": ({ entry, details, t }) => ({
    trigger: t(`backup.trigger.${String(details.trigger ?? entry.targetLabel ?? "manual")}` as MessageKey),
  }),
};

function dayHeads(rows: AuditEntry[], dayOf: (row: AuditEntry) => string): (string | null)[] {
  const days = rows.map(dayOf);
  return days.map((day, index) => (day !== (index === 0 ? "" : days[index - 1]) ? day : null));
}

type Outcome = { kind: ChipKind; key: MessageKey };
const FAILED: Outcome = { kind: "bad", key: "audit.st.failed" };
const DONE: Outcome = { kind: "done", key: "audit.st.done" };
const SCHEDULED: Outcome = { kind: "work", key: "audit.st.scheduled" };
const okOrFailed = (entry: AuditEntry): Outcome => ((entry.details as D | null)?.ok ? { kind: "done", key: "audit.st.ok" } : FAILED);

const OUTCOMES: Record<string, Outcome | ((entry: AuditEntry) => Outcome)> = {
  "auth.login_failed": FAILED, "auth.account_check_failed": FAILED, "drift.check_failed": FAILED,
  "changeset.scheduled_failed": FAILED, "changeset.push_failed": FAILED,
  "secret.reveal_denied": { kind: "bad", key: "audit.st.denied" },
  "changeset.rejected": { kind: "bad", key: "audit.st.rejected" },
  "secret.revealed": { kind: "you", key: "audit.st.shown" },
  "changeset.approved": DONE, "changeset.published": DONE, "changeset.scheduled_published": DONE, "changeset.pushed": DONE,
  "changeset.scheduled": SCHEDULED, "changeset.waiting_for_release": SCHEDULED,
  "changeset.expired": { kind: "work", key: "audit.st.expired" },
  "drift.detected": { kind: "work", key: "audit.st.differences" },
  "environment.tested": okOrFailed, "webhook.inbound_called": okOrFailed,
};

/** What a row's chip says: only outcomes (failures, refusals, a shown secret, done, waiting); routine events have none. */
function outcome(entry: AuditEntry): Outcome | null {
  if (!Object.hasOwn(OUTCOMES, entry.action)) return null;
  const found = OUTCOMES[entry.action]!;
  return typeof found === "function" ? found(entry) : found;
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
    const count = Number(d.items ?? d.values ?? 0);
    const values = t(count === 1 ? "cs.values1" : "cs.valuesN", { n: count });
    const s = t(key, { target, name: String(d.name ?? ""), values, ...extra });
    return s === key ? e.action : s;
  }

  const counts = useMemo(() => {
    const c = new Map<Cat, number>([["all", rows?.length ?? 0]]);
    for (const r of rows ?? []) {
      let rowCategory = category(r.action);
      if (rowCategory) c.set(rowCategory, (c.get(rowCategory) ?? 0) + 1);
    }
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
                        {o ? <Chip kind={o.kind}>{t(o.key)}</Chip> : <span />}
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
