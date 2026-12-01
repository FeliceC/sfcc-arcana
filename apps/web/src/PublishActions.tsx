import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { api, can, type Changeset, type ChangesetItem, type Grant, type InstanceType, type SfccSendState, type User } from "./api";
import { formatDate, useI18n } from "./i18n";
import type { MessageKey } from "./i18n/en";

type RunAction = (fn: () => Promise<unknown>, message: string) => Promise<void>;
type PublishMode = "now" | "time" | "release";
type Targets = SfccSendState["targets"];

const INSTANCE_ORDER: InstanceType[] = ["sandbox", "development", "staging", "production"];

function nextHour() { const d = new Date(Date.now() + 60 * 60_000); d.setMinutes(0, 0, 0); return d; }
/** A Date as the value of a datetime-local input, in the browser's time zone. */
export function toLocalInput(d: Date) {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** A last look before an action that can't be taken back: what it does, then confirm or cancel. */
export function ConfirmDialog({ title, confirmLabel, busy, onCancel, onConfirm, children }: {
  title: string; confirmLabel: string; busy: boolean; onCancel: () => void; onConfirm: () => void; children: ReactNode;
}) {
  const { t } = useI18n();
  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === "Escape" && !busy) onCancel(); };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [busy, onCancel]);
  // In the body: the review bar is a containing block for fixed elements, which would trap the dialog inside it.
  return createPortal(
    <>
      <div className="scrim" onClick={() => !busy && onCancel()} />
      <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="confirm-h">
        <h2 id="confirm-h">{title}</h2>
        {children}
        <div className="row">
          <button className="btn ghost" disabled={busy} onClick={onCancel}>{t("common.cancel")}</button>
          <button className="btn primary" autoFocus disabled={busy} onClick={onConfirm}>{confirmLabel}</button>
        </div>
      </div>
    </>,
    document.body,
  );
}

function PublishConfirm({ changeset, items, busy, onCancel, onConfirm }: {
  changeset: Changeset; items: ChangesetItem[]; busy: boolean; onCancel: () => void; onConfirm: () => void;
}) {
  const { t } = useI18n();
  const counts = INSTANCE_ORDER.map((instance) => ({ instance, n: items.filter((item) => item.instanceType === instance).length })).filter((row) => row.n > 0);
  return (
    <ConfirmDialog title={t("cs.confirmPublishTitle", { title: changeset.title })} confirmLabel={t("cs.publish")} busy={busy} onCancel={onCancel} onConfirm={onConfirm}>
      <ul className="del-list">
        {counts.map(({ instance, n }) => (
          <li key={instance}>{t(n === 1 ? "cs.confirmValue1" : "cs.confirmValuesN", { n, environment: t(`inst.${instance}` as MessageKey) })}</li>
        ))}
      </ul>
      {counts.some((row) => row.instance === "production") && <p className="note">{t("cs.prodNote")}</p>}
      <p className="hint">{t("cs.confirmPublishNext")}</p>
    </ConfirmDialog>
  );
}

/** Publishing an approved changeset: now, at a time, or when a release is deployed. One way shown at a time. */
export function ApprovedActions({ changeset, items, me, grants, mayPublish, busy, act }: {
  changeset: Changeset; items: ChangesetItem[]; me: User; grants: Grant[]; mayPublish: boolean; busy: boolean; act: RunAction;
}) {
  const { t } = useI18n();
  const [targets, setTargets] = useState<Targets>([]);
  const [mode, setMode] = useState<PublishMode>("now");
  const [confirming, setConfirming] = useState(false);
  useEffect(() => { api.sfccSends(changeset.id).then((state) => setTargets(state.targets)).catch(() => undefined); }, [changeset.id]);
  const mayCancel = changeset.scheduledBy === me.id || can(grants, "admin");
  if (changeset.scheduledAt) return <ScheduledBox changeset={changeset} targets={targets} mayCancel={mayCancel} busy={busy} act={act} />;
  if (changeset.releaseTag) return <ReleaseBox changeset={changeset} targets={targets} mayCancel={mayCancel} busy={busy} act={act} />;
  if (!mayPublish) return <span className="muted">{t("cs.waitingPublisher")}</span>;
  const modes: PublishMode[] = targets.length ? ["now", "time", "release"] : ["now", "time"];
  return (
    <>
      <div className="seg" role="group" aria-label={t("cs.publishHow")}>
        {modes.map((option) => (
          <button key={option} type="button" aria-pressed={mode === option} onClick={() => setMode(option)}>{t(`cs.mode.${option}` as MessageKey)}</button>
        ))}
      </div>
      {mode === "now" && <button className="btn primary" disabled={busy} onClick={() => setConfirming(true)}>{t("cs.publish")}</button>}
      {mode === "time" && <ScheduleForm changeset={changeset} targets={targets} busy={busy} act={act} />}
      {mode === "release" && <ReleaseForm changeset={changeset} targets={targets} busy={busy} act={act} />}
      {confirming && (
        <PublishConfirm changeset={changeset} items={items} busy={busy} onCancel={() => setConfirming(false)}
          onConfirm={() => act(() => api.publish(changeset.id), t("cs.publishedToast")).finally(() => setConfirming(false))} />
      )}
    </>
  );
}

