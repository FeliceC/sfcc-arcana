import { useEffect, useMemo, useState } from "react";
import { api, INSTANCES, type Definition, type InstanceType, type Policy, type Site } from "./api";
import { useI18n } from "./i18n";
import type { MessageKey } from "./i18n/en";
import { Chip } from "./ui";

type T = (k: MessageKey, v?: Record<string, string | number>) => string;
const DEFAULT: Policy = { siteId: null, groupId: null, instanceType: null, requiredApprovals: 1, allowSelfApproval: false };

/** Same resolution as the server: every matching rule counts, the strictest wins; none matching = 1, not the author. */
export function effective(rules: Policy[], scope: { siteId: string; groupId: string | null; instanceType: InstanceType }) {
  const matching = rules.map((r, i) => ({ r, i })).filter(({ r }) =>
    (!r.siteId || r.siteId === scope.siteId) && (!r.groupId || r.groupId === scope.groupId) && (!r.instanceType || r.instanceType === scope.instanceType));
  if (!matching.length) return { required: 1, allowSelf: false, matching: [] as number[], fallback: true };
  return {
    required: Math.max(...matching.map(({ r }) => r.requiredApprovals)),
    allowSelf: matching.every(({ r }) => r.allowSelfApproval),
    matching: matching.map(({ i }) => i), fallback: false,
  };
}

function ruleWhere(r: Policy, sites: Site[], t: T) {
  const parts = [
    r.instanceType ? t(`inst.${r.instanceType}` as MessageKey) : t("rules.allEnvs"),
    r.siteId ? sites.find((s) => s.id === r.siteId)?.name ?? "?" : t("rules.allSites"),
  ];
  if (r.groupId) parts.push(r.groupId);
  return parts.join(" · ");
}
function ruleWhat(r: Policy, t: T) {
  const n = r.requiredApprovals === 0 ? t("rules.noApproval") : r.requiredApprovals === 1 ? t("rules.oneApproval") : t("rules.nApprovals", { n: r.requiredApprovals });
  return r.requiredApprovals === 0 ? n : `${n} · ${r.allowSelfApproval ? t("rules.selfOk") : t("rules.selfNo")}`;
}

