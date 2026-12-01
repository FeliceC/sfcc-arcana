import { useEffect, useState, type FormEvent } from "react";
import qrcode from "qrcode-generator";
import { api, type AccountSecurity } from "./api";
import { useI18n } from "./i18n";
import { OneTimeCodeInput } from "./Auth";

const QR_CELL_PIXELS = 4;

/** The signed-in person's own account: password and two-factor sign-in. */
export function Account({ toast }: { toast: (m: string) => void }) {
  const { t } = useI18n();
  const [security, setSecurity] = useState<AccountSecurity | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = () => api.account().then(setSecurity).catch((e) => setError((e as Error).message));
  useEffect(() => { void load(); }, []);

  return (
    <div className="page">
      <div className="page-head"><div><h1>{t("account.title")}</h1><p style={{ maxWidth: "70ch" }}>{t("account.intro")}</p></div></div>
      {error && <p className="error">{error}</p>}
      {security === null ? <p className="muted">{t("common.loading")}</p> : !security.hasPassword
        ? <p className="note">{t("account.ssoOnly")}</p>
        : <>
            <PasswordForm toast={toast} />
            <TwoFactor security={security} toast={toast} onChanged={load} />
          </>}
    </div>
  );
}

function PasswordForm({ toast }: { toast: (m: string) => void }) {
  const { t } = useI18n();
  const [form, setForm] = useState({ currentPassword: "", newPassword: "", repeated: "" });
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault(); setError(null);
    if (form.newPassword !== form.repeated) { setError(t("account.passwordsDiffer")); return; }
    try {
      await api.changePassword(form.currentPassword, form.newPassword);
      setForm({ currentPassword: "", newPassword: "", repeated: "" });
      toast(t("account.passwordChanged"));
    } catch (err) { setError((err as Error).message); }
  }

  return (
    <form className="panel" onSubmit={submit}>
      <h2>{t("account.passwordTitle")}</h2>
      <p className="muted">{t("account.passwordIntro")}</p>
      <div className="grid2">
        <label>{t("account.currentPassword")}<input className="input" type="password" required autoComplete="current-password"
          value={form.currentPassword} onChange={(e) => setForm({ ...form, currentPassword: e.target.value })} /></label>
        <span />
        <label>{t("account.newPassword")}<input className="input" type="password" required minLength={12} autoComplete="new-password"
          value={form.newPassword} onChange={(e) => setForm({ ...form, newPassword: e.target.value })} />
          <span className="hint">{t("auth.passwordHint")}</span></label>
        <label>{t("account.repeatPassword")}<input className="input" type="password" required minLength={12} autoComplete="new-password"
          value={form.repeated} onChange={(e) => setForm({ ...form, repeated: e.target.value })} /></label>
      </div>
      {error && <p className="error">{error}</p>}
      <div className="row"><button className="btn primary">{t("account.changePassword")}</button></div>
    </form>
  );
}

function TwoFactor({ security, toast, onChanged }: { security: AccountSecurity; toast: (m: string) => void; onChanged: () => void }) {
  const { t } = useI18n();
  const [setup, setSetup] = useState<{ secret: string; uri: string } | null>(null);
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);

  const attempt = async (action: () => Promise<void>) => {
    setError(null);
    try { await action(); } catch (err) { setError((err as Error).message); }
  };
  const start = (e: FormEvent) => { e.preventDefault(); return attempt(async () => { setSetup(await api.beginTwoFactor(password)); setPassword(""); setCode(""); }); };
  const confirm = (e: FormEvent) => { e.preventDefault(); return attempt(async () => {
    setRecoveryCodes((await api.confirmTwoFactor(code)).recoveryCodes);
    setSetup(null); setCode(""); toast(t("account.twoFactorOn")); onChanged();
  }); };
  const disable = (e: FormEvent) => { e.preventDefault(); return attempt(async () => {
    await api.disableTwoFactor(password, code);
    setPassword(""); setCode(""); setRecoveryCodes(null); toast(t("account.twoFactorOff")); onChanged();
  }); };

  return (
    <div className="panel">
      <h2>{t("account.twoFactorTitle")}</h2>
      <p className="muted">{t(security.twoFactor.enabled ? "account.twoFactorEnabled" : "account.twoFactorDisabled", { n: security.twoFactor.recoveryCodesLeft })}</p>
      {error && <p className="error">{error}</p>}
      {recoveryCodes && <RecoveryCodes codes={recoveryCodes} />}
      {!security.twoFactor.enabled && !setup && (
        <form onSubmit={start}>
          <label>{t("account.currentPassword")}<input className="input" type="password" required autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
          <div className="row"><button className="btn primary">{t("account.setUp")}</button></div>
        </form>
      )}
      {setup && (
        <form onSubmit={confirm}>
          <p>{t("account.scan")}</p>
          <img src={qrDataUrl(setup.uri)} alt={t("account.qrAlt")} width={200} height={200} style={{ imageRendering: "pixelated" }} />
          <p className="hint">{t("account.typeSecret")} <code className="mono">{setup.secret}</code></p>
          <label>{t("auth.code")}<OneTimeCodeInput value={code} onChange={setCode} /></label>
          <div className="row">
            <button type="button" className="btn ghost" onClick={() => setSetup(null)}>{t("common.cancel")}</button>
            <button className="btn primary">{t("account.confirm")}</button>
          </div>
        </form>
      )}
      {security.twoFactor.enabled && (
        <form onSubmit={disable}>
          <div className="grid2">
            <label>{t("account.currentPassword")}<input className="input" type="password" required autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
            <label>{t("account.codeOrRecovery")}<input className="input mono" required autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} /></label>
          </div>
          <div className="row"><button className="btn ghost danger-text">{t("account.turnOff")}</button></div>
        </form>
      )}
    </div>
  );
}

function RecoveryCodes({ codes }: { codes: string[] }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  return (
    <div className="callout">
      <b>{t("account.recoveryTitle")}</b>
      <p>{t("account.recoveryText")}</p>
      <pre className="mono">{codes.join("\n")}</pre>
      <button type="button" className="btn ghost small"
        onClick={async () => { try { await navigator.clipboard.writeText(codes.join("\n")); setCopied(true); } catch { /* still selectable */ } }}>
        {copied ? t("sites.copied") : t("sites.copy")}
      </button>
    </div>
  );
}

function qrDataUrl(uri: string): string {
  const code = qrcode(0, "M");
  code.addData(uri);
  code.make();
  return code.createDataURL(QR_CELL_PIXELS, QR_CELL_PIXELS * 2);
}