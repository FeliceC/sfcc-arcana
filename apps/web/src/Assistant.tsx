import { useEffect, useRef, useState, type FormEvent } from "react";
import { api, type AssistantSettings, type AssistantTurn } from "./api";
import { useI18n } from "./i18n";
import { Chip } from "./ui";
import { useChanged } from "./live";

interface Line { who: "me" | "assistant"; text: string; tools?: AssistantTurn["tools"]; changesetIds?: string[] }

/** The built-in assistant as a chat that floats over every page and keeps the conversation while you move around. */
export function AssistantDock({ navigate, site }: { navigate: (h: string) => void; site?: string }) {
  const { t } = useI18n();
  const [enabled, setEnabled] = useState(false);
  const [open, setOpen] = useState(false);
  const [lines, setLines] = useState<Line[]>([]);
  const [conversationId, setConversationId] = useState<string | undefined>();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const loadStatus = () => { api.assistantStatus().then((s) => setEnabled(s.enabled)).catch(() => setEnabled(false)); };
  useEffect(loadStatus, []);
  // Admin changes (the assistant settings among them) arrive as "access".
  useChanged(["access"], loadStatus);
  useEffect(() => { end.current?.scrollIntoView({ block: "end" }); }, [lines, busy, open]);

  async function send(e: FormEvent) {
    e.preventDefault();
    const message = text.trim();
    if (!message || busy) return;
    setText(""); setError(null); setBusy(true);
    setLines((l) => [...l, { who: "me", text: message }]);
    try {
      const r = await api.askAssistant({ conversationId, message, site });
      setConversationId(r.conversationId);
      setLines((l) => [...l, { who: "assistant", text: r.reply, tools: r.tools, changesetIds: r.changesetIds }]);
    } catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  }

  if (!enabled) return null;
  if (!open) return (
    <button className="dock-launcher" onClick={() => setOpen(true)} aria-label={t("as.title")} title={t("as.title")}>
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true"><path d="M3 4.5A1.5 1.5 0 0 1 4.5 3h7A1.5 1.5 0 0 1 13 4.5v5a1.5 1.5 0 0 1-1.5 1.5H7l-3 2.5V11h0A1 1 0 0 1 3 10z" /></svg>
      {busy && <span className="dock-dot" />}
    </button>
  );

  return (
    <section className="dock" role="dialog" aria-label={t("as.title")}>
      <header className="dock-head">
        <b>{t("as.title")}</b>
        {site && <span className="mono muted">{site}</span>}
        <span className="spacer" />
        {lines.length > 0 && <button className="btn ghost small" onClick={() => { setLines([]); setConversationId(undefined); setError(null); }}>{t("as.new")}</button>}
        <button className="btn ghost small" onClick={() => setOpen(false)} aria-label={t("as.close")}>✕</button>
      </header>
      <div className="assistant-log" aria-live="polite">
        {lines.length === 0 && <p className="muted">{t("as.intro")}<br /><br />{t("as.examples")}</p>}
        {lines.map((l, i) => (
          <div key={i} className={`assistant-line is-${l.who}`}>
            <div className="assistant-bubble">{l.text}</div>
            {!!l.tools?.length && <div className="assistant-tools">{l.tools.map((x, j) => <Chip key={j} kind={x.ok ? "plain" : "bad"}>{x.name}</Chip>)}</div>}
            {l.changesetIds?.map((id) => (
              <a key={id} className="btn ghost small" href={`#/changesets/${id}`} onClick={(e) => { e.preventDefault(); navigate(`#/changesets/${id}`); }}>{t("as.openChangeset")}</a>
            ))}
          </div>
        ))}
        {busy && <div className="assistant-line is-assistant"><div className="assistant-bubble muted"><span className="spin" aria-hidden="true" /> {t("as.thinking")}</div></div>}
        <div ref={end} />
      </div>
      {error && <p className="error">{error}</p>}
      <form className="assistant-input" onSubmit={send}>
        <textarea className="input" rows={2} maxLength={4000} value={text} placeholder={t("as.placeholder")} onChange={(e) => setText(e.target.value)} autoFocus
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void send(e); } if (e.key === "Escape") setOpen(false); }} />
        <button className="btn primary" disabled={busy || !text.trim()}>{t("as.send")}</button>
      </form>
      <p className="hint">{t("as.privacy")}</p>
    </section>
  );
}

/** Admin: turn the assistant on, give it an Anthropic API key, and decide how far it may go. */
export function AssistantAdmin({ toast }: { toast: (m: string) => void }) {
  const { t } = useI18n();
  const [s, setS] = useState<AssistantSettings | null>(null);
  const [apiKey, setApiKey] = useState("");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { api.assistantSettings().then(setS).catch((e) => setError((e as Error).message)); }, []);
  if (!s) return <div className="page">{error ? <p className="error">{error}</p> : <p className="muted">{t("common.loading")}</p>}</div>;

  async function save(e: FormEvent) {
    e.preventDefault(); setError(null);
    try { setS(await api.saveAssistantSettings({ enabled: s!.enabled, effort: s!.effort, maxLevel: s!.maxLevel, apiKey: apiKey || undefined })); setApiKey(""); toast(t("as.saved")); }
    catch (err) { setError((err as Error).message); }
  }

  return (
    <div className="page">
      <div className="page-head"><div><h1>{t("as.adminTitle")}</h1><p style={{ maxWidth: "70ch" }}>{t("as.adminIntro", { model: s.model })}</p></div></div>
      <form className="panel sso-form" onSubmit={save}>
        <fieldset>
          <label className="sso-switch">
            <input type="checkbox" checked={s.enabled} onChange={(e) => setS({ ...s, enabled: e.target.checked })} />
            <span><b>{t("as.enabled")}</b><span className="hint">{t("as.enabledHint")}</span></span>
          </label>
          <div className="grid2">
            <label>{t("as.apiKey")}<input className="input mono" type="password" autoComplete="new-password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder="sk-ant-…" />
              <span className="hint">{s.hasApiKey ? t("sso.secretKeep") : t("sso.secretNew")}</span></label>
            <label>{t("as.maxLevel")}
              <select className="input" value={s.maxLevel} onChange={(e) => setS({ ...s, maxLevel: e.target.value as AssistantSettings["maxLevel"] })}>
                <option value="read">{t("tok.level.read")}</option>
                <option value="propose">{t("tok.level.propose")}</option>
              </select>
              <span className="hint">{t("as.maxLevelHint")}</span></label>
            <label>{t("as.effort")}
              <select className="input" value={s.effort} onChange={(e) => setS({ ...s, effort: e.target.value as AssistantSettings["effort"] })}>
                {(["low", "medium", "high"] as const).map((x) => <option key={x} value={x}>{t(`as.effort.${x}`)}</option>)}
              </select>
              <span className="hint">{t("as.effortHint")}</span></label>
          </div>
        </fieldset>
        {error && <p className="error">{error}</p>}
        <div className="row"><button className="btn primary">{t("common.save")}</button></div>
      </form>
      <p className="note">{t("as.privacyAdmin")}</p>
    </div>
  );
}
