import { useEffect, useState } from "react";
import { useChanged } from "./live";
import { api, type Snapshot } from "./api";
import { useI18n } from "./i18n";
import type { MessageKey } from "./i18n/en";
import { dayLabel } from "./ui";

export function Backups({ toast }: { toast: (m: string) => void }) {
  const [rows, setRows] = useState<Snapshot[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { t, locale } = useI18n();
  const load = () => api.backups().then(setRows).catch((e) => setError(e.message));
  useEffect(() => { load(); }, []);
  useChanged(["backups"], () => { void load(); });

  async function now() {
    setBusy(true);
    try { await api.backupNow(); await load(); toast(t("bk.created")); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }

  return (
    <div className="page">
      <div className="page-head">
        <div><h1>{t("bk.title")}</h1><p>{t("bk.intro")}</p></div>
        <button className="btn primary" disabled={busy} onClick={now}>{t("bk.now")}</button>
      </div>
      {error && <p className="error">{error}</p>}
      {rows === null ? <p className="muted">{t("common.loading")}</p> : rows.length === 0 ? <p className="note">{t("bk.none")}</p> : (
        <div className="files">
          <div className="files-status"><span className="dot" />{t("bk.kept", { n: rows.length })}</div>
          <ul className="files-grid">
            {rows.map((b) => (
              <li key={b.id}>
                <a className="file" href={`/api/backups/${b.id}/download`} title={b.storageUri.split("/").pop()}>
                  <span className="file-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><ellipse cx="12" cy="6" rx="7" ry="2.6" /><path d="M5 6v12c0 1.4 3.1 2.6 7 2.6s7-1.2 7-2.6V6" /><path d="M5 12c0 1.4 3.1 2.6 7 2.6s7-1.2 7-2.6" /></svg></span>
                  <span className="file-name">{t(`backup.trigger.${b.trigger}` as MessageKey)}</span>
                  <span className="file-kind">{dayLabel(b.createdAt, locale, t("audit.today"), t("audit.yesterday"))} {new Date(b.createdAt).toLocaleTimeString(locale === "it" ? "it-IT" : "en-GB", { hour: "2-digit", minute: "2-digit" })}</span>
                  <span className="file-sum mono" title={b.checksum}>sha256 {b.checksum.slice(0, 10)}</span>
                  <span className="file-dl">{t("bk.download")}</span>
                </a>
              </li>
            ))}
          </ul>
        </div>
      )}
      <p className="note">{t("bk.keyNote")}</p>
    </div>
  );
}
