import { useEffect, useState } from "react";
import { api, type Changeset, type SfccSendState } from "./api";
import { formatDate, useI18n } from "./i18n";
import type { MessageKey } from "./i18n/en";
import { Chip } from "./ui";
import { ConfirmDialog } from "./PublishActions";

type Translate = ReturnType<typeof useI18n>["t"];
type Target = SfccSendState["targets"][number];

/** SFCC's status code turned into what to check; the raw message stays next to it. */
function GroupErrorHint({ error, t }: { error: string; t: Translate }) {
  const status = error.match(/\b(401|403|404)\b/)?.[1];
  return status ? <div className="hint">{t(`send.hint${status}` as MessageKey)}</div> : null;
}

function loadSendState(changesetId: string, onState: (state: SfccSendState) => void, onError: (message: string) => void) {
  return api.sfccSends(changesetId).then(onState).catch((e) => onError((e as Error).message));
}

/** Sending a published changeset to SFCC, what each send did, and the connections a scheduled send failed on. */
export function SfccSend({ changesetId, pushErrors, mayPublish, toast }: {
  changesetId: string; pushErrors: NonNullable<Changeset["pushErrors"]>; mayPublish: boolean; toast: (m: string) => void;
}) {
  const { t, locale } = useI18n();
  const [state, setState] = useState<SfccSendState | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const load = () => loadSendState(changesetId, setState, setError);
  useEffect(() => { void loadSendState(changesetId, setState, setError); }, [changesetId]);
  if (!state) return null;

  const confirming = state.targets.find((target) => target.id === confirmingId);
  const receivesOf = (target: Target) => target.receives.map((i) => t(`inst.${i}` as MessageKey)).join(", ");

  async function send(environmentId: string) {
    setConfirmingId(null); setBusy(environmentId); setError(null);
    try { const p = await api.sendToSfcc(changesetId, environmentId); toast(p.status === "succeeded" ? t("send.done") : t("send.failedToast")); await load(); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(null); }
  }

  return (
    <section className="imp-section">
      <h2>{t("send.title")}</h2>
      <p className="hint">{t("send.intro")}</p>
      {error && <p className="error">{error}</p>}
      {pushErrors.length > 0 && (
        <p className="note bad">{t("cs.pushFailed", { list: pushErrors.map((failure) => `${failure.environment}: ${failure.error}`).join("; ") })}</p>
      )}
      {state.targets.length === 0 ? <p className="note">{t("send.noTargets")}</p> : mayPublish && (
        <div className="row" style={{ justifyContent: "flex-start", gap: 8, flexWrap: "wrap" }}>
          {state.targets.map((target) => (
            <button key={target.id} className="btn" disabled={!!busy} onClick={() => setConfirmingId(target.id)} title={t("send.receives", { list: receivesOf(target) })}>
              {busy === target.id ? <><span className="spin" aria-hidden="true" /> {t("send.sending")}</> : t("send.to", { name: target.name })}
            </button>
          ))}
        </div>
      )}
      {confirming && (
        <ConfirmDialog title={t("send.confirmTitle", { name: confirming.name })} confirmLabel={confirming.lastTestOk === false ? t("send.sendAnyway") : t("send.to", { name: confirming.name })}
          busy={!!busy} onCancel={() => setConfirmingId(null)} onConfirm={() => send(confirming.id)}>
          <p>{t("send.confirmBody", { list: receivesOf(confirming) })}</p>
          {confirming.lastTestOk === false && <p className="note bad">{t("send.lastTestFailed")}</p>}
        </ConfirmDialog>
      )}
      {state.publications.map((p) => (
        <details key={p.id} className="skips" open={p === state.publications[0]}>
          <summary>
            <Chip kind={p.status === "succeeded" ? "done" : p.status === "failed" ? "bad" : "work"}>{t(`send.status.${p.status}` as MessageKey)}</Chip>{" "}
            {state.targets.find((x) => x.id === p.environmentId)?.name ?? t("send.connection")} · {p.startedAt ? formatDate(p.startedAt, locale) : ""}
          </summary>
          <table className="imp-table" style={{ marginTop: 8 }}>
            <thead><tr><th>{t("send.colGroup")}</th><th>{t("send.colValues")}</th><th>{t("send.colResult")}</th></tr></thead>
            <tbody>
              {(p.log?.groups ?? []).map((g, i) => (
                <tr key={i}>
                  <td><b className="mono">{g.groupId}</b><div className="muted">{g.site} · {t(`inst.${g.instanceType}` as MessageKey)}</div></td>
                  <td className="mono">{g.attributes.join(", ")}</td>
                  <td>{g.error ? <><span className="bad-text">{t("send.groupError", { error: g.error })}</span><GroupErrorHint error={g.error} t={t} /></>
                    : g.verified ? <span className="ok-text">{t("send.verified")}</span>
                      : <span className="bad-text">{t("send.mismatched", { list: (g.mismatched ?? []).join(", ") })}</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!!p.log?.skippedLocalized && <p className="hint">{t("send.skippedLocalized", { n: p.log.skippedLocalized })}</p>}
        </details>
      ))}
    </section>
  );
}
