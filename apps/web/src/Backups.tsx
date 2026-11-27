import { useEffect, useState } from "react";
import { api, type Snapshot } from "./api";

export function Backups({ toast }: { toast: (m: string) => void }) {
  const [rows, setRows] = useState<Snapshot[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = () => api.backups().then(setRows).catch((e) => setError(e.message));
  useEffect(() => { load(); }, []);

  async function now() {
    setBusy(true);
    try { await api.backupNow(); await load(); toast("Backup created"); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }

  return (
    <div className="page">
      <div className="page-head">
        <div><h1>Backups</h1><p>Automatic every 24 hours, and on demand. Secrets stay encrypted inside the backup.</p></div>
        <button className="btn primary" disabled={busy} onClick={now}>Back up now</button>
      </div>
      {error && <p className="error">{error}</p>}
      {rows === null ? <p className="muted">Loading…</p> : rows.length === 0 ? <p className="note">No backups yet.</p> : (
        <div className="list">
          <div className="head"><span>File</span><span>Trigger</span><span>Checksum</span><span></span><span>Created</span></div>
          {rows.map((b) => (
            <div key={b.id}>
              <a href={`/api/backups/${b.id}/download`} className="mono" style={{ color: "var(--action)" }}>{b.storageUri.split("/").pop()}</a>
              <span className="pill">{b.trigger}</span>
              <span className="mono muted" title={b.checksum}>{b.checksum.slice(0, 10)}…</span>
              <span></span>
              <span className="mono muted">{new Date(b.createdAt).toLocaleString()}</span>
            </div>
          ))}
        </div>
      )}
      <p className="note">The master key is not in these files. Keep a copy of it somewhere else: without it the secrets in a backup cannot be read.</p>
    </div>
  );
}
