import { useState } from "react";
import { api, type Site } from "./api";
import { useI18n } from "./i18n";
import { Win } from "./ui";

export function SitesAdmin({ sites, isAdmin, onChanged, toast, navigate }: {
  sites: Site[]; isAdmin: boolean; onChanged: () => Promise<void>; toast: (m: string) => void; navigate: (h: string) => void;
}) {
  const { t, plural } = useI18n();
  const [adding, setAdding] = useState(false);
  const [sfccSiteId, setId] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<Site | null>(null);
  const [typed, setTyped] = useState("");
  const [phrase, setPhrase] = useState("");
  const [copied, setCopied] = useState(false);
  const [resetting, setResetting] = useState(false);
  const close = () => { setDeleting(null); setResetting(false); setTyped(""); setPhrase(""); setCopied(false); setError(null); };
  async function copyId(id: string) {
    try { await navigator.clipboard.writeText(id); setCopied(true); setTimeout(() => setCopied(false), 1600); } catch { /* clipboard blocked: the id is still selectable */ }
  }

  async function add() {
    setBusy(true); setError(null);
    try { await api.createSite({ sfccSiteId: sfccSiteId.trim(), name: name.trim() || undefined }); await onChanged(); toast(t("sites.created")); setAdding(false); setId(""); setName(""); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }

  async function remove() {
    if (!deleting) return;
    setBusy(true); setError(null);
    try {
      const r = await api.deleteSite(deleting.id, typed);
      await onChanged();
      toast(plural("sites.deleted", r.values));
      close();
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }

  async function resetAll() {
    setBusy(true); setError(null);
    try {
      const r = await api.resetAllData();
      await onChanged();
      toast(t("sites.resetDone", { sites: r.sites, values: r.values }));
      close();
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }

  return (
    <div className="page">
      <div className="page-head">
        <div><h1>{t("sites.title")}</h1><p>{t("sites.intro")}</p></div>
        <div className="head-actions">
          <button className="btn" onClick={() => navigate("#/import")}>{t("sites.import")}</button>
          <button className="btn primary" onClick={() => setAdding(true)}>{t("sites.add")}</button>
        </div>
      </div>
      {error && !deleting && <p className="note bad">{error}</p>}
      {adding && <AddSitePanel sfccSiteId={sfccSiteId} setId={setId} name={name} setName={setName} busy={busy} onCancel={() => setAdding(false)} onAdd={add} />}
      <Win crumb={["sfcc-arcana", t("sites.title")]}>
        {sites.length === 0 ? <p className="win-empty">{t("sites.none")}</p> : (
          <ul className="win-rows">
            {sites.map((s) => (
              <li key={s.id}>
                <div className="win-row site-row">
                  <span className="site-mark" aria-hidden="true">{s.sfccSiteId.slice(0, 2).toUpperCase()}</span>
                  <a className="win-who" href={`#/sites/${s.id}`} onClick={(e) => { e.preventDefault(); navigate(`#/sites/${s.id}`); }}>{s.name}</a>
                  <span className="win-sub mono">{s.sfccSiteId}</span>
                  <button className="btn ghost danger-text" onClick={() => { setDeleting(s); setTyped(""); setError(null); }}>{t("common.delete")}</button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Win>
      <p className="note">{t("sites.onlyHere")}</p>

      {isAdmin && (
        <section className="danger-zone">
          <div>
            <b>{t("sites.resetTitle")}</b>
            <p className="hint">{t("sites.resetIntro")}</p>
          </div>
          <button className="btn danger-solid" onClick={() => { setResetting(true); setPhrase(""); setError(null); }}>{t("sites.resetButton")}</button>
        </section>
      )}

      {resetting && <ResetDialog siteCount={sites.length} phrase={phrase} setPhrase={setPhrase} busy={busy} error={error} onClose={close} onConfirm={resetAll} />}

      {deleting && (
        <DeleteSiteDialog deleting={deleting} typed={typed} setTyped={setTyped} phrase={phrase} setPhrase={setPhrase} copied={copied}
          onCopy={copyId} busy={busy} error={error} onClose={close} onConfirm={remove} />
      )}
    </div>
  );
}

function AddSitePanel({ sfccSiteId, setId, name, setName, busy, onCancel, onAdd }: {
  sfccSiteId: string; setId: (id: string) => void; name: string; setName: (name: string) => void; busy: boolean; onCancel: () => void; onAdd: () => void;
}) {
  const { t } = useI18n();
  return (
    <div className="panel">
      <div className="grid2">
        <label>{t("sites.id")}<input className="input mono" value={sfccSiteId} onChange={(e) => setId(e.target.value)} placeholder="RefArch" /></label>
        <label>{t("sites.name")}<input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="RefArch" /></label>
      </div>
      <p className="hint">{t("sites.idHint")}</p>
      <div className="row">
        <button className="btn ghost" onClick={onCancel}>{t("common.cancel")}</button>
        <button className="btn primary" disabled={busy || !sfccSiteId.trim()} onClick={onAdd}>{t("sites.add")}</button>
      </div>
    </div>
  );
}

function ResetDialog({ siteCount, phrase, setPhrase, busy, error, onClose, onConfirm }: {
  siteCount: number; phrase: string; setPhrase: (phrase: string) => void; busy: boolean; error: string | null; onClose: () => void; onConfirm: () => void;
}) {
  const { t } = useI18n();
  return (
    <>
      <div className="scrim" onClick={() => !busy && onClose()} />
      <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="reset-h">
        <h2 id="reset-h">{t("sites.resetTitle")}?</h2>
        <p>{t("sites.resetBody")}</p>
        <ul className="del-list">
          <li>{t("sites.resetSites", { n: siteCount })}</li>
          <li>{t("sites.resetValues")}</li>
          <li>{t("sites.resetChangesets")}</li>
          <li>{t("sites.resetGrants")}</li>
        </ul>
        <p className="hint">{t("sites.resetKeep")}</p>
        <label className="label"><span>{t("sites.delType2")} <b className="mono">{t("sites.resetPhrase")}</b></span>
          <input className="input mono" autoFocus autoComplete="off" spellCheck={false} value={phrase} onChange={(e) => setPhrase(e.target.value)}
            aria-invalid={phrase !== "" && phrase.trim() !== t("sites.resetPhrase")} />
        </label>
        {error && <p className="error">{error}</p>}
        <div className="row">
          <button className="btn ghost" disabled={busy} onClick={onClose}>{t("common.cancel")}</button>
          <button className="btn danger-solid" disabled={busy || phrase.trim() !== t("sites.resetPhrase")} onClick={onConfirm}>{busy ? t("sites.resetting") : t("sites.resetButton")}</button>
        </div>
      </div>
    </>
  );
}

function DeleteSiteDialog({ deleting, typed, setTyped, phrase, setPhrase, copied, onCopy, busy, error, onClose, onConfirm }: {
  deleting: Site; typed: string; setTyped: (typed: string) => void; phrase: string; setPhrase: (phrase: string) => void; copied: boolean;
  onCopy: (id: string) => void; busy: boolean; error: string | null; onClose: () => void; onConfirm: () => void;
}) {
  const { t } = useI18n();
  return (
    <>
      <div className="scrim" onClick={() => !busy && onClose()} />
      <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="del-h">
        <h2 id="del-h">{t("sites.delTitle", { name: deleting.name })}</h2>
        <p>{t("sites.delBody")}</p>
        <ul className="del-list">
          <li>{t("sites.delValues")}</li>
          <li>{t("sites.delPending")}</li>
          <li>{t("sites.delGrants")}</li>
        </ul>
        <p className="hint">{t("sites.delKeep")}</p>
        <div className="del-id">
          <span className="muted">{t("sites.delIdLabel")}</span>
          <code className="copy-chip">{deleting.sfccSiteId}</code>
          <button type="button" className="btn ghost small" onClick={() => onCopy(deleting.sfccSiteId)}>{copied ? t("sites.copied") : t("sites.copy")}</button>
        </div>
        <label className="label"><span>{t("sites.delType1")}</span>
          <input className="input mono" autoFocus autoComplete="off" spellCheck={false} value={typed} onChange={(e) => setTyped(e.target.value)}
            aria-invalid={typed !== "" && typed !== deleting.sfccSiteId} />
        </label>
        <label className="label"><span>{t("sites.delType2")} <b className="mono">{t("sites.delPhrase", { id: deleting.sfccSiteId })}</b></span>
          <input className="input mono" autoComplete="off" spellCheck={false} value={phrase} onChange={(e) => setPhrase(e.target.value)}
            aria-invalid={phrase !== "" && phrase.trim() !== t("sites.delPhrase", { id: deleting.sfccSiteId })} />
        </label>
        {error && <p className="error">{error}</p>}
        <div className="row">
          <button className="btn ghost" disabled={busy} onClick={onClose}>{t("common.cancel")}</button>
          <button className="btn danger-solid" disabled={busy || typed !== deleting.sfccSiteId || phrase.trim() !== t("sites.delPhrase", { id: deleting.sfccSiteId })} onClick={onConfirm}>{busy ? t("sites.deleting") : t("sites.delConfirm")}</button>
        </div>
      </div>
    </>
  );
}
