import { useRef, useState, type ReactNode, type RefObject } from "react";
import { usePeers } from "./live";
import { api, ApiError, formatValue, type Definition, type ImportReport, type ImportSiteSummary, type NotLoaded, type Site } from "./api";
import { useI18n } from "./i18n";
import type { MessageKey } from "./i18n/en";
import { Chip } from "./ui";
import { DiffValue } from "./DiffValue";

const PAGE = 50;
const INSTANCES = ["development", "staging", "production"] as const;
const UNIT: Partial<Record<NotLoaded["reason"], MessageKey>> = { other_object_types: "imp.unitTypes", file_not_read: "imp.unitFiles", type_conflict: "imp.unitDefinitions" };

export function Import({ sites, defs, isAdmin, navigate, onDone }: {
  sites: Site[]; defs: Definition[]; isAdmin: boolean; navigate: (h: string) => void; onDone: () => Promise<void>;
}) {
  const { t } = useI18n();
  const [file, setFile] = useState<File | null>(null);
  const [site, setSite] = useState("");
  const [report, setReport] = useState<ImportReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [drag, setDrag] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const isZip = !!file && /\.zip$/i.test(file.name);
  const [isMeta, setIsMeta] = useState(false);
  // Baseline: values SFCC already holds and that aren't here yet become current at once (admin only).
  const [baseline, setBaseline] = useState(isAdmin);
  const [secrets, setSecrets] = useState<Set<string>>(new Set());
  const [done, setDone] = useState<ImportReport | null>(null);

  async function pick(f: File | undefined) {
    if (!f) return;
    setFile(f); setReport(null); setError(null); setDone(null); setSecrets(new Set());
    // A single metadata XML needs no site.
    setIsMeta(!/\.zip$/i.test(f.name) && /<metadata[\s>]/.test(await f.slice(0, 4000).text()));
  }

  const otherImportRunning = usePeers().bulkActivity?.state === "running" && !busy;
  const opts = (sec = secrets) => ({ baseline: isAdmin && baseline, secrets: [...sec] });
  const needsSite = !isZip && !isMeta;

  async function analyse(sec?: Set<string>, base = baseline) {
    if (!file) return;
    setBusy(true); setError(null);
    try {
      const r = await api.importFile(file, true, isZip || isMeta ? undefined : site, { baseline: isAdmin && base, secrets: [...(sec ?? secrets)] });
      // Suggested secrets start ticked: an API key in clear is the worse mistake.
      if (!sec && r.suggestedSecrets.length) {
        const all = new Set(r.suggestedSecrets);
        setSecrets(all);
      }
      setReport(r);
    }
    catch (e) { setError((e as Error).message); setReport(null); }
    finally { setBusy(false); }
  }

  async function confirm() {
    if (!file) return;
    setBusy(true); setError(null);
    try {
      const r = await api.importFile(file, false, isZip || isMeta ? undefined : site, opts());
      await onDone();
      setDone(r); setReport(null);
    } catch (e) { setError(e instanceof ApiError && e.status === 409 ? t("imp.alreadyRunning") : (e as Error).message); }
    finally { setBusy(false); }
  }

  return (
    <div className="page">
      <div className="page-head"><div><h1>{t("imp.title")}</h1><p>{t("imp.intro2")}</p></div></div>

      <ImportSteps definitionCount={defs.length} />
      <DropZone file={file} isZip={isZip} isMeta={isMeta} drag={drag} setDrag={setDrag} inputRef={input} onPick={pick} />
      <AnalyseControls file={file} needsSite={needsSite} site={site} setSite={setSite} sites={sites} busy={busy} hasReport={!!report} onAnalyse={() => analyse()} />
      {error && <p className="note bad">{error}</p>}

      {done && <ImportDone done={done} sites={sites} navigate={navigate} />}

      {report && (
        <ImportReview report={report} isAdmin={isAdmin} baseline={baseline}
          onBaselineChange={(checked) => { setBaseline(checked); void analyse(secrets, checked); }}
          secrets={secrets} setSecrets={setSecrets} busy={busy} otherImportRunning={otherImportRunning} onConfirm={confirm} />
      )}
    </div>
  );
}

