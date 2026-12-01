import { useEffect, useState } from "react";
import { useChanged } from "./live";
import { api, can, type BackupSchedule, type Grant, type RestorePlan, type RestoreRequest, type Site, type Snapshot } from "./api";
import { useI18n } from "./i18n";
import type { MessageKey } from "./i18n/en";
import { dayLabel } from "./ui";

const FREQS = [0, 1, 6, 12, 24, 168] as const;
const pad = (n: number) => String(n).padStart(2, "0");
/** The schedule stores UTC "HH:MM"; people see and type their own local time. */
export const utcToLocal = (hm: string) => { const [h, m] = hm.split(":").map(Number); const d = new Date(); d.setUTCHours(h!, m!, 0, 0); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
export const localToUtc = (hm: string) => { const [h, m] = hm.split(":").map(Number); const d = new Date(); d.setHours(h!, m!, 0, 0); return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`; };
const localInputValue = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
function loadBackups(canBackup: boolean, onRows: (rows: Snapshot[]) => void, onError: (message: string) => void) {
  if (canBackup) api.backups().then(onRows).catch((e) => onError(e.message));
}
const size = (b: number | null) => b === null ? "" : b < 1024 * 1024 ? `${Math.max(1, Math.round(b / 1024))} KB` : `${(b / 1024 / 1024).toFixed(1)} MB`;

export function Backups({ toast, sites, grants, navigate }: { toast: (m: string) => void; sites: Site[]; grants: Grant[]; navigate: (h: string) => void }) {
  const { t, plural, locale } = useI18n();
  const canBackup = can(grants, "backup");
  const canRestore = can(grants, "restore");
  const isAdmin = can(grants, "admin");
  const [rows, setRows] = useState<Snapshot[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [openRestore, setOpenRestore] = useState<string | null>(null);
  const fmt = (iso: string) => `${dayLabel(iso, locale, t("audit.today"), t("audit.yesterday"))} ${new Date(iso).toLocaleTimeString(locale === "it" ? "it-IT" : "en-GB", { hour: "2-digit", minute: "2-digit" })}`;

  const load = () => loadBackups(canBackup, setRows, setError);
  useEffect(() => { loadBackups(canBackup, setRows, setError); }, [canBackup]);
  useChanged(["backups"], () => { load(); });

  async function now() {
    setBusy(true);
    try { await api.backupNow(); load(); toast(t("bk.created")); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }

  async function remove(b: Snapshot) {
    if (!window.confirm(t("bk.deleteConfirm", { when: fmt(b.createdAt) }))) return;
    try { await api.deleteBackup(b.id); load(); toast(t("bk.deleted")); }
    catch (e) { setError((e as Error).message); }
  }

  return (
    <div className="page">
      <div className="page-head">
        <div><h1>{t("bk.title2")}</h1><p>{t("bk.intro2")}</p></div>
        {canBackup && <button className="btn primary" disabled={busy} onClick={now}>{t("bk.now")}</button>}
      </div>
      {error && <p className="note bad">{error}</p>}

      <div className="bk-cards">
        {canBackup && <Schedule isAdmin={isAdmin} fmt={fmt} />}
        {canRestore && (
          <TimeMachine sites={sites} navigate={navigate} />
        )}
      </div>

      {canBackup && (
        <section className="bk-list">
          <h2>{rows ? plural("bk.kept", rows.length) : t("bk.title")}</h2>
          {rows === null ? <p className="muted">{t("common.loading")}</p> : rows.length === 0 ? <p className="note">{t("bk.none")}</p> : (
            <ul>
              {rows.map((b) => (
                <li key={b.id} className={openRestore === b.id ? "is-open" : ""}>
                  <div className="bk-row">
                    <span className="bk-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><ellipse cx="12" cy="6" rx="7" ry="2.6" /><path d="M5 6v12c0 1.4 3.1 2.6 7 2.6s7-1.2 7-2.6V6" /><path d="M5 12c0 1.4 3.1 2.6 7 2.6s7-1.2 7-2.6" /></svg></span>
                    <span className="bk-what">
                      <b>{fmt(b.createdAt)}</b>
                      <span className="muted">{t(`backup.trigger.${b.trigger}` as MessageKey)}{b.bytes !== null && ` · ${size(b.bytes)}`}</span>
                    </span>
                    {b.missing ? <span className="chip-st is-bad">{t("bk.missing")}</span> : <span className="mono muted bk-sum" title={b.checksum}>sha256 {b.checksum.slice(0, 10)}</span>}
                    <span className="bk-actions">
                      {!b.missing && <a className="btn ghost small" href={`/api/backups/${b.id}/download`}>{t("bk.download")}</a>}
                      {canRestore && !b.missing && <button className="btn ghost small" aria-expanded={openRestore === b.id} onClick={() => setOpenRestore(openRestore === b.id ? null : b.id)}>{t("bk.restoreValues")}</button>}
                      {isAdmin && <button className="btn ghost small danger" onClick={() => remove(b)}>{t("bk.delete")}</button>}
                    </span>
                  </div>
                  {openRestore === b.id && (
                    <RestorePanel sites={sites} navigate={navigate}
                      title={t("bk.restoreTitle", { when: fmt(b.createdAt) })}
                      run={(req) => api.restoreBackup(b.id, req)} intro={t("bk.restoreIntro")} />
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      <p className="note">{t("bk.keyNote")}</p>
      {isAdmin && <p className="note">{t("bk.fullRestore")}</p>}
    </div>
  );
}

function Schedule({ isAdmin, fmt }: { isAdmin: boolean; fmt: (iso: string) => string }) {
  const { t } = useI18n();
  const [s, setS] = useState<BackupSchedule | null>(null);
  const [every, setEvery] = useState(24);
  const [at, setAt] = useState("02:00");
  const [keep, setKeep] = useState(30);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const apply = (x: BackupSchedule) => { setS(x); setEvery(x.everyHours); setKeep(x.keep); setAt(x.at ? utcToLocal(x.at) : "02:00"); };
  useEffect(() => { api.backupSchedule().then(apply).catch((e) => setErr(e.message)); }, []);
  useChanged(["backups"], () => { api.backupSchedule().then(apply).catch(() => undefined); });

  const daily = every >= 24;
  const dirty = s !== null && (every !== s.everyHours || keep !== s.keep || (daily && localToUtc(at) !== (s.at ?? "")));
  async function save() {
    setSaving(true); setErr(null);
    try { apply(await api.setBackupSchedule({ everyHours: every, keep, at: daily ? localToUtc(at) : null })); }
    catch (e) { setErr((e as Error).message); }
    finally { setSaving(false); }
  }

  return (
    <section className="card bk-card">
      <header><div><h3>{t("bk.schedule")}</h3><p className="muted">{s?.next ? t("bk.next", { when: fmt(s.next) }) : s ? t("bk.off") : ""}</p></div></header>
      <div className="bk-form">
        <label><span>{t("bk.every")}</span>
          <select className="input" value={every} disabled={!isAdmin} onChange={(e) => setEvery(Number(e.target.value))}>
            {FREQS.map((h) => <option key={h} value={h}>{t(`bk.freq.${h}` as MessageKey)}</option>)}
          </select>
        </label>
        {daily && every > 0 && (
          <label><span>{t("bk.at")}</span>
            <input className="input" type="time" value={at} disabled={!isAdmin} onChange={(e) => setAt(e.target.value)} />
          </label>
        )}
        {every > 0 && (
          <label><span>{t("bk.keep")}</span>
            <input className="input" type="number" min={1} max={1000} value={keep} disabled={!isAdmin} onChange={(e) => setKeep(Math.max(1, Number(e.target.value) || 1))} />
          </label>
        )}
      </div>
      <p className="muted small">{t("bk.keepNote")}</p>
      {err && <p className="note bad">{err}</p>}
      {isAdmin ? (
        <div className="row"><button className="btn primary" disabled={!dirty || saving} onClick={save}>{t("common.save")}</button></div>
      ) : <p className="muted small">{t("bk.adminOnly")}</p>}
    </section>
  );
}

function TimeMachine({ sites, navigate }: { sites: Site[]; navigate: (h: string) => void }) {
  const { t, locale } = useI18n();
  const [when, setWhen] = useState(() => localInputValue(new Date(Date.now() - 86_400_000)));
  const label = new Date(when).toLocaleString(locale === "it" ? "it-IT" : "en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
  return (
    <section className="card bk-card">
      <header><div><h3>{t("tm.title")}</h3><p className="muted">{t("tm.intro")}</p></div></header>
      <div className="bk-form">
        <label><span>{t("tm.when")}</span>
          <input className="input" type="datetime-local" value={when} max={new Date().toISOString().slice(0, 16)} onChange={(e) => setWhen(e.target.value)} />
        </label>
      </div>
      <RestorePanel key={when} sites={sites} navigate={navigate} flat
        title={t("tm.csTitle", { when: label })}
        run={(req) => api.pointInTime({ ...req, at: new Date(when).toISOString() })} />
    </section>
  );
}

/** Site picker, a dry run that says what would change, then the changeset. Nothing is written before approval. */
function RestorePanel({ sites, navigate, run, title, intro, flat }: {
  sites: Site[]; navigate: (h: string) => void; run: (r: RestoreRequest) => Promise<RestorePlan>; title: string; intro?: string; flat?: boolean;
}) {
  const { t, plural } = useI18n();
  const [site, setSite] = useState("");
  const [plan, setPlan] = useState<RestorePlan | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const siteName = (id: string) => sites.find((s) => s.id === id)?.name ?? id;

  async function go(dryRun: boolean) {
    setBusy(true); setErr(null);
    try {
      const r = await run({ siteId: site || undefined, dryRun, title: site ? `${title} · ${siteName(site)}` : title });
      if (!dryRun && r.changesetId) navigate(`#/changesets/${r.changesetId}`);
      else setPlan(r);
    } catch (e) { setErr((e as Error).message); }
    finally { setBusy(false); }
  }

  return (
    <div className={flat ? "rs-panel flat" : "rs-panel"}>
      {intro && <p className="muted small">{intro}</p>}
      <div className="rs-row">
        <select className="input" value={site} onChange={(e) => { setSite(e.target.value); setPlan(null); }} aria-label={t("rl.site")}>
          <option value="">{t("rl.allSites", { n: sites.length })}</option>
          {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
        <button className="btn" disabled={busy} onClick={() => go(true)}>{t("rs.preview")}</button>
      </div>
      {err && <p className="note bad">{err}</p>}
      {plan && (plan.changes === 0 ? <p className="note">{t("rs.nothing")}{plan.denied ? ` ${plural("rs.denied", plan.denied)}` : ""}</p> : (
        <div className="rs-plan">
          <p><b>{plural("rs.changes", plan.changes)}</b>{plan.cleared > 0 && <> · {plural("rs.cleared", plan.cleared)}</>}</p>
          {plan.bySite.length > 1 && <p className="muted small">{plan.bySite.map((x) => `${siteName(x.siteId)} ${x.changes}`).join(" · ")}</p>}
          {plan.denied > 0 && <p className="muted small">{plural("rs.denied", plan.denied)}</p>}
          {plan.missing > 0 && <p className="muted small">{plural("rs.missing", plan.missing)}</p>}
          <p className="muted small">{t("rs.approval")}</p>
          <div className="row"><button className="btn primary" disabled={busy} onClick={() => go(false)}>{t("rs.create")}</button></div>
        </div>
      ))}
    </div>
  );
}
