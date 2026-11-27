import { useEffect, useState } from "react";
import { api, type AuditEntry } from "./api";
import { useI18n, formatDate } from "./i18n";

export function Audit() {
  const { t, locale } = useI18n();
  const [rows, setRows] = useState<AuditEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { api.audit().then(setRows).catch((e) => setError(e.message)); }, []);
  return (
    <div className="page">
      <div className="page-head"><div><h1>{t("audit.title")}</h1><p>{t("audit.intro")}</p></div></div>
      {error && <p className="error">{error}</p>}
      {rows === null ? <p className="muted">{t("common.loading")}</p> : (
        <div className="list audit">
          <div className="head"><span>{t("audit.colWhen")}</span><span>{t("audit.colWho")}</span><span>{t("audit.colWhat")}</span><span>{t("audit.colDetails")}</span></div>
          {rows.map((r) => (
            <div key={r.id}>
              <span className="mono muted">{formatDate(r.createdAt, locale)}</span>
              <span>{r.actor ?? <span className="muted">{t("audit.system")}</span>}</span>
              <span className="mono">{r.action}</span>
              <span className="mono muted details" title={r.details ? JSON.stringify(r.details) : ""}>{r.details ? JSON.stringify(r.details) : ""}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
