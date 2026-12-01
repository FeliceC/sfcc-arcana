import { useEffect, useState, type FormEvent } from "react";
import { api, WEBHOOK_FORMATS, type InboundWebhook, type WebhookDelivery, type WebhookEndpoint, type WebhookFormat } from "./api";
import { formatDate, useI18n } from "./i18n";
import { Chip } from "./ui";

type Run = (fn: () => Promise<unknown>, done?: string) => Promise<boolean>;

/** Admin: webhooks out (activity sent to other systems) and in (other systems asking sfcc-arcana to act). */
export function Webhooks({ toast }: { toast: (m: string) => void }) {
  const { t } = useI18n();
  const [tab, setTab] = useState<"out" | "in">("out");
  const [error, setError] = useState<string | null>(null);
  const run: Run = async (fn, done) => {
    setError(null);
    try { await fn(); if (done) toast(done); return true; } catch (e) { setError((e as Error).message); return false; }
  };
  return (
    <div className="page">
      <div className="page-head"><div><h1>{t("wh.title")}</h1><p style={{ maxWidth: "72ch" }}>{t("wh.intro")}</p></div></div>
      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === "out"} onClick={() => setTab("out")}>{t("wh.out")}</button>
        <button role="tab" aria-selected={tab === "in"} onClick={() => setTab("in")}>{t("wh.in")}</button>
      </div>
      {error && <p className="error">{error}</p>}
      {tab === "out" ? <Outgoing run={run} /> : <Incoming run={run} />}
    </div>
  );
}

function Secret({ title, text, value }: { title: string; text: string; value: string }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  return (
    <div className="callout">
      <b>{title}</b><p>{text}</p>
      <div className="sso-callback"><code>{value}</code>
        <button type="button" className="btn ghost small" onClick={async () => { try { await navigator.clipboard.writeText(value); setCopied(true); } catch { /* still selectable */ } }}>{copied ? t("sites.copied") : t("sites.copy")}</button></div>
    </div>
  );
}

function textToHeaders(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split("\n")) {
    let at = line.indexOf(":");
    if (at > 0) out[line.slice(0, at).trim()] = line.slice(at + 1).trim();
  }
  return out;
}