function ImportSteps({ definitionCount }: { definitionCount: number }) {
  const { t } = useI18n();
  const noDefs = definitionCount === 0;
  return (
    <ol className="imp-steps">
      <li className={noDefs ? "todo" : "ok"}>
        <b>{t("imp.step1")}</b>
        <span>{noDefs ? t("imp.step1Todo") : t("imp.step1Ok", { n: definitionCount })}</span>
        <small className="muted">{t("imp.step1How")}</small>
      </li>
      <li className={noDefs ? "wait" : "todo"}>
        <b>{t("imp.step2")}</b>
        <span>{t("imp.step2Text")}</span>
        <small className="muted">{t("imp.step2How")}</small>
      </li>
    </ol>
  );
}

function DropZone({ file, isZip, isMeta, drag, setDrag, inputRef, onPick }: {
  file: File | null; isZip: boolean; isMeta: boolean; drag: boolean; setDrag: (drag: boolean) => void;
  inputRef: RefObject<HTMLInputElement | null>; onPick: (file: File | undefined) => void;
}) {
  const { t } = useI18n();
  return (
    <div className={`drop${drag ? " is-over" : ""}${file ? " has-file" : ""}`}
      onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)}
      onDrop={(e) => { e.preventDefault(); setDrag(false); onPick(e.dataTransfer.files[0]); }}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15V4m0 0-4 4m4-4 4 4" /><path d="M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" /></svg>
      {file ? <div><strong>{file.name}</strong><div className="hint">{(file.size / 1024).toFixed(0)} KB · {isZip ? t("imp.kindZip") : isMeta ? t("imp.kindMeta") : t("imp.kindXml")}</div></div>
        : <div><strong>{t("imp.drop")}</strong><div className="hint">{t("imp.dropHint")}</div></div>}
      <button className="btn" onClick={() => inputRef.current?.click()}>{file ? t("imp.change") : t("imp.choose")}</button>
      <input ref={inputRef} type="file" accept=".zip,.xml" hidden onChange={(e) => onPick(e.target.files?.[0])} />
    </div>
  );
}

function AnalyseControls({ file, needsSite, site, setSite, sites, busy, hasReport, onAnalyse }: {
  file: File | null; needsSite: boolean; site: string; setSite: (site: string) => void; sites: Site[];
  busy: boolean; hasReport: boolean; onAnalyse: () => void;
}) {
  const { t } = useI18n();
  return (
    <>
      {file && needsSite && (
        <label className="sched" style={{ marginTop: 14 }}>
          <span>{t("imp.siteFor")}</span>
          <select className="input" value={site} onChange={(e) => setSite(e.target.value)}>
            <option value="">{t("imp.pickSite")}</option>
            {sites.map((s) => <option key={s.id} value={s.sfccSiteId}>{s.name} ({s.sfccSiteId})</option>)}
          </select>
        </label>
      )}

      <div className="actions">
        <button className="btn primary" disabled={!file || busy || (needsSite && !site)} onClick={onAnalyse}>{busy && !hasReport ? t("imp.analysing") : t("imp.analyse")}</button>
        <span className="hint">{t("imp.safe")}</span>
      </div>
    </>
  );
}

function ImportDone({ done, sites, navigate }: { done: ImportReport; sites: Site[]; navigate: (h: string) => void }) {
  const { t, plural } = useI18n();
  return (
    <>
      <div className="imp-done">
        <h2>{t("imp.doneTitle")}</h2>
        <ol>
          <li>{t("imp.doneBackup")}</li>
          {done.sitesNew.length > 0 && <li>{t("imp.doneSites", { list: done.sitesNew.join(", ") })}</li>}
          {done.definitionsNew.length > 0 && <li>{plural("imp.doneDefs", done.definitionsNew.length)}</li>}
          {done.baselined > 0 && <li>{plural("imp.doneBaseline", done.baselined)}</li>}
          {done.changesetId && <li>{t("imp.doneChangeset")} <a href={`#/changesets/${done.changesetId}`} onClick={(e) => { e.preventDefault(); navigate(`#/changesets/${done.changesetId}`); }}>{t("imp.openChangeset")}</a></li>}
        </ol>
        {sites[0] && done.baselined > 0 && <button className="btn primary" onClick={() => navigate(`#/sites/${(sites.find((s) => done.sitesNew.concat(done.sitesExisting).includes(s.sfccSiteId)) ?? sites[0]!).id}`)}>{t("imp.seeValues")}</button>}
      </div>
      {!done.definitionsOnly && <SiteTable report={done} />}
      <NotLoadedTable items={done.notLoaded} />
    </>
  );
}

