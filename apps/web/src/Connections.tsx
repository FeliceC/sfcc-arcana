import { useEffect, useState, type FormEvent } from "react";
import { api, INSTANCES, type InstanceType, type SfccEnv, type SfccEnvInput } from "./api";
import { formatDate, useI18n } from "./i18n";

export function Connections({ toast }: { toast: (m: string) => void }) {
  const { t, locale } = useI18n();
  const [envs, setEnvs] = useState<SfccEnv[] | null>(null);
  const [open, setOpen] = useState<string | "new" | null>(null);
  const [testing, setTesting] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = () => api.environments().then(setEnvs).catch((e) => setError(e.message));
  useEffect(() => { load(); }, []);

  const run = async (fn: () => Promise<unknown>, msg: string) => {
    setError(null);
    try { await fn(); await load(); toast(msg); return true; } catch (e) { setError((e as Error).message); return false; }
  };
  const test = async (id: string) => {
    setTesting(id); setError(null);
    try { const r = await api.testEnvironment(id); await load(); toast(r.message); }
    catch (e) { setError((e as Error).message); }
    finally { setTesting(null); }
  };

  return (
    <div className="page">
      <div className="page-head">
        <div><h1>{t("conn.title")}</h1><p style={{ maxWidth: "70ch" }}>{t("conn.intro")}</p></div>
        {open !== "new" && <button className="btn primary" onClick={() => setOpen("new")}>{t("conn.add")}</button>}
      </div>
      {error && <p className="error">{error}</p>}
      {open === "new" && <EnvForm onCancel={() => setOpen(null)}
        onSave={async (b) => { if (await run(() => api.createEnvironment(b), t("conn.saved"))) setOpen(null); }} />}
      {envs === null ? <p className="muted">{t("common.loading")}</p> : envs.length === 0 && open !== "new" ? <p className="note">{t("conn.none")}</p> : (
        <div className="cards">
          {envs.map((e) => open === e.id ? (
            <EnvForm key={e.id} env={e} onCancel={() => setOpen(null)}
              onDelete={async () => { if (confirm(t("conn.deleteConfirm", { name: e.name })) && await run(() => api.deleteEnvironment(e.id), t("conn.deleted"))) setOpen(null); }}
              onSave={async (b) => { if (await run(() => api.updateEnvironment(e.id, b), t("conn.saved"))) setOpen(null); }} />
          ) : (
            <article key={e.id} className="card">
              <header>
                <div><h3>{e.name}</h3><span className="mono muted">{e.host}</span></div>
                <span className="pill">{t(`inst.${e.kind}`)}</span>
              </header>
              <dl className="facts">
                <dt>{t("conn.clientId")}</dt><dd className="mono">{e.clientId ?? "—"}</dd>
                <dt>{t("conn.clientSecret")}</dt><dd>{e.hasSecret ? t("conn.secretStored") : t("conn.noSecret")}</dd>
                <dt>{t("conn.apiVersion")}</dt><dd className="mono">{e.apiVersion}</dd>
              </dl>
              {!e.writable && <p className="hint" style={{ margin: 0 }}>{t("conn.readOnly")}</p>}
              <p className={`status ${e.lastTestOk === null ? "" : e.lastTestOk ? "ok" : "bad"}`}>
                <span className="dot" />
                {e.lastTestAt ? <>{e.lastTestMessage} <span className="muted">· {t("conn.lastTest", { date: formatDate(e.lastTestAt, locale) })}</span></> : t("conn.never")}
              </p>
              <div className="row" style={{ gap: 6 }}>
                <button className="btn" disabled={testing === e.id || !e.hasSecret} onClick={() => test(e.id)}>{testing === e.id ? t("conn.testing") : t("conn.test")}</button>
                <button className="btn ghost" onClick={() => setOpen(e.id)}>{t("common.edit")}</button>
              </div>
            </article>
          ))}
        </div>
      )}
      <p className="note">{t("conn.ocapiNote")}</p>
    </div>
  );
}

function EnvForm({ env, onSave, onCancel, onDelete }: {
  env?: SfccEnv; onSave: (b: SfccEnvInput) => void; onCancel: () => void; onDelete?: () => void;
}) {
  const { t } = useI18n();
  const [b, setB] = useState<SfccEnvInput>({
    name: env?.name ?? "", kind: env?.kind ?? "sandbox", host: env?.host ?? "",
    clientId: env?.clientId ?? "", clientSecret: "", apiVersion: env?.apiVersion ?? "v24_5",
  });
  const submit = (e: FormEvent) => { e.preventDefault(); onSave({ ...b, clientSecret: b.clientSecret || undefined }); };
  return (
    <form className="panel" onSubmit={submit} style={{ gridColumn: "1 / -1" }}>
      <div className="grid2">
        <label>{t("conn.name")}<input className="input" required value={b.name} onChange={(e) => setB({ ...b, name: e.target.value })} /></label>
        <label>{t("conn.kind")}
          <select className="input" value={b.kind} onChange={(e) => setB({ ...b, kind: e.target.value as InstanceType })}>
            {(["sandbox", ...INSTANCES] as InstanceType[]).map((i) => <option key={i} value={i}>{t(`inst.${i}`)}</option>)}
          </select>
        </label>
        <label>{t("conn.host")}<input className="input mono" required value={b.host} placeholder="zzxx-001.dx.commercecloud.salesforce.com"
          onChange={(e) => setB({ ...b, host: e.target.value.trim() })} /><span className="hint">{t("conn.hostHint")}</span></label>
        <label>{t("conn.apiVersion")}<input className="input mono" value={b.apiVersion} onChange={(e) => setB({ ...b, apiVersion: e.target.value })} /></label>
        <label>{t("conn.clientId")}<input className="input mono" autoComplete="off" value={b.clientId ?? ""} onChange={(e) => setB({ ...b, clientId: e.target.value })} /></label>
        <label>{t("conn.clientSecret")}<input className="input mono" type="password" autoComplete="new-password" value={b.clientSecret ?? ""}
          onChange={(e) => setB({ ...b, clientSecret: e.target.value })} />
          <span className="hint">{env?.hasSecret ? t("conn.secretKeep") : t("conn.secretNew")}</span></label>
      </div>
      <div className="row" style={{ justifyContent: "space-between" }}>
        <span>{onDelete && <button type="button" className="btn danger" onClick={onDelete}>{t("common.delete")}</button>}</span>
        <span style={{ display: "flex", gap: 6 }}>
          <button type="button" className="btn ghost" onClick={onCancel}>{t("common.cancel")}</button>
          <button className="btn primary">{t("common.save")}</button>
        </span>
      </div>
    </form>
  );
}