function Outgoing({ run }: { run: Run }) {
  const { t } = useI18n();
  const [data, setData] = useState<Awaited<ReturnType<typeof api.webhooks>> | null>(null);
  const [editing, setEditing] = useState<WebhookEndpoint | "new" | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [log, setLog] = useState<WebhookEndpoint | null>(null);
  const [networks, setNetworks] = useState("");
  const load = () => api.webhooks().then((d) => { setData(d); setNetworks(d.allowedNetworks.join("\n")); });
  useEffect(() => { void load(); }, []);
  if (!data) return <p className="muted">{t("common.loading")}</p>;

  const state = (w: WebhookEndpoint) => !w.enabled ? (w.disabledReason ? "broken" : "off") : w.consecutiveFailures ? "failing" : "on";
  return (
    <>
      {secret && <Secret title={t("wh.secretTitle")} text={t("wh.secretText")} value={secret} />}
      {editing ? (
        <EndpointForm endpoint={editing === "new" ? null : editing} events={data.events} onCancel={() => setEditing(null)}
          onSave={async (input) => {
            if (editing === "new") return run(async () => { const r = await api.createWebhook(input); setSecret(r.secret); setEditing(null); await load(); }, t("wh.saved"));
            return run(async () => { await api.updateWebhook(editing.id, input); setEditing(null); await load(); }, t("wh.saved"));
          }} />
      ) : <div className="row"><button className="btn primary" onClick={() => { setSecret(null); setEditing("new"); }}>+ {t("wh.add")}</button></div>}

      {data.endpoints.length === 0 ? <p className="note">{t("wh.none")}</p> : (
        <table className="imp-table" style={{ marginTop: 18 }}>
          <thead><tr><th>{t("wh.name")}</th><th>{t("wh.events")}</th><th>{t("wh.deliveries")}</th><th /></tr></thead>
          <tbody>
            {data.endpoints.map((w) => (
              <tr key={w.id}>
                <td><b>{w.name}</b> <Chip kind={state(w) === "on" ? "done" : state(w) === "off" ? "plain" : "bad"}>{t(`wh.state.${state(w)}`)}</Chip>
                  <div className="hint"><span className="mono">{w.url}</span> · {t(`wh.format.${w.format}`)}</div>{w.disabledReason && <div className="hint">{w.disabledReason}</div>}</td>
                <td>{w.events.length}</td>
                <td className="mono">{t("wh.counts", { ok: w.deliveries.delivered ?? 0, waiting: w.deliveries.pending ?? 0, failed: w.deliveries.failed ?? 0 })}</td>
                <td className="row-actions">
                  <button className="btn ghost small" onClick={() => setLog(log?.id === w.id ? null : w)}>{t("wh.log")}</button>
                  <button className="btn ghost small" onClick={() => run(async () => { const d = await api.testWebhook(w.id); await load(); if (d.status !== "delivered") throw new Error(`${t("wh.testFailed")}: ${d.lastError ?? d.lastStatusCode}`); }, t("wh.testOk"))}>{t("wh.test")}</button>
                  <button className="btn ghost small" onClick={() => { setSecret(null); setEditing(w); }}>{t("common.edit")}</button>
                  <button className="btn ghost small" onClick={() => { if (confirm(t("wh.rotateConfirm"))) void run(async () => setSecret((await api.rotateWebhookSecret(w.id)).secret)); }}>{t("wh.rotate")}</button>
                  <button className="btn ghost small danger-text" onClick={() => { if (confirm(t("wh.deleteConfirm", { name: w.name }))) void run(async () => { await api.deleteWebhook(w.id); await load(); }, t("wh.deleted")); }}>{t("common.delete")}</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {log && <Deliveries endpoint={log} run={run} />}

      <section className="panel" style={{ marginTop: 22 }}>
        <b>{t("wh.networks")}</b>
        <p className="hint">{t("wh.networksHint")}</p>
        <textarea className="input mono" rows={3} aria-label={t("wh.networks")} value={networks} placeholder={"n8n.internal\n10.0.4.0/24"} onChange={(e) => setNetworks(e.target.value)} />
        <div className="row"><button className="btn" onClick={() => run(async () => { await api.saveWebhookNetworks(networks.split("\n")); await load(); }, t("wh.networksSaved"))}>{t("common.save")}</button></div>
      </section>
      <p className="note">{t("wh.signature")}</p>
    </>
  );
}

function EndpointForm({ endpoint, events, onSave, onCancel }: {
  endpoint: WebhookEndpoint | null; events: { event: string; group: string }[];
  onSave: (input: Parameters<typeof api.createWebhook>[0]) => Promise<boolean>; onCancel: () => void;
}) {
  const { t } = useI18n();
  const [name, setName] = useState(endpoint?.name ?? "");
  const [url, setUrl] = useState(endpoint?.url ?? "");
  const [format, setFormat] = useState<WebhookFormat>(endpoint?.format ?? "generic");
  const [chosen, setChosen] = useState(new Set(endpoint?.events ?? []));
  const [enabled, setEnabled] = useState(endpoint?.enabled ?? true);
  const [headers, setHeaders] = useState("");
  const [clearHeaders, setClearHeaders] = useState(false);
  const groups = [...new Set(events.map((e) => e.group))];
  const toggle = (list: string[], on: boolean) => { const next = new Set(chosen); for (const e of list) { if (on) next.add(e); else next.delete(e); } setChosen(next); };

  function submit(e: FormEvent) {
    e.preventDefault();
    const typed = textToHeaders(headers);
    void onSave({ name, url, format, events: [...chosen], enabled, headers: clearHeaders ? null : Object.keys(typed).length ? typed : endpoint ? undefined : null });
  }
  return (
    <form className="panel" onSubmit={submit}>
      <div className="grid2">
        <label>{t("wh.name")}<input className="input" required maxLength={100} value={name} placeholder="n8n" onChange={(e) => setName(e.target.value)} /></label>
        <label>URL<input className="input mono" required type="url" maxLength={2000} value={url} placeholder="https://n8n.example.com/webhook/…" onChange={(e) => setUrl(e.target.value)} /></label>
      </div>
      <label>{t("wh.format")}
        <select className="input" value={format} onChange={(e) => setFormat(e.target.value as WebhookFormat)}>
          {WEBHOOK_FORMATS.map((f) => <option key={f} value={f}>{t(`wh.format.${f}`)}</option>)}
        </select>
        <span className="hint">{t(`wh.formatHint.${format}`)}</span>
      </label>
      <FormatPreview format={format} />
      <fieldset className="wh-events">
        <legend>{t("wh.events")}</legend>
        {groups.map((g) => {
          const list = events.filter((e) => e.group === g).map((e) => e.event);
          return (
            <div key={g} className="wh-group">
              <label className="wh-group-head"><input type="checkbox" checked={list.every((e) => chosen.has(e))} onChange={(e) => toggle(list, e.target.checked)} /><b>{t(`wh.group.${g}` as never)}</b></label>
              {list.map((ev) => <label key={ev} className="mono small"><input type="checkbox" checked={chosen.has(ev)} onChange={(e) => toggle([ev], e.target.checked)} />{ev}</label>)}
            </div>
          );
        })}
      </fieldset>
      <label>{t("wh.headers")}
        <textarea className="input mono" rows={2} value={headers} placeholder="Authorization: Bearer …" onChange={(e) => setHeaders(e.target.value)} />
        <span className="hint">{endpoint?.hasHeaders ? t("wh.headersKeep") : t("wh.headersHint")}</span>
      </label>
      {endpoint?.hasHeaders && <label className="small"><input type="checkbox" checked={clearHeaders} onChange={(e) => setClearHeaders(e.target.checked)} /> {t("wh.headersClear")}</label>}
      <label className="small"><input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /> {t("wh.enabled")}</label>
      <div className="row"><button className="btn primary" disabled={!chosen.size}>{t("common.save")}</button><button type="button" className="btn" onClick={onCancel}>{t("common.cancel")}</button></div>
    </form>
  );
}

function FormatPreview({ format }: { format: WebhookFormat }) {
  const { t } = useI18n();
  const [preview, setPreview] = useState<{ sentence: string; body: unknown } | null>(null);
  useEffect(() => {
    let current = true;
    void api.webhookPreview(format).then((p) => { if (current) setPreview(p); });
    return () => { current = false; };
  }, [format]);
  if (!preview) return null;
  return (
    <details className="wh-preview">
      <summary>{t("wh.preview")}{format !== "generic" && <>: <i>{preview.sentence}</i></>}</summary>
      <pre className="json-view">{JSON.stringify(preview.body, null, 2)}</pre>
      {format !== "generic" && <span className="hint">{t("wh.previewEnglish")}</span>}
    </details>
  );
}

function loadDeliveries(endpointId: string, onRows: (rows: WebhookDelivery[]) => void) {
  return api.webhookDeliveries(endpointId).then(onRows);
}

function Deliveries({ endpoint, run }: { endpoint: WebhookEndpoint; run: Run }) {
  const { t, plural, locale } = useI18n();
  const [rows, setRows] = useState<WebhookDelivery[] | null>(null);
  const load = () => loadDeliveries(endpoint.id, setRows);
  useEffect(() => { void loadDeliveries(endpoint.id, setRows); }, [endpoint.id]);
  return (
    <section className="panel" style={{ marginTop: 14 }}>
      <b>{t("wh.logOf", { name: endpoint.name })}</b>
      {!rows ? <p className="muted">{t("common.loading")}</p> : rows.length === 0 ? <p className="hint">{t("wh.logEmpty")}</p> : (
        <table className="imp-table">
          <thead><tr><th>{t("wh.when")}</th><th>{t("wh.event")}</th><th>{t("wh.outcome")}</th><th /></tr></thead>
          <tbody>
            {rows.map((d) => (
              <tr key={d.id}>
                <td>{formatDate(d.createdAt, locale)}</td>
                <td className="mono small">{d.event}</td>
                <td><Chip kind={d.status === "delivered" ? "done" : d.status === "failed" ? "bad" : "work"}>{t(`wh.status.${d.status}`)}</Chip>
                  <span className="hint"> {d.lastStatusCode ?? ""} {d.durationMs !== null ? `${d.durationMs} ms` : ""} · {plural("wh.attempts", d.attempts)}</span>
                  {d.lastError && <div className="hint">{d.lastError}</div>}</td>
                <td>{d.status !== "delivered" && <button className="btn ghost small" onClick={() => run(async () => { await api.retryWebhookDelivery(d.id); await load(); }, t("wh.retried"))}>{t("wh.retry")}</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

function Incoming({ run }: { run: Run }) {
  const { t, locale } = useI18n();
  const [data, setData] = useState<Awaited<ReturnType<typeof api.inboundWebhooks>> | null>(null);
  const [form, setForm] = useState({ name: "", action: "" });
  const [created, setCreated] = useState<string | null>(null);
  const load = () => api.inboundWebhooks().then((d) => { setData(d); setForm((f) => ({ ...f, action: f.action || d.actions[0]?.action || "" })); });
  useEffect(() => { void load(); }, []);
  if (!data) return <p className="muted">{t("common.loading")}</p>;
  const chosen = data.actions.find((a) => a.action === form.action);
  const describe = (h: InboundWebhook) => data.actions.find((a) => a.action === h.action)?.kind;

  return (
    <>
      {created && <Secret title={t("wh.inCreatedTitle")} text={t("wh.inCreatedText")} value={`${location.origin}/api/hooks/${created}`} />}
      <form className="panel" onSubmit={(e) => { e.preventDefault(); void run(async () => { const r = await api.createInboundWebhook(form); setCreated(r.token); setForm({ ...form, name: "" }); await load(); }, t("wh.saved")); }}>
        <div className="grid2">
          <label>{t("wh.name")}<input className="input" required maxLength={100} value={form.name} placeholder="n8n nightly import" onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
          <label>{t("wh.action")}
            <select className="input" value={form.action} onChange={(e) => setForm({ ...form, action: e.target.value })}>
              {(["read", "propose", "signal"] as const).map((k) => (
                <optgroup key={k} label={t(`tok.level.${k}`)}>{data.actions.filter((a) => a.kind === k).map((a) => <option key={a.action} value={a.action}>{a.action}</option>)}</optgroup>
              ))}
            </select>
            {chosen && <span className="hint">{chosen.description}</span>}
            {chosen?.action === "release.deployed" && (
              <pre className="mono small">{`curl -X POST ${location.origin}/api/hooks/arh_… \\\n  -H 'content-type: application/json' \\\n  -d '{"tag":"v24.3.0","environment":"Staging"}'`}</pre>
            )}
          </label>
        </div>
        <div className="row"><button className="btn primary">{t("wh.inCreate")}</button></div>
      </form>
      {data.hooks.length > 0 && (
        <table className="imp-table" style={{ marginTop: 18 }}>
          <thead><tr><th>{t("wh.name")}</th><th>{t("wh.action")}</th><th>{t("wh.runsAs")}</th><th>{t("tok.lastUsed")}</th><th /></tr></thead>
          <tbody>
            {data.hooks.map((h) => (
              <tr key={h.id}>
                <td><b>{h.name}</b> <Chip kind={h.enabled ? "done" : "plain"}>{t(h.enabled ? "wh.state.on" : "wh.state.off")}</Chip></td>
                <td className="mono small">{h.action} <span className="hint">{describe(h) && t(`tok.level.${describe(h)!}`)}</span></td>
                <td>{h.createdBy ?? "—"}</td>
                <td>{h.lastUsedAt ? formatDate(h.lastUsedAt, locale) : "—"}</td>
                <td className="row-actions">
                  <button className="btn ghost small" onClick={() => run(async () => { await api.setInboundWebhookEnabled(h.id, !h.enabled); await load(); })}>{t(h.enabled ? "wh.turnOff" : "wh.turnOn")}</button>
                  <button className="btn ghost small danger-text" onClick={() => { if (confirm(t("wh.deleteConfirm", { name: h.name }))) void run(async () => { await api.deleteInboundWebhook(h.id); await load(); }, t("wh.deleted")); }}>{t("common.delete")}</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="note">{t("wh.inNote")}</p>
    </>
  );
}