function ImportReview({ report, isAdmin, baseline, onBaselineChange, secrets, setSecrets, busy, otherImportRunning, onConfirm }: {
  report: ImportReport; isAdmin: boolean; baseline: boolean; onBaselineChange: (checked: boolean) => void;
  secrets: Set<string>; setSecrets: (secrets: Set<string>) => void; busy: boolean; otherImportRunning: boolean; onConfirm: () => void;
}) {
  const { t, plural } = useI18n();
  const writable = report.changes.length - report.denied - report.baselined;
  return (
    <>
      <ImportFacts report={report} writable={writable} />

      {report.needsMeta && (
        <div className="callout bad">
          <b>{t("imp.metaMissingTitle")}</b>
          <p>{plural("imp.metaMissing", report.unknown.length)}</p>
        </div>
      )}
      {report.definitionsOnly && <p className="note">{t("imp.metaOnly", { n: report.definitionsNew.length })}</p>}

      {isAdmin && !report.definitionsOnly && (
        <label className="callout choice">
          <input type="checkbox" checked={baseline} onChange={(e) => onBaselineChange(e.target.checked)} />
          <span>
            <b>{t("imp.baseline")}</b>
            <span>{t("imp.baselineText", { n: report.baselined })}</span>
          </span>
        </label>
      )}

      {report.suggestedSecrets.length > 0 && <SecretPicks suggested={report.suggestedSecrets} secrets={secrets} setSecrets={setSecrets} />}

      {!report.definitionsOnly && <SiteTable report={report} />}
      <NotLoadedTable items={report.notLoaded} />

      <ConfirmImport report={report} writable={writable} busy={busy} otherImportRunning={otherImportRunning} onConfirm={onConfirm} />
    </>
  );
}

function ImportFacts({ report, writable }: { report: ImportReport; writable: number }) {
  const { t } = useI18n();
  return (
    <>
      <div className="tiles">
        <Tile n={report.perSite.reduce((n, s) => n + s.values, 0)} label={t("imp.tValues")} />
        <Tile n={report.baselined} label={t("imp.tBaseline")} accent />
        <Tile n={writable} label={t("imp.tChangeset")} />
        <Tile n={report.unchanged} label={t("imp.tSame")} />
        <Tile n={report.unknown.length + report.invalid.length + report.denied} label={t("imp.tProblems")} bad={report.unknown.length + report.invalid.length + report.denied > 0} />
      </div>
      <p className="imp-facts">
        {report.perSite.length > 0 && <span>{t("imp.factSites", { n: report.perSite.length, new: report.sitesNew.length })}</span>}
        {report.definitions.inFile > 0 && <span>{t("imp.factDefs", { n: report.definitions.inFile, new: report.definitions.new, existing: report.definitions.existing })}</span>}
        {report.definitions.withoutValues > 0 && <span>{t("imp.factNoValues", { n: report.definitions.withoutValues })}</span>}
      </p>
    </>
  );
}

function SecretPicks({ suggested, secrets, setSecrets }: { suggested: string[]; secrets: Set<string>; setSecrets: (secrets: Set<string>) => void }) {
  const { t } = useI18n();
  return (
    <div className="callout">
      <b>{t("imp.secretsTitle")}</b>
      <p>{t("imp.secretsText")}</p>
      <div className="secret-picks">
        {suggested.map((id) => (
          <label key={id} className={`leaf${secrets.has(id) ? " on" : ""}`}>
            <input type="checkbox" hidden checked={secrets.has(id)} onChange={() => {
              const n = new Set(secrets); if (n.has(id)) n.delete(id); else n.add(id); setSecrets(n);
            }} />
            <span className="sw"><i /></span><span className="mono">{id}</span>
          </label>
        ))}
      </div>
    </div>
  );
}

