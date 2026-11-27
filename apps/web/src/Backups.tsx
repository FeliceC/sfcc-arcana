import { useEffect, useState } from "react";
import { api, type Snapshot } from "./api";
import { useI18n, formatDate } from "./i18n";

export function Backups({ toast }: { toast: (m: string) => void }) {
  const [rows, setRows] = useState<Snapshot[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { t, locale } = useI18n();
  const load = () => api.backups().then(setRows).catch((e) => setError(e.message));
  useEffect(() => { load(); }, []);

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
        <div className="list">
          <div className="head"><span>{t("bk.colFile")}</span><span>{t("bk.colTrigger")}</span><span>{t("bk.colChecksum")}</span><span></span><span>Created</span></div>
          {rows.map((b) => (
            <div key={b.id}>
              <a href={`/api/backups/${b.id}/download`} className="mono" style={{ color: "var(--action)" }}>{b.storageUri.split("/").pop()}</a>
              <span className="pill">{b.trigger}</span>
              <span className="mono muted" title={b.checksum}>{b.checksum.slice(0, 10)}…</span>
              <span></span>
              <span className="mono muted">{formatDate(b.createdAt, locale)}</span>
            </div>
          ))}
        </div>
      )}
      <p className="note">{t("bk.keyNote")}</p>
    </div>
  );
}
