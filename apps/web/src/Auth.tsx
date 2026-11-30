import { useEffect, useState, type FormEvent } from "react";
import { api, type User } from "./api";
import { Seal } from "./Seal";
import { useI18n } from "./i18n";
import type { MessageKey } from "./i18n/en";
import { LangSwitch } from "./LangSwitch";

export function Auth({ needsSetup, onDone }: { needsSetup: boolean; onDone: (u: User) => void }) {
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { t } = useI18n();
  const [sso, setSso] = useState<string | null>(null);
  const [challenge, setChallenge] = useState<string | null>(null);
  useEffect(() => { api.status().then((s) => setSso(s.oidc?.label ?? null)).catch(() => {}); }, []);
  // Back from the provider with an error: show it once, then clean the address bar.
  useEffect(() => {
    const code = new URLSearchParams(location.search).get("oidc_error");
    if (!code) return;
    const known = ["denied", "no_email", "email_taken", "disabled", "provider"];
    setError(t(`auth.oidcError.${known.includes(code) ? code : "failed"}` as MessageKey));
    history.replaceState(null, "", location.pathname + location.hash);
  }, [t]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      if (needsSetup) { onDone((await api.setup({ email, displayName: name, password })).user); return; }
      const r = await api.login(email, password);
      if (r.user) onDone(r.user);
      else if (r.challenge) { setChallenge(r.challenge); setPassword(""); }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (challenge) return <TwoFactorStep challenge={challenge} onDone={onDone} onRestart={() => setChallenge(null)} />;

  return (
    <div className="auth">
      <form onSubmit={submit}>
        <Seal size={40} />
        <h1>{needsSetup ? t("auth.setupTitle") : t("auth.signIn")}</h1>
        {needsSetup && <p className="muted" style={{ margin: 0 }}>{t("auth.setupIntro")}</p>}
        <label>{t("auth.email")}<input className="input" type="email" required autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} /></label>
        {needsSetup && <label>{t("auth.name")}<input className="input" required value={name} onChange={(e) => setName(e.target.value)} /></label>}
        <label>{t("auth.password")}<input className="input" type="password" required minLength={needsSetup ? 12 : 1}
          autoComplete={needsSetup ? "new-password" : "current-password"} value={password} onChange={(e) => setPassword(e.target.value)} />
          {needsSetup && <span className="hint">{t("auth.passwordHint")}</span>}
        </label>
        {error && <p className="error">{error}</p>}
        <button className="btn primary" disabled={busy}>{needsSetup ? t("auth.createAdmin") : t("auth.signIn")}</button>
        {sso && !needsSetup && (
          <>
            <div className="auth-or"><span>{t("auth.or")}</span></div>
            <a className="btn sso" href="/api/auth/oidc/start">{t("auth.withSso", { name: sso })}</a>
          </>
        )}
        <LangSwitch />
      </form>
    </div>
  );
}
/** The 6 digits from an authenticator app; phones show a digit keyboard and can fill it in. */
export function OneTimeCodeInput({ value, onChange }: { value: string; onChange: (code: string) => void }) {
  return <input className="input mono" required inputMode="numeric" pattern="[0-9]{6}" maxLength={6} autoComplete="one-time-code" autoFocus
    value={value} onChange={(e) => onChange(e.target.value.replace(/\D/g, ""))} />;
}

/** Second sign-in step: the code from the authenticator app, or one of the recovery codes. */
function TwoFactorStep({ challenge, onDone, onRestart }: { challenge: string; onDone: (u: User) => void; onRestart: () => void }) {
  const { t } = useI18n();
  const [code, setCode] = useState("");
  const [useRecovery, setUseRecovery] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null);
    try { onDone((await api.loginTwoFactor(challenge, code)).user); }
    catch (err) { setError((err as Error).message); setCode(""); }
    finally { setBusy(false); }
  }

  return (
    <div className="auth">
      <form onSubmit={submit}>
        <Seal size={40} />
        <h1>{t("auth.twoFactorTitle")}</h1>
        <p className="muted" style={{ margin: 0 }}>{t(useRecovery ? "auth.recoveryIntro" : "auth.twoFactorIntro")}</p>
        {useRecovery
          ? <label>{t("auth.recoveryCode")}<input className="input mono" required autoComplete="off" autoFocus value={code} onChange={(e) => setCode(e.target.value)} /></label>
          : <label>{t("auth.code")}<OneTimeCodeInput value={code} onChange={setCode} /></label>}
        {error && <p className="error">{error}</p>}
        <button className="btn primary" disabled={busy}>{t("auth.verify")}</button>
        <button type="button" className="btn ghost" onClick={() => { setUseRecovery(!useRecovery); setCode(""); setError(null); }}>
          {t(useRecovery ? "auth.useApp" : "auth.useRecovery")}
        </button>
        <button type="button" className="btn ghost" onClick={onRestart}>{t("auth.startAgain")}</button>
      </form>
    </div>
  );
}