import { useEffect, useEffectEvent, useState } from "react";
import { api, ApiError, can, formatValue, type DriftOverview, type DriftReport, type Grant } from "./api";
import { formatDate, useI18n } from "./i18n";
import type { MessageKey } from "./i18n/en";
import { Chip } from "./ui";
import { DiffValue } from "./DiffValue";

const PAGE = 100;
const pickKey = (i: { siteId: string; definitionId: string | null }) => `${i.siteId}|${i.definitionId}`;

/** What SFCC holds compared with sfcc-arcana, per connection. Nothing is changed automatically. */
export function Drift({ grants, navigate, toast }: { grants: Grant[]; navigate: (h: string) => void; toast: (m: string) => void }) {
  const { t, locale } = useI18n();
  const [overview, setOverview] = useState<DriftOverview[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [report, setReport] = useState<DriftReport | null>(null);
  const [running, setRunning] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [kind, setKind] = useState<string>("all");
  const [query, setQuery] = useState("");
  const [shown, setShown] = useState(PAGE);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const mayRun = can(grants, "publish");

  const loadOverview = () => api.driftOverview().then((o) => { setOverview(o); if (!selected && o[0]) open(o[0].environmentId); }).catch((e) => setError((e as Error).message));
  const loadInitialOverview = useEffectEvent(() => { void loadOverview(); });
  useEffect(() => { loadInitialOverview(); }, []);

  async function open(environmentId: string) {
    setSelected(environmentId); setReport(null); setPicked(new Set()); setShown(PAGE); setError(null);
    try { setReport(await api.driftReport(environmentId)); } catch (e) { setError((e as Error).message); }
  }
  async function run(environmentId: string) {
    setRunning(environmentId); setError(null);
    try { const r = await api.runDrift(environmentId); setSelected(environmentId); setReport(r); setPicked(new Set()); await loadOverview(); }
    catch (e) { setError(e instanceof ApiError ? e.message : (e as Error).message); }
    finally { setRunning(null); }
  }
  async function adopt() {
    if (!report) return;
    const picks = report.items.filter((i) => picked.has(pickKey(i))).map((i) => ({ siteId: i.siteId, definitionId: i.definitionId! }));
    try { const r = await api.adoptDrift(report.id, picks); toast(t("drift.adopted", { n: r.items })); navigate(`#/changesets/${r.changesetId}`); }
    catch (e) { setError((e as Error).message); }
  }

  if (!overview) return <div className="page">{error ? <p className="error">{error}</p> : <p className="muted">{t("common.loading")}</p>}</div>;
  if (!overview.length) return <div className="page"><h1>{t("drift.title")}</h1><p className="note">{t("drift.noConnections")}</p></div>;

  return (
    <div className="page">
      <div className="page-head"><div><h1>{t("drift.title")}</h1><p style={{ maxWidth: "70ch" }}>{t("drift.intro")}</p></div></div>
      {error && <p className="error">{error}</p>}
      <div className="drift-envs">
        {overview.map((o) => (
          <article key={o.environmentId} className={`card drift-env${selected === o.environmentId ? " is-on" : ""}`}>
            <button type="button" className="drift-env__open" onClick={() => open(o.environmentId)}>
              <h3>{o.name}</h3><span className="pill">{t(`inst.${o.kind}` as MessageKey)}</span>
              <span className="muted">{o.lastRunAt ? t("drift.lastRun", { date: formatDate(o.lastRunAt, locale) }) : t("drift.never")}</span>
              {o.differences !== null && <b className={o.differences ? "bad-text" : "ok-text"}>{o.differences ? t("drift.differences", { n: o.differences }) : t("drift.inSync")}</b>}
            </button>
            {mayRun && <button className="btn" disabled={!!running || !o.hasSecret} onClick={() => run(o.environmentId)}>
              {running === o.environmentId ? <><span className="spin" aria-hidden="true" /> {t("drift.running")}</> : t("drift.run")}</button>}
          </article>
        ))}
      </div>
      {!mayRun && <p className="hint">{t("drift.needsPublish")}</p>}

      {report && (
        <DriftReportSection report={report} kind={kind} setKind={setKind} query={query} setQuery={setQuery}
          shown={shown} setShown={setShown} picked={picked} setPicked={setPicked} onAdopt={adopt} />
      )}
    </div>
  );
}

function DriftReportSection({ report, kind, setKind, query, setQuery, shown, setShown, picked, setPicked, onAdopt }: {
  report: DriftReport; kind: string; setKind: (kind: string) => void; query: string; setQuery: (query: string) => void;
  shown: number; setShown: (shown: number) => void; picked: Set<string>; setPicked: (picked: Set<string>) => void; onAdopt: () => void;
}) {
  const { t } = useI18n();
  const q = query.trim().toLowerCase();
  const items = report.items.filter((i) => (kind === "all" || i.kind === kind) && (!q || `${i.attributeId} ${i.site} ${i.groupId}`.toLowerCase().includes(q)));
  const counts = report.items.reduce<Record<string, number>>((acc, i) => ({ ...acc, [i.kind]: (acc[i.kind] ?? 0) + 1 }), {});
  const adoptable = (i: DriftReport["items"][number]) => !!i.definitionId && i.sfcc !== undefined && (i.kind === "changed" || i.kind === "only_in_sfcc");
  return (
    <section className="imp-section">
      <p className="imp-facts"><span>{t("drift.facts", { instance: t(`inst.${report.instanceType}` as MessageKey), reads: report.reads, failed: report.failedReads })}</span>
        {report.skippedLocalized > 0 && <span>{t("drift.skippedLocalized", { n: report.skippedLocalized })}</span>}</p>
      <div className="drift-filters">
        <select className="input" value={kind} onChange={(e) => { setKind(e.target.value); setShown(PAGE); }}>
          <option value="all">{t("drift.kindAll", { n: report.items.length })}</option>
          {Object.entries(counts).map(([k, n]) => <option key={k} value={k}>{t(`drift.kind.${k}` as MessageKey)} ({n})</option>)}
        </select>
        <input className="input search" placeholder={t("imp.searchValues")} value={query} onChange={(e) => { setQuery(e.target.value); setShown(PAGE); }} />
        <span className="spacer" />
        <button className="btn primary" disabled={!picked.size} onClick={onAdopt}>{picked.size ? t("drift.adopt", { n: picked.size }) : t("drift.adoptPick")}</button>
      </div>
      {items.length === 0 ? <p className="note">{report.items.length ? t("imp.noValuesHere") : t("drift.none")}</p> : (
        <table className="imp-table drift-table">
          <thead><tr><th /><th>{t("drift.colWhat")}</th><th>{t("drift.colApp")}</th><th>{t("drift.colSfcc")}</th><th>{t("drift.colKind")}</th></tr></thead>
          <tbody>
            {items.slice(0, shown).map((i, n) => (
              <tr key={n}>
                <td>{adoptable(i) && <input type="checkbox" aria-label={t("drift.pick")} checked={picked.has(pickKey(i))} onChange={() => {
                  const next = new Set(picked); if (next.has(pickKey(i))) next.delete(pickKey(i)); else next.add(pickKey(i)); setPicked(next);
                }} />}</td>
                <td><b className="mono">{i.attributeId ?? i.groupId}</b><div className="muted">{i.site} · {i.groupId}</div></td>
                <td className="mono">{i.app === undefined ? <span className="muted">—</span> : <DiffValue value={formatValue(i.app)} other={formatValue(i.sfcc)} side="before" />}</td>
                <td className="mono">{i.sfcc === undefined ? <span className="muted">{i.kind === "secret_unverifiable" || i.kind === "changed" ? t("drift.hidden") : "—"}</span> : <DiffValue value={formatValue(i.sfcc)} other={formatValue(i.app)} side="after" />}</td>
                <td><Chip kind={i.kind === "read_failed" ? "bad" : i.kind === "secret_unverifiable" ? "plain" : "work"}>{t(`drift.kind.${i.kind}` as MessageKey)}{i.error ? ` · ${i.error}` : ""}</Chip></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {items.length > shown && <button className="rev-more" onClick={() => setShown(shown + PAGE)}>{t("imp.showAll", { n: Math.min(PAGE, items.length - shown) })}</button>}
      <p className="hint">{t("drift.howToFix")}</p>
    </section>
  );
}
