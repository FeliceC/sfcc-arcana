import { useState } from "react";
import { api, type Site } from "./api";
import { useI18n } from "./i18n";
import { Win } from "./ui";

export function SitesAdmin({ sites, onChanged, toast, navigate }: {
  sites: Site[]; onChanged: () => Promise<void>; toast: (m: string) => void; navigate: (h: string) => void;
}) {
  const { t } = useI18n();
  const [adding, setAdding] = useState(false);
  const [sfccSiteId, setId] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<Site | null>(null);
  const [typed, setTyped] = useState("");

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
      toast(t("sites.deleted", { n: r.values }));
      setDeleting(null); setTyped("");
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
      {adding && (
        <div className="panel">
          <div className="grid2">
            <label>{t("sites.id")}<input className="input mono" value={sfccSiteId} onChange={(e) => setId(e.target.value)} placeholder="RefArch" /></label>
            <label>{t("sites.name")}<input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="RefArch" /></label>
          </div>
          <p className="hint">{t("sites.idHint")}</p>
          <div className="row">
            <button className="btn ghost" onClick={() => setAdding(false)}>{t("common.cancel")}</button>
            <button className="btn primary" disabled={busy || !sfccSiteId.trim()} onClick={add}>{t("sites.add")}</button>
          </div>
        </div>
      )}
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

      {deleting && (
        <>
          <div className="scrim" onClick={() => !busy && setDeleting(null)} />
          <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="del-h">
            <h2 id="del-h">{t("sites.delTitle", { name: deleting.name })}</h2>
            <p>{t("sites.delBody")}</p>
            <ul className="del-list">
              <li>{t("sites.delValues")}</li>
              <li>{t("sites.delPending")}</li>
              <li>{t("sites.delGrants")}</li>
            </ul>
            <p className="hint">{t("sites.delKeep")}</p>
            <label className="label">{t("sites.delType", { id: deleting.sfccSiteId })}
              <input className="input mono" autoFocus value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={deleting.sfccSiteId} />
            </label>
            {error && <p className="error">{error}</p>}
            <div className="row">
              <button className="btn ghost" disabled={busy} onClick={() => setDeleting(null)}>{t("common.cancel")}</button>
              <button className="btn danger-solid" disabled={busy || typed !== deleting.sfccSiteId} onClick={remove}>{busy ? t("sites.deleting") : t("sites.delConfirm")}</button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
