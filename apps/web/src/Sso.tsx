import { useEffect, useState, type FormEvent } from "react";
import { api, type Role, type SsoRoleMapping, type SsoSettings, type SsoSettingsInput } from "./api";
import { useI18n } from "./i18n";

/** Single sign-on with an OpenID Connect provider, set by an admin and applied at once. */
export function Sso({ toast }: { toast: (m: string) => void }) {
  const { t } = useI18n();
  const [saved, setSaved] = useState<SsoSettings | null>(null);
  const [form, setForm] = useState<SsoSettingsInput | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [test, setTest] = useState<{ ok: boolean; text: string } | null>(null);
  const [copied, setCopied] = useState(false);

  const show = (s: SsoSettings) => {
    setSaved(s);
    setForm({ enabled: s.enabled, issuer: s.issuer, clientId: s.clientId, clientSecret: "", scopes: s.scopes, label: s.label,
      publicUrl: s.publicUrl || location.origin, linkByEmail: s.linkByEmail });
  };
  useEffect(() => { api.ssoSettings().then(show).catch((e) => setError((e as Error).message)); }, []);
  if (!form || !saved) return <div className="page">{error ? <p className="error">{error}</p> : <p className="muted">{t("common.loading")}</p>}</div>;

  const readOnly = saved.managedByEnv;
  const callback = `${form.publicUrl.replace(/\/+$/, "")}/api/auth/oidc/callback`;
  const set = (patch: Partial<SsoSettingsInput>) => setForm({ ...form, ...patch });

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null);
    try { show(await api.saveSsoSettings({ ...form!, clientSecret: form!.clientSecret || undefined })); toast(t("sso.saved")); }
    catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  }
  async function testIssuer() {
    setTest(null); setError(null);
    try {
      const r = await api.testSsoIssuer(form!.issuer);
      setTest(r.ok ? { ok: true, text: t("sso.testOk", { issuer: r.issuer ?? "" }) } : { ok: false, text: t("sso.testFailed", { error: r.error ?? "" }) });
    } catch (err) { setTest({ ok: false, text: (err as Error).message }); }
  }
  async function copyCallback() {
    try { await navigator.clipboard.writeText(callback); setCopied(true); setTimeout(() => setCopied(false), 1600); } catch { /* clipboard blocked: the URL is still selectable */ }
  }

  return (
    <div className="page">
      <div className="page-head"><div><h1>{t("sso.title")}</h1><p style={{ maxWidth: "70ch" }}>{t("sso.intro")}</p></div></div>
      {readOnly && <p className="note">{t("sso.managedByEnv")}</p>}
      <form className="panel sso-form" onSubmit={save}>
        <fieldset disabled={readOnly || busy}>
          <label className="sso-switch">
            <input type="checkbox" checked={form.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
            <span><b>{t("sso.enabled")}</b><span className="hint">{t("sso.enabledHint")}</span></span>
          </label>
          <div className="grid2">
            <label>{t("sso.issuer")}
              <span className="sso-inline">
                <input className="input mono" value={form.issuer} placeholder="https://login.microsoftonline.com/<tenant>/v2.0" onChange={(e) => { set({ issuer: e.target.value }); setTest(null); }} />
                <button type="button" className="btn" disabled={!form.issuer.trim()} onClick={testIssuer}>{t("sso.test")}</button>
              </span>
              {test ? <span className={test.ok ? "hint ok-text" : "error"}>{test.text}</span> : <span className="hint">{t("sso.issuerHint")}</span>}
            </label>
            <label>{t("sso.label")}<input className="input" value={form.label} onChange={(e) => set({ label: e.target.value })} placeholder="Microsoft" />
              <span className="hint">{t("sso.labelHint", { label: form.label || "SSO" })}</span></label>
            <label>{t("sso.clientId")}<input className="input mono" autoComplete="off" value={form.clientId} onChange={(e) => set({ clientId: e.target.value })} /></label>
            <label>{t("sso.clientSecret")}<input className="input mono" type="password" autoComplete="new-password" value={form.clientSecret ?? ""}
              onChange={(e) => set({ clientSecret: e.target.value })} />
              <span className="hint">{saved.hasClientSecret ? t("sso.secretKeep") : t("sso.secretNew")}</span></label>
            <label>{t("sso.publicUrl")}<input className="input mono" value={form.publicUrl} onChange={(e) => set({ publicUrl: e.target.value })} />
              <span className="hint">{t("sso.publicUrlHint")}</span></label>
            <label>{t("sso.scopes")}<input className="input mono" value={form.scopes} onChange={(e) => set({ scopes: e.target.value })} /></label>
          </div>
          <div className="sso-callback">
            <span className="muted">{t("sso.callback")}</span>
            <code>{callback}</code>
            <button type="button" className="btn ghost small" onClick={copyCallback}>{copied ? t("sites.copied") : t("sites.copy")}</button>
          </div>
          <label className="sso-switch">
            <input type="checkbox" checked={form.linkByEmail} onChange={(e) => set({ linkByEmail: e.target.checked })} />
            <span><b>{t("sso.linkByEmail")}</b><span className="hint">{t("sso.linkByEmailHint")}</span></span>
          </label>
        </fieldset>
        {error && <p className="error">{error}</p>}
        {!readOnly && <div className="row"><button className="btn primary" disabled={busy}>{t("common.save")}</button></div>}
      </form>
      <RoleMappingForm toast={toast} />
      <p className="note">{t("sso.breakGlass")}</p>
    </div>
  );
}