function ConfirmImport({ report, writable, busy, otherImportRunning, onConfirm }: {
  report: ImportReport; writable: number; busy: boolean; otherImportRunning: boolean; onConfirm: () => void;
}) {
  const { t, plural } = useI18n();
  const nothingToImport = writable === 0 && report.baselined === 0 && report.sitesNew.length === 0 && report.definitionsNew.length === 0;
  return (
    <div className="actions">
      <button className="btn primary" disabled={busy || otherImportRunning || nothingToImport} onClick={onConfirm}>
        {busy ? <><span className="spin" aria-hidden="true" /> {t("imp.importing")}</> : report.definitionsOnly ? plural("imp.confirmMeta", report.definitionsNew.length)
          : t("imp.confirm2", { b: report.baselined, n: writable })}
      </button>
      <span className="hint">{t("imp.confirmHint2")}</span>
    </div>
  );
}

function Tile({ n, label, accent, bad }: { n: number; label: string; accent?: boolean; bad?: boolean }) {
  return <div className={`tile${accent ? " accent" : ""}${bad ? " bad" : ""}`}><b>{n}</b><span>{label}</span></div>;
}

/** One row per site; a click opens that site's values (one site at a time), searchable and shown 50 at a time. */
function SiteTable({ report }: { report: ImportReport }) {
  const { t } = useI18n();
  const [openSite, setOpenSite] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [shown, setShown] = useState(PAGE);
  const q = query.trim().toLowerCase();
  const rows = openSite ? report.changes.filter((c) => c.site === openSite && (!q || c.attributeId.toLowerCase().includes(q) || c.groupId.toLowerCase().includes(q))) : [];
  const toggle = (s: ImportSiteSummary) => { setOpenSite(openSite === s.site ? null : s.site); setQuery(""); setShown(PAGE); };
  const leftOut = (s: ImportSiteSummary) => s.unknown + s.invalid + s.notAllowed;

  return (
    <section className="imp-section">
      <h2>{t("imp.perSiteTitle")}</h2>
      <p className="hint">{t("imp.perSiteHint")}</p>
      <table className="imp-table">
        <thead>
          <tr>
            <th>{t("imp.colSite")}</th>
            {INSTANCES.map((i) => <th key={i} className="num">{t(`inst.${i}` as MessageKey)}</th>)}
            <th className="num">{t("imp.colTotal")}</th>
            <th className="num">{t("imp.colBaseline")}</th>
            <th className="num">{t("imp.colChangeset")}</th>
            <th className="num">{t("imp.colSame")}</th>
            <th className="num">{t("imp.colLeftOut")}</th>
          </tr>
        </thead>
        <tbody>
          {report.perSite.map((s) => (
            <SiteRow key={s.site} s={s} open={openSite === s.site} onToggle={() => toggle(s)} leftOut={leftOut(s)}>
              <div className="imp-values">
                <input className="input search" placeholder={t("imp.searchValues")} value={query} onChange={(e) => { setQuery(e.target.value); setShown(PAGE); }} />
                {rows.length === 0 && <p className="hint">{t("imp.noValuesHere")}</p>}
                {rows.slice(0, shown).map((c, i) => (
                  <div className="rev-item" key={i}>
                    <div className="rev-hunk">
                      <span><b>{c.attributeId}</b> <span className="muted">{c.groupId}{c.locale ? ` · ${c.locale}` : ""}</span></span>
                      <span style={{ display: "flex", gap: 6 }}>
                        {c.baseline && <Chip kind="done">{t("imp.chipBaseline")}</Chip>}
                        {!c.allowed && <Chip kind="bad">{t("imp.noPerm")}</Chip>}
                        <span className="inst" data-inst={c.instanceType}>{t(`inst.${c.instanceType}` as MessageKey)}</span>
                      </span>
                    </div>
                    {c.baseline ? <div className="rev-ln ctx"><i /><span>{formatValue(c.to) ? <DiffValue value={formatValue(c.to)} other="" side="after" /> : t("common.empty")}</span></div> : <>
                      {c.from !== null ? <div className="rev-ln del"><i>&minus;</i><span><DiffValue value={formatValue(c.from)} other={formatValue(c.to)} side="before" /></span></div>
                        : <div className="rev-ln ctx"><i /><span className="muted">{t("common.notSet")}</span></div>}
                      <div className="rev-ln add"><i>+</i><span>{formatValue(c.to) ? <DiffValue value={formatValue(c.to)} other={formatValue(c.from)} side="after" /> : t("common.empty")}</span></div>
                    </>}
                  </div>
                ))}
                {rows.length > shown && <button className="rev-more" onClick={() => setShown(shown + PAGE)}>{t("imp.showAll", { n: Math.min(PAGE, rows.length - shown) })}</button>}
              </div>
            </SiteRow>
          ))}
        </tbody>
      </table>
      <p className="hint">{t("imp.allInstancesNote")}</p>
    </section>
  );
}