function ScheduleForm({ changeset, targets, busy, act }: { changeset: Changeset; targets: Targets; busy: boolean; act: RunAction }) {
  const { t } = useI18n();
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const [when, setWhen] = useState(() => toLocalInput(nextHour()));
  const [earliestSchedule] = useState(() => toLocalInput(new Date(Date.now() + 2 * 60_000)));
  const [chosenTargets, setChosenTargets] = useState<string[]>([]);
  const toggleTarget = (id: string) => setChosenTargets((chosen) => chosen.includes(id) ? chosen.filter((other) => other !== id) : [...chosen, id]);
  return (
    <>
      <label className="sched">
        <span>{t("cs.schedLabel")}</span>
        <input className="input" type="datetime-local" value={when} min={earliestSchedule} onChange={(e) => setWhen(e.target.value)} />
      </label>
      {targets.length > 0 && (
        <span className="checks" title={t("cs.schedTargetsHint")}>
          <span className="muted">{t("cs.schedTargets")}</span>
          {targets.map((target) => (
            <label key={target.id} className="check">
              <input type="checkbox" checked={chosenTargets.includes(target.id)} onChange={() => toggleTarget(target.id)} />{target.name}
            </label>
          ))}
        </span>
      )}
      <button className="btn primary" disabled={busy || !when} onClick={() => act(() => api.schedule(changeset.id, new Date(when).toISOString(), chosenTargets), t("cs.schedToast"))}>{t("cs.schedule")}</button>
      <span className="hint">{t("cs.schedTz", { tz: timeZone })}</span>
    </>
  );
}

function ReleaseForm({ changeset, targets, busy, act }: { changeset: Changeset; targets: Targets; busy: boolean; act: RunAction }) {
  const { t } = useI18n();
  const [tag, setTag] = useState("");
  const [environmentId, setEnvironmentId] = useState("");
  const chosenConnection = environmentId || targets[0]!.id;
  return (
    <>
      <label className="sched">
        <span>{t("cs.releaseLabel")}</span>
        <input className="input" value={tag} placeholder="v24.3.0" maxLength={100} onChange={(e) => setTag(e.target.value.trim())} />
      </label>
      <select className="input" style={{ width: "auto" }} aria-label={t("cs.releaseConnection")} value={chosenConnection} onChange={(e) => setEnvironmentId(e.target.value)}>
        {targets.map((target) => <option key={target.id} value={target.id}>{target.name}</option>)}
      </select>
      <button className="btn primary" disabled={busy || !tag} onClick={() => act(() => api.waitForRelease(changeset.id, tag, chosenConnection), t("cs.releaseToast"))}>{t("cs.releaseWait")}</button>
    </>
  );
}

function ScheduledBox({ changeset, targets, mayCancel, busy, act }: { changeset: Changeset; targets: Targets; mayCancel: boolean; busy: boolean; act: RunAction }) {
  const { t, locale } = useI18n();
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const scheduledTargets = targets.filter((target) => changeset.pushEnvironmentIds?.includes(target.id)).map((target) => target.name);
  return (
    <div className="sched-box">
      <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="5.5" /><path d="M8 5v3l2 1.5" /></svg>
      <div>
        <strong>{t("cs.schedFor", { at: formatDate(changeset.scheduledAt!, locale) })}</strong>
        {scheduledTargets.length > 0 && <div>{t("cs.schedSendsTo", { list: scheduledTargets.join(", ") })}</div>}
        <div className="hint">{t("cs.schedHow", { tz: timeZone })}</div>
      </div>
      {mayCancel && <button className="btn" disabled={busy} onClick={() => act(() => api.unschedule(changeset.id), t("cs.unschedToast"))}>{t("cs.unschedule")}</button>}
    </div>
  );
}

function ReleaseBox({ changeset, targets, mayCancel, busy, act }: { changeset: Changeset; targets: Targets; mayCancel: boolean; busy: boolean; act: RunAction }) {
  const { t } = useI18n();
  const connection = targets.find((target) => changeset.pushEnvironmentIds?.includes(target.id))?.name ?? "";
  return (
    <div className="sched-box">
      <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 13V3l10 5z" /></svg>
      <div>
        <strong>{t("cs.releaseWaits", { tag: changeset.releaseTag!, connection })}</strong>
        <div className="hint">{t("cs.releaseHow")}</div>
      </div>
      {mayCancel && <button className="btn" disabled={busy} onClick={() => act(() => api.unschedule(changeset.id), t("cs.unschedToast"))}>{t("cs.unschedule")}</button>}
    </div>
  );
}