/** Provider groups → roles, applied at every sign-in. */
function RoleMappingForm({ toast }: { toast: (m: string) => void }) {
  const { t } = useI18n();
  const [roles, setRoles] = useState<Role[] | null>(null);
  const [form, setForm] = useState<SsoRoleMapping | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    Promise.all([api.roles(), api.ssoRoleMapping()]).then(([r, m]) => { setRoles(r); setForm(m); }).catch((e) => setError((e as Error).message));
  }, []);
  if (!form || !roles) return error ? <p className="error">{error}</p> : null;

  const setRow = (index: number, patch: Partial<SsoRoleMapping["mappings"][number]>) =>
    setForm({ ...form, mappings: form.mappings.map((m, i) => (i === index ? { ...m, ...patch } : m)) });
  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null);
    try { setForm(await api.saveSsoRoleMapping({ ...form!, mappings: form!.mappings.filter((m) => m.group.trim() && m.roleId) })); toast(t("sso.rolesSaved")); }
    catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  }

  return (
    <form className="panel sso-form" onSubmit={save}>
      <fieldset disabled={busy}>
        <div>
          <h2 className="panel-title">{t("sso.rolesTitle")}</h2>
          <p className="hint">{t("sso.rolesIntro")}</p>
        </div>
        <label style={{ maxWidth: 320 }}>{t("sso.rolesClaim")}
          <input className="input mono" value={form.claim} onChange={(e) => setForm({ ...form, claim: e.target.value })} />
        </label>
        {form.mappings.length === 0 && <p className="muted">{t("sso.rolesNone")}</p>}
        {form.mappings.map((m, index) => (
          <div className="sso-mapping" key={index}>
            <input className="input mono" placeholder={t("sso.rolesGroup")} aria-label={t("sso.rolesGroup")} value={m.group} onChange={(e) => setRow(index, { group: e.target.value })} />
            <span aria-hidden="true">→</span>
            <select className="input" aria-label={t("sso.rolesRole")} value={m.roleId} onChange={(e) => setRow(index, { roleId: e.target.value })}>
              <option value="">{t("sso.rolesPick")}</option>
              {roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select>
            <button type="button" className="btn ghost danger-text" onClick={() => setForm({ ...form, mappings: form.mappings.filter((_, i) => i !== index) })}>{t("common.delete")}</button>
          </div>
        ))}
        <div><button type="button" className="btn" onClick={() => setForm({ ...form, mappings: [...form.mappings, { group: "", roleId: "" }] })}>{t("sso.rolesAdd")}</button></div>
        <p className="hint">{t("sso.rolesEntra")}</p>
      </fieldset>
      {error && <p className="error">{error}</p>}
      <div className="row"><button className="btn primary" disabled={busy}>{t("common.save")}</button></div>
    </form>
  );
}
