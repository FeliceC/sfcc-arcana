import { useMemo, useRef, useState } from "react";
import { api, formatValue, type Definition, type ImportReport, type Site } from "./api";
import { useI18n } from "./i18n";
import type { MessageKey } from "./i18n/en";
import { Chip } from "./ui";

const SHOW = 40;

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
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [done, setDone] = useState<ImportReport | null>(null);
  const noDefs = defs.length === 0;

  async function pick(f: File | undefined) {
    if (!f) return;
    setFile(f); setReport(null); setError(null); setDone(null); setSecrets(new Set()); setOpen({});
    // A single metadata XML needs no site.
    setIsMeta(!/\.zip$/i.test(f.name) && /<metadata[\s>]/.test(await f.slice(0, 4000).text()));
  }

  const opts = (sec = secrets) => ({ baseline: isAdmin && baseline, secrets: [...sec] });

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
      if (r.changesetId && r.baselined === 0) navigate(`#/changesets/${r.changesetId}`);
      else { setDone(r); setReport(null); }
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }

  const bySite = useMemo(() => {
    const m = new Map<string, ImportReport["changes"]>();
    for (const c of report?.changes ?? []) m.set(c.site, [...(m.get(c.site) ?? []), c]);
    return [...m.entries()];
  }, [report]);
  const writable = (report?.changes.length ?? 0) - (report?.denied ?? 0) - (report?.baselined ?? 0);

  return (
    <div className="page">
      <div className="page-head"><div><h1>{t("imp.title")}</h1><p>{t("imp.intro2")}</p></div></div>

      <ol className="imp-steps">
        <li className={noDefs ? "todo" : "ok"}>
          <b>{t("imp.step1")}</b>
          <span>{noDefs ? t("imp.step1Todo") : t("imp.step1Ok", { n: defs.length })}</span>
          <small className="muted">{t("imp.step1How")}</small>
        </li>
        <li className={noDefs ? "wait" : "todo"}>
          <b>{t("imp.step2")}</b>
          <span>{t("imp.step2Text")}</span>
          <small className="muted">{t("imp.step2How")}</small>
        </li>
      </ol>

      <div className={`drop${drag ? " is-over" : ""}${file ? " has-file" : ""}`}
        onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)}
        onDrop={(e) => { e.preventDefault(); setDrag(false); pick(e.dataTransfer.files[0]); }}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15V4m0 0-4 4m4-4 4 4" /><path d="M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" /></svg>
        {file ? <div><strong>{file.name}</strong><div className="hint">{(file.size / 1024).toFixed(0)} KB · {isZip ? t("imp.kindZip") : isMeta ? t("imp.kindMeta") : t("imp.kindXml")}</div></div>
          : <div><strong>{t("imp.drop")}</strong><div className="hint">{t("imp.dropHint")}</div></div>}
        <button className="btn" onClick={() => input.current?.click()}>{file ? t("imp.change") : t("imp.choose")}</button>
        <input ref={input} type="file" accept=".zip,.xml" hidden onChange={(e) => pick(e.target.files?.[0])} />
      </div>

      {file && !isZip && !isMeta && (
        <label className="sched" style={{ marginTop: 14 }}>
          <span>{t("imp.siteFor")}</span>
          <select className="input" value={site} onChange={(e) => setSite(e.target.value)}>
            <option value="">{t("imp.pickSite")}</option>
            {sites.map((s) => <option key={s.id} value={s.sfccSiteId}>{s.name} ({s.sfccSiteId})</option>)}
          </select>
        </label>
      )}

      <div className="actions">
        <button className="btn primary" disabled={!file || busy || (!isZip && !isMeta && !site)} onClick={() => analyse()}>{busy && !report ? t("imp.analysing") : t("imp.analyse")}</button>
        <span className="hint">{t("imp.safe")}</span>
      </div>
      {error && <p className="note bad">{error}</p>}

      {done && (
        <div className="imp-done">
          <h2>{t("imp.doneTitle")}</h2>
          <ul>
            {done.definitionsNew.length > 0 && <li>{t("imp.doneDefs", { n: done.definitionsNew.length })}</li>}
            {done.sitesNew.length > 0 && <li>{t("imp.doneSites", { list: done.sitesNew.join(", ") })}</li>}
            {done.baselined > 0 && <li>{t("imp.doneBaseline", { n: done.baselined })}</li>}
            {done.changesetId && <li>{t("imp.doneChangeset")} <a href={`#/changesets/${done.changesetId}`} onClick={(e) => { e.preventDefault(); navigate(`#/changesets/${done.changesetId}`); }}>{t("imp.openChangeset")}</a></li>}
          </ul>
          {sites[0] && done.baselined > 0 && <button className="btn primary" onClick={() => navigate(`#/sites/${(sites.find((s) => done.sitesNew.concat(done.sitesExisting).includes(s.sfccSiteId)) ?? sites[0]!).id}`)}>{t("imp.seeValues")}</button>}
        </div>
      )}

      {report && (
        <>
          <div className="tiles">
            <Tile n={report.changes.length} label={t("imp.tChanges")} accent />
            <Tile n={report.unchanged} label={t("imp.tSame")} />
            <Tile n={report.sitesNew.length} label={t("imp.tSitesNew")} />
            <Tile n={report.definitionsNew.length} label={t("imp.tDefsNew")} />
            <Tile n={report.unknown.length + report.invalid.length} label={t("imp.tProblems")} bad={report.unknown.length + report.invalid.length > 0} />
            <Tile n={report.skippedFiles.length} label={t("imp.tSkipped")} />
          </div>

          {report.needsMeta && (
            <div className="callout bad">
              <b>{t("imp.metaMissingTitle")}</b>
              <p>{t("imp.metaMissing", { n: report.unknown.length })}</p>
            </div>
          )}
          {report.definitionsOnly && <p className="note">{t("imp.metaOnly", { n: report.definitionsNew.length })}</p>}

          {isAdmin && !report.definitionsOnly && (
            <label className="callout choice">
              <input type="checkbox" checked={baseline} onChange={(e) => { setBaseline(e.target.checked); void analyse(secrets, e.target.checked); }} />
              <span>
                <b>{t("imp.baseline")}</b>
                <span>{t("imp.baselineText", { n: report.baselined })}</span>
              </span>
            </label>
          )}

          {report.suggestedSecrets.length > 0 && (
            <div className="callout">
              <b>{t("imp.secretsTitle")}</b>
              <p>{t("imp.secretsText")}</p>
              <div className="secret-picks">
                {report.suggestedSecrets.map((id) => (
                  <label key={id} className={`leaf${secrets.has(id) ? " on" : ""}`}>
                    <input type="checkbox" hidden checked={secrets.has(id)} onChange={() => {
                      const n = new Set(secrets); if (n.has(id)) n.delete(id); else n.add(id); setSecrets(n);
                    }} />
                    <span className="sw"><i /></span><span className="mono">{id}</span>
                  </label>
                ))}
              </div>
            </div>
          )}

          {report.sitesNew.length > 0 && <p className="note">{t("imp.sitesNewNote", { list: report.sitesNew.join(", ") })}</p>}
          {report.definitionsNew.length > 0 && !report.definitionsOnly && <p className="note">{t("imp.defsNewNote2", { n: report.definitionsNew.length })}</p>}
          {report.denied > 0 && <p className="note bad">{t("imp.deniedNote", { n: report.denied })}</p>}

          {bySite.map(([s, rows]) => (
            <div className="rev" key={s} style={{ marginTop: 16 }}>
              <div className="rev-head">
                <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 2.5h5l3 3v8H4z" /><path d="M9 2.5v3h3" /></svg>
                <span className="rev-path">sites/{s}<i>/</i><b>preferences.xml</b></span>
                {report.sitesNew.includes(s) && <Chip kind="work">{t("imp.newSite")}</Chip>}
                <span className="spacer" />
                <span className="rev-stat">
                  {rows.some((r) => r.baseline) && <span className="muted">{t("imp.siteBaseline", { n: rows.filter((r) => r.baseline).length })}</span>}
                  {rows.some((r) => !r.baseline) && <b className="add">{t("imp.siteChanges", { n: rows.filter((r) => !r.baseline).length })}</b>}
                </span>
              </div>
              {(open[s] ? rows : rows.slice(0, SHOW)).map((c, i) => (
                <div className="rev-item" key={i}>
                  <div className="rev-hunk">
                    <span><b>{c.attributeId}</b> <span className="muted">{c.groupId}{c.locale ? ` · ${c.locale}` : ""}</span></span>
                    <span style={{ display: "flex", gap: 6 }}>
                      {c.baseline && <Chip kind="done">{t("imp.chipBaseline")}</Chip>}
                      {!c.allowed && <Chip kind="bad">{t("imp.noPerm")}</Chip>}
                      <span className="inst" data-inst={c.instanceType}>{t(`inst.${c.instanceType}` as MessageKey)}</span>
                    </span>
                  </div>
                  {c.baseline ? <div className="rev-ln ctx"><i /><span>{formatValue(c.to) || t("common.empty")}</span></div> : <>
                    {c.from !== null ? <div className="rev-ln del"><i>&minus;</i><span>{formatValue(c.from)}</span></div>
                      : <div className="rev-ln ctx"><i /><span className="muted">{t("common.notSet")}</span></div>}
                    <div className="rev-ln add"><i>+</i><span>{formatValue(c.to) || t("common.empty")}</span></div>
                  </>}
                </div>
              ))}
              {rows.length > SHOW && (
                <button className="rev-more" onClick={() => setOpen({ ...open, [s]: !open[s] })}>
                  {open[s] ? t("imp.showLess") : t("imp.showAll", { n: rows.length - SHOW })}
                </button>
              )}
            </div>
          ))}

          {(report.unknown.length > 0 || report.invalid.length > 0 || report.warnings.length > 0 || report.skippedFiles.length > 0) && (
            <details className="skips">
              <summary>{t("imp.details")}</summary>
              {report.invalid.length > 0 && <><h3>{t("imp.invalid")}</h3><ul>{report.invalid.map((x, i) => <li key={i}><b>{x.attributeId}</b> · {x.site} · {x.instanceType}: {x.error}</li>)}</ul></>}
              {report.unknown.length > 0 && <><h3>{t("imp.unknown")}</h3><ul>{report.unknown.map((x, i) => <li key={i}><b>{x.attributeId}</b> · {x.site}</li>)}</ul></>}
              {report.warnings.length > 0 && <><h3>{t("imp.warnings")}</h3><ul>{report.warnings.map((x, i) => <li key={i}>{x}</li>)}</ul></>}
              {report.skippedFiles.length > 0 && <><h3>{t("imp.skipped")}</h3><ul className="mono">{report.skippedFiles.slice(0, 200).map((x) => <li key={x}>{x}</li>)}</ul>
                {report.skippedFiles.length > 200 && <p className="hint">{t("imp.more", { n: report.skippedFiles.length - 200 })}</p>}</>}
            </details>
          )}

          <div className="actions">
            <button className="btn primary" disabled={busy || (writable === 0 && report.baselined === 0 && report.sitesNew.length === 0 && report.definitionsNew.length === 0)} onClick={confirm}>
              {busy ? t("imp.importing") : report.definitionsOnly ? t("imp.confirmMeta", { n: report.definitionsNew.length })
                : t("imp.confirm2", { b: report.baselined, n: writable })}
            </button>
            <span className="hint">{t("imp.confirmHint2")}</span>
          </div>
        </>
      )}
    </div>
  );
}

function Tile({ n, label, accent, bad }: { n: number; label: string; accent?: boolean; bad?: boolean }) {
  return <div className={`tile${accent ? " accent" : ""}${bad ? " bad" : ""}`}><b>{n}</b><span>{label}</span></div>;
}