export function Rules({ sites, defs, toast }: { sites: Site[]; defs: Definition[]; toast: (m: string) => void }) {
  const { t } = useI18n();
  const [saved, setSaved] = useState<Policy[] | null>(null);
  const [rules, setRules] = useState<Policy[]>([]);
  const [sel, setSel] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const groups = useMemo(() => [...new Set(defs.map((d) => d.groupId))].sort(), [defs]);
  const strip = (ps: Policy[]) => ps.map(({ siteId, groupId, instanceType, requiredApprovals, allowSelfApproval }) => ({ siteId, groupId, instanceType, requiredApprovals, allowSelfApproval }));
  useEffect(() => { api.policies().then((p) => { setSaved(strip(p)); setRules(strip(p)); }).catch((e) => setError(e.message)); }, []);

  const dirty = saved !== null && JSON.stringify(saved) !== JSON.stringify(rules);
  const rule = rules[sel];
  const set = (patch: Partial<Policy>) => setRules(rules.map((r, i) => (i === sel ? { ...r, ...patch } : r)));

  async function save() {
    setError(null);
    try { await api.savePolicies(rules); setSaved(rules); toast(t("rules.saved")); }
    catch (e) { setError((e as Error).message); }
  }

  if (saved === null) return <div className="page">{error ? <p className="error">{error}</p> : <p className="muted">{t("common.loading")}</p>}</div>;

  return (
    <div className="page">
      <div className="page-head"><div><h1>{t("rules.title")}</h1><p style={{ maxWidth: "72ch" }}>{t("rules.intro")}</p></div></div>
      {error && <p className="note bad">{error}</p>}
      <div className="perm">
        <nav className="perm-roles" aria-label={t("rules.title")}>
          <div className="perm-label">{t("rules.list")}</div>
          {rules.map((r, i) => (
            <button key={i} type="button" className={`perm-role${i === sel ? " is-on" : ""}`} onClick={() => setSel(i)}>
              <span><b>{ruleWhere(r, sites, t)}</b><small>{ruleWhat(r, t)}</small></span>
            </button>
          ))}
          {rules.length === 0 && <p className="hint" style={{ padding: "0 8px" }}>{t("rules.none")}</p>}
          <button type="button" className="btn perm-new" onClick={() => { setRules([...rules, { ...DEFAULT }]); setSel(rules.length); }}>+ {t("rules.add")}</button>
        </nav>

        <div className="perm-main">
          {!rule ? <p className="win-empty">{t("rules.pick")}</p> : (
            <>
              <div className="win-bar">
                <b style={{ fontWeight: 600, fontSize: 14 }}>{t("rules.ruleN", { n: sel + 1 })}</b>
                <span className="muted">{ruleWhere(rule, sites, t)}</span>
                <span className="spacer" />
                <Chip kind="work">{ruleWhat(rule, t)}</Chip>
              </div>
              <div className="tree">
                <div className="tree-root">
                  <div className="tree-seal" aria-hidden="true">
                    <svg viewBox="0 0 16 16" style={{ width: 24, height: 24 }} fill="none" stroke="currentColor" strokeWidth="1.4"><path d="M4 2.5h5l3 3v8H4z" /><path d="M9 2.5v3h3" /></svg>
                  </div>
                  <b>{t("rules.aChangeset")}</b>
                  <div className="scope-pickers">
                    <select className="input" value={rule.siteId ?? ""} onChange={(e) => set({ siteId: e.target.value || null })} aria-label={t("rules.site")}>
                      <option value="">{t("rules.allSites")}</option>
                      {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                    </select>
                    <select className="input" value={rule.groupId ?? ""} onChange={(e) => set({ groupId: e.target.value || null })} aria-label={t("rules.group")}>
                      <option value="">{t("rules.allGroups")}</option>
                      {groups.map((g) => <option key={g} value={g}>{g}</option>)}
                    </select>
                  </div>
                </div>
                <div className="tree-stub on" />
                <div className="tree-spine">
                  {INSTANCES.map((e) => {
                    const on = !rule.instanceType || rule.instanceType === e;
                    return (
                      <div key={e} className="tree-mod">
                        <div className={`tree-stub${on ? " on" : ""}`} />
                        <button type="button" className={`tree-node env${on ? " on" : ""}`} aria-pressed={on}
                          onClick={() => set({ instanceType: rule.instanceType === e ? null : e })}>
                          <span className="dot" />
                          <span><b>{t(`inst.${e}` as MessageKey)}</b><small>{on ? t("rules.applies") : t("rules.notHere")}</small></span>
                        </button>
                        <div className={`tree-stub short${on ? " on" : ""}`} />
                        {on ? (
                          <div className="gate">
                            <div className="gate-people" aria-hidden="true">
                              {rule.requiredApprovals === 0 ? <span className="gate-free">{t("rules.free")}</span>
                                : Array.from({ length: Math.min(rule.requiredApprovals, 6) }, (_, k) => <span key={k} className="gate-person" />)}
                            </div>
                            <span className="gate-text">{rule.requiredApprovals === 0 ? t("rules.noApproval") : rule.allowSelfApproval ? t("rules.gateSelf") : t("rules.gateOthers")}</span>
                          </div>
                        ) : <span className="gate off" title={t("rules.otherRulesLong")}>{t("rules.otherRules")}</span>}
                      </div>
                    );
                  })}
                </div>
              </div>
              <div className="gate-controls">
                <div className="stepper" role="group" aria-label={t("rules.colApprovals")}>
                  <button type="button" className="btn" disabled={rule.requiredApprovals <= 0} onClick={() => set({ requiredApprovals: rule.requiredApprovals - 1 })} aria-label="−">−</button>
                  <span><b>{rule.requiredApprovals}</b> {rule.requiredApprovals === 1 ? t("rules.approvalWord") : t("rules.approvalsWord")}</span>
                  <button type="button" className="btn" disabled={rule.requiredApprovals >= 10} onClick={() => set({ requiredApprovals: rule.requiredApprovals + 1 })} aria-label="+">+</button>
                </div>
                <button type="button" className={`leaf${rule.allowSelfApproval ? " on" : ""}`} aria-pressed={rule.allowSelfApproval}
                  disabled={rule.requiredApprovals === 0} onClick={() => set({ allowSelfApproval: !rule.allowSelfApproval })}>
                  <span className="sw"><i /></span>{t("rules.colSelf")}
                </button>
                <span className="hint">{t("rules.envHint")}</span>
              </div>
            </>
          )}
          <div className="perm-foot">
            {rule && <button className="btn ghost danger-text" onClick={() => { setRules(rules.filter((_, i) => i !== sel)); setSel(Math.max(0, sel - 1)); }}>{t("rules.delete")}</button>}
            <span className="spacer" />
            {dirty && <span className="hint">{t("roles.unsavedHint")}</span>}
            <button className="btn" disabled={!dirty} onClick={() => { setRules(saved); setSel(0); }}>{t("roles.discard")}</button>
            <button className="btn primary" disabled={!dirty} onClick={save}>{t("common.save")}</button>
          </div>
        </div>

        <aside className="perm-side">
          <Summary rules={rules} sites={sites} />
          <EffectiveGrid rules={rules} sites={sites} groups={groups} sel={sel} />
          <TryRule rules={rules} sites={sites} groups={groups} />
        </aside>
      </div>
    </div>
  );
}

const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

function Summary({ rules, sites }: { rules: Policy[]; sites: Site[] }) {
  const { t } = useI18n();
  return (
    <section className="perm-box">
      <div className="perm-label">{t("roles.plain")}</div>
      {rules.length === 0 ? <p>{t("rules.none")}</p> : (
        <ul>{rules.map((r, i) => <li key={i}>{t("rules.sentence", { where: ruleWhere(r, sites, t), what: lower(ruleWhat(r, t)) })}</li>)}</ul>
      )}
      <p className="muted small">{t("rules.strictest")}</p>
    </section>
  );
}

function EffectiveGrid({ rules, sites, groups, sel }: { rules: Policy[]; sites: Site[]; groups: string[]; sel: number }) {
  const { t } = useI18n();
  const [group, setGroup] = useState<string>("");
  return (
    <section className="perm-box">
      <div className="perm-label">{t("rules.effective")}</div>
      <select className="input" value={group} onChange={(e) => setGroup(e.target.value)} aria-label={t("rules.group")}>
        <option value="">{t("rules.anyOtherGroup")}</option>
        {groups.map((g) => <option key={g} value={g}>{g}</option>)}
      </select>
      <div className="scope-grid" style={{ gridTemplateColumns: `minmax(0, 1.3fr) repeat(${INSTANCES.length}, minmax(0, 1fr))` }}>
        <span />
        {INSTANCES.map((e) => <span key={e} className="h">{t(`inst.${e}` as MessageKey)}</span>)}
        {sites.map((s) => [
          <span key={s.id} className="site">{s.name}</span>,
          ...INSTANCES.map((e) => {
            const r = effective(rules, { siteId: s.id, groupId: group || null, instanceType: e });
            const mine = r.matching.includes(sel);
            return (
              <span key={s.id + e} className={`eff${mine ? " mine" : ""}${r.required === 0 ? " free" : ""}`}
                title={r.fallback ? t("rules.fallback") : t("rules.fromRules", { list: r.matching.map((i) => `#${i + 1}`).join(", ") })}>
                <b>{r.required}</b>{r.required > 0 && <small>{r.allowSelf ? t("rules.selfShort") : t("rules.othersShort")}</small>}
              </span>
            );
          }),
        ])}
      </div>
      <p className="muted small">{t("rules.effHint")}</p>
    </section>
  );
}

function TryRule({ rules, sites, groups }: { rules: Policy[]; sites: Site[]; groups: string[] }) {
  const { t } = useI18n();
  const [siteId, setSiteId] = useState(sites[0]?.id ?? "");
  const [group, setGroup] = useState(groups[0] ?? "");
  const [env, setEnv] = useState<InstanceType>("production");
  const r = effective(rules, { siteId, groupId: group || null, instanceType: env });
  const site = sites.find((s) => s.id === siteId)?.name ?? "";
  const where = `${site} · ${group} · ${t(`inst.${env}` as MessageKey)}`;
  return (
    <section className="perm-box try">
      <div className="perm-label">{t("rules.try")}</div>
      <div className="try-grid">
        <select className="input" value={siteId} onChange={(e) => setSiteId(e.target.value)} aria-label={t("rules.site")}>
          {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
        <select className="input" value={group} onChange={(e) => setGroup(e.target.value)} aria-label={t("rules.group")}>
          {groups.map((g) => <option key={g} value={g}>{g}</option>)}
        </select>
        <select className="input" value={env} onChange={(e) => setEnv(e.target.value as InstanceType)} aria-label={t("access.colEnv")}>
          {INSTANCES.map((e) => <option key={e} value={e}>{t(`inst.${e}` as MessageKey)}</option>)}
        </select>
      </div>
      <p className="try-answer neutral">
        {r.required === 0 ? t("rules.tryFree", { where })
          : t(r.required === 1 ? "rules.tryNeedsOne" : "rules.tryNeeds", { where, n: r.required, who: r.allowSelf ? t("rules.whoAny") : t("rules.whoOthers") })}
        {" "}{r.fallback ? t("rules.tryFallback") : t("rules.tryFrom", { list: r.matching.map((i) => `#${i + 1}`).join(", ") })}
      </p>
    </section>
  );
}
