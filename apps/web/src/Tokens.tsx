import { useEffect, useState, type FormEvent } from "react";
import { api, type ApiToken } from "./api";
import { formatDate, useI18n } from "./i18n";
import { Chip } from "./ui";

/** Personal tokens for MCP clients such as Claude Code. They act as you, and can never approve or publish. */
export function Tokens({ toast }: { toast: (m: string) => void }) {
  const { t, locale } = useI18n();
  const [tokens, setTokens] = useState<ApiToken[] | null>(null);
  const [form, setForm] = useState({ name: "", level: "read" as ApiToken["level"], days: 30 });
  const [created, setCreated] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const load = () => api.tokens().then(setTokens).catch((e) => setError((e as Error).message));
  useEffect(() => { void load(); }, []);

  async function create(e: FormEvent) {
    e.preventDefault(); setError(null);
    try { const r = await api.createToken(form); setCreated(r.token); setCopied(false); setForm({ ...form, name: "" }); await load(); }
    catch (err) { setError((err as Error).message); }
  }
  async function revoke(token: ApiToken) {
    if (!window.confirm(t("tok.revokeConfirm", { name: token.name }))) return;
    try { await api.revokeToken(token.id); toast(t("tok.revoked")); await load(); } catch (err) { setError((err as Error).message); }
  }
  const state = (x: ApiToken) => x.revokedAt ? "revoked" : new Date(x.expiresAt) < new Date() ? "expired" : "active";

  return (
    <div className="page">
      <div className="page-head"><div><h1>{t("tok.title")}</h1><p style={{ maxWidth: "70ch" }}>{t("tok.intro")}</p></div></div>
      {error && <p className="error">{error}</p>}
      {created && (
        <div className="callout">
          <b>{t("tok.createdTitle")}</b>
          <p>{t("tok.createdText")}</p>
          <div className="sso-callback"><code>{created}</code>
            <button type="button" className="btn ghost small" onClick={async () => { try { await navigator.clipboard.writeText(created); setCopied(true); } catch { /* still selectable */ } }}>{copied ? t("sites.copied") : t("sites.copy")}</button></div>
        </div>
      )}
      <form className="panel" onSubmit={create}>
        <div className="grid2">
          <label>{t("tok.name")}<input className="input" required maxLength={80} value={form.name} placeholder="Claude Code" onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
          <label>{t("tok.level")}
            <select className="input" value={form.level} onChange={(e) => setForm({ ...form, level: e.target.value as ApiToken["level"] })}>
              <option value="read">{t("tok.level.read")}</option>
              <option value="propose">{t("tok.level.propose")}</option>
            </select>
            <span className="hint">{t(form.level === "read" ? "tok.levelHint.read" : "tok.levelHint.propose")}</span>
          </label>
          <label>{t("tok.days")}
            <select className="input" value={form.days} onChange={(e) => setForm({ ...form, days: Number(e.target.value) })}>
              {[7, 30, 90].map((d) => <option key={d} value={d}>{t("tok.daysN", { n: d })}</option>)}
            </select>
          </label>
        </div>
        <div className="row"><button className="btn primary">{t("tok.create")}</button></div>
      </form>
      {tokens && tokens.length > 0 && (
        <table className="imp-table" style={{ marginTop: 18 }}>
          <thead><tr><th>{t("tok.name")}</th><th>{t("tok.level")}</th><th>{t("tok.expires")}</th><th>{t("tok.lastUsed")}</th><th /></tr></thead>
          <tbody>
            {tokens.map((x) => (
              <tr key={x.id}>
                <td><b>{x.name}</b> <Chip kind={state(x) === "active" ? "done" : "plain"}>{t(`tok.state.${state(x)}`)}</Chip></td>
                <td>{t(`tok.level.${x.level}`)}</td>
                <td>{formatDate(x.expiresAt, locale)}</td>
                <td>{x.lastUsedAt ? formatDate(x.lastUsedAt, locale) : "—"}</td>
                <td>{state(x) === "active" && <button className="btn ghost danger-text" onClick={() => revoke(x)}>{t("tok.revoke")}</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="note">{t("tok.never")}</p>
    </div>
  );
}