function SiteRow({ s, open, onToggle, leftOut, children }: { s: ImportSiteSummary; open: boolean; onToggle: () => void; leftOut: number; children: ReactNode }) {
  const { t } = useI18n();
  return (
    <>
      <tr className={`imp-row${open ? " is-open" : ""}`} onClick={onToggle}>
        <td>
          <button className="imp-toggle" aria-expanded={open}>{open ? "▾" : "▸"} <span className="mono">{s.site}</span></button>
          {s.isNew && <Chip kind="work">{t("imp.newSite")}</Chip>}
        </td>
        {INSTANCES.map((i) => <td key={i} className="num">{s.byInstance[i]}</td>)}
        <td className="num"><b>{s.values}</b></td>
        <td className="num">{s.baselined || "–"}</td>
        <td className="num">{s.toChangeset || "–"}</td>
        <td className="num">{s.unchanged || "–"}</td>
        <td className={`num${leftOut ? " bad" : ""}`}>{leftOut || "–"}</td>
      </tr>
      {open && <tr className="imp-detail"><td colSpan={9}>{children}</td></tr>}
    </>
  );
}

/** What the file holds and is not loaded, one row per reason; a click lists the items. */
function NotLoadedTable({ items }: { items: NotLoaded[] }) {
  const { t } = useI18n();
  const [open, setOpen] = useState<string | null>(null);
  return (
    <section className="imp-section">
      <h2>{t("imp.notLoadedTitle")}</h2>
      {items.length === 0 ? <p className="hint">{t("imp.notLoadedNone")}</p> : (
        <table className="imp-table">
          <thead><tr><th>{t("imp.colWhat")}</th><th className="num">{t("imp.colCount")}</th><th>{t("imp.colWhy")}</th></tr></thead>
          <tbody>
            {items.map((n) => (
              <NotLoadedRow key={n.reason} n={n} open={open === n.reason} onToggle={() => setOpen(open === n.reason ? null : n.reason)} unit={t(UNIT[n.reason] ?? "imp.unitValues")} />
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

function NotLoadedRow({ n, open, onToggle, unit }: { n: NotLoaded; open: boolean; onToggle: () => void; unit: string }) {
  const { t } = useI18n();
  const [shown, setShown] = useState(PAGE);
  return (
    <>
      <tr className={`imp-row${open ? " is-open" : ""}`} onClick={onToggle}>
        <td><button className="imp-toggle" aria-expanded={open}>{open ? "▾" : "▸"} {t(`imp.reason.${n.reason}` as MessageKey)}</button></td>
        <td className="num"><b>{n.count}</b> <span className="muted">{unit}</span></td>
        <td className="muted">{t(`imp.why.${n.reason}` as MessageKey)}</td>
      </tr>
      {open && (
        <tr className="imp-detail"><td colSpan={3}>
          <ul className="imp-items">
            {n.items.slice(0, shown).map((i) => <li key={i.name}><span className="mono">{i.name}</span>{i.count > 1 && <span className="muted"> · {i.count}</span>}</li>)}
          </ul>
          {n.items.length > shown && <button className="rev-more" onClick={() => setShown(shown + PAGE)}>{t("imp.showAll", { n: Math.min(PAGE, n.items.length - shown) })}</button>}
        </td></tr>
      )}
    </>
  );
}
