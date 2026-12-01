import { useEffect, useState } from "react";
import { api, can, INSTANCES, type CopyInstancePlan, type Definition, type Grant, type InstanceType, type Site } from "./api";
import { useI18n } from "./i18n";

/** Every chosen site and group must be readable on the source and editable on the target, as the server checks. */
export function mayCopy(grants: Grant[], request: { siteIds: string[]; groupIds: string[]; from: InstanceType; to: InstanceType }) {
  return request.from !== request.to && request.siteIds.length > 0 && request.siteIds.every((siteId) => request.groupIds.every((groupId) =>
    can(grants, "read", { siteId, groupId, instanceType: request.from }) && can(grants, "edit", { siteId, groupId, instanceType: request.to })));
}

function Checks({ options, value, onChange }: { options: { id: string; label: string }[]; value: string[]; onChange: (next: string[]) => void }) {
  return (
    <div className="checks">
      {options.map((option) => (
        <label key={option.id} className="check">
          <input type="checkbox" checked={value.includes(option.id)}
            onChange={(event) => onChange(event.target.checked ? [...value, option.id] : value.filter((id) => id !== option.id))} />
          <span>{option.label}</span>
        </label>
      ))}
    </div>
  );
}

/** Source and target instance type, sites and groups, a dry run with counts, then a draft changeset to review. */
export function CopyInstances({ site, sites, defs, grants, navigate, onCreated, onClose }: {
  site: Site; sites: Site[]; defs: Definition[]; grants: Grant[]; navigate: (hash: string) => void; onCreated: () => Promise<void>; onClose: () => void;
}) {
  const { t } = useI18n();
  const [form, setForm] = useState({ from: "staging" as InstanceType, to: "production" as InstanceType, siteIds: [site.id], groupIds: [] as string[], clearMissing: false });
  const [plan, setPlan] = useState<CopyInstancePlan | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const allGroups = [...new Set(defs.map((definition) => definition.groupId))].sort();
  const allowed = mayCopy(grants, { ...form, groupIds: form.groupIds.length ? form.groupIds : allGroups });
  const update = (change: Partial<typeof form>) => { setForm({ ...form, ...change }); setPlan(null); setError(null); };
  const siteName = (id: string) => sites.find((candidate) => candidate.id === id)?.name ?? id;

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [onClose]);

  async function run(dryRun: boolean) {
    setBusy(true); setError(null);
    try {
      const title = t("copy.csTitle", { from: t(`inst.${form.from}`), to: t(`inst.${form.to}`) });
      const result = await api.copyInstance({ ...form, groupIds: form.groupIds.length ? form.groupIds : undefined, dryRun, title });
      if (dryRun || !result.changesetId) { setPlan(result); return; }
      await onCreated();
      navigate(`#/changesets/${result.changesetId}`);
    } catch (caught) { setError((caught as Error).message); }
    finally { setBusy(false); }
  }

  const instanceSelect = (field: "from" | "to") => (
    <label>{t(`copy.${field}`)}
      <select className="input" value={form[field]} onChange={(event) => update({ [field]: event.target.value as InstanceType })}>
        {INSTANCES.map((instance) => <option key={instance} value={instance}>{t(`inst.${instance}`)}</option>)}
      </select>
    </label>
  );

  return (
    <>
      <div className="scrim" onClick={onClose} />
      <aside className="drawer" role="dialog" aria-label={t("copy.title")}>
        <div className="panel flush">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "start" }}>
            <h2>{t("copy.title")}</h2>
            <button className="btn ghost" onClick={onClose}>{t("common.close")}</button>
          </div>
          <p className="muted small">{t("copy.intro")}</p>
          {instanceSelect("from")}
          {instanceSelect("to")}
          <span className="label">{t("copy.sites")}</span>
          <Checks options={sites.map((candidate) => ({ id: candidate.id, label: candidate.name }))} value={form.siteIds} onChange={(siteIds) => update({ siteIds })} />
          <span className="label">{t("copy.groups")}</span>
          <Checks options={allGroups.map((groupId) => ({ id: groupId, label: groupId }))} value={form.groupIds} onChange={(groupIds) => update({ groupIds })} />
          <label className="check">
            <input type="checkbox" checked={form.clearMissing} onChange={(event) => update({ clearMissing: event.target.checked })} />
            <span>{t("copy.clearMissing")}</span>
          </label>
          {form.from === form.to && <p className="note bad">{t("copy.sameInstance")}</p>}
          {form.from !== form.to && !allowed && <p className="note bad">{t("copy.notAllowed", { to: t(`inst.${form.to}`) })}</p>}
          {error && <p className="note bad">{error}</p>}
          <div className="row"><button className="btn" disabled={busy || !allowed} onClick={() => run(true)}>{t("copy.preview")}</button></div>
          {plan && <PlanSummary plan={plan} siteName={siteName} busy={busy} onCreate={() => run(false)} />}
        </div>
      </aside>
    </>
  );
}

function PlanSummary({ plan, siteName, busy, onCreate }: { plan: CopyInstancePlan; siteName: (id: string) => string; busy: boolean; onCreate: () => void }) {
  const { t, plural } = useI18n();
  return (
    <div className="rs-plan">
      <p><b>{plan.values === 0 ? t("copy.nothing") : plural("copy.values", plan.values)}</b>{plan.cleared > 0 && <> · {plural("copy.cleared", plan.cleared)}</>}</p>
      {plan.bySite.length > 0 && <p className="muted small">{plan.bySite.map((entry) => `${siteName(entry.siteId)} ${entry.values}`).join(" · ")}</p>}
      {plan.byGroup.length > 0 && <p className="muted small">{plan.byGroup.map((entry) => `${entry.groupId} ${entry.values}`).join(" · ")}</p>}
      {plan.skippedSecrets.count > 0 && (
        <p className="muted small">{plural("copy.secrets", plan.skippedSecrets.count)} {plan.skippedSecrets.items.map((secret) => secret.attributeId).join(", ")}</p>
      )}
      {plan.values > 0 && (
        <>
          <p className="muted small">{t("rs.approval")}</p>
          <div className="row"><button className="btn primary" disabled={busy} onClick={onCreate}>{t("rs.create")}</button></div>
        </>
      )}
    </div>
  );
}
