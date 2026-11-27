import { useEffect, useMemo, useState } from "react";
import { api, type Definition, type Policy, type Site } from "./api";
import { useI18n } from "./i18n";
import { ScopeSelects } from "./Access";

export function Rules({ sites, defs, toast }: { sites: Site[]; defs: Definition[]; toast: (m: string) => void }) {
  const { t } = useI18n();
  const [rules, setRules] = useState<Policy[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const groups = useMemo(() => [...new Set(defs.map((d) => d.groupId))].sort(), [defs]);
  useEffect(() => { api.policies().then(setRules).catch((e) => setError(e.message)); }, []);

  const update = (next: Policy[]) => { setRules(next); setDirty(true); };
  const save = async () => {
    setError(null);
    try {
      await api.savePolicies(rules!.map(({ siteId, groupId, instanceType, requiredApprovals, allowSelfApproval }) =>
        ({ siteId, groupId, instanceType, requiredApprovals, allowSelfApproval })));
      setDirty(false); toast(t("rules.saved"));
    } catch (e) { setError((e as Error).message); }
  };

  return (
    <div className="page">
      <div className="page-head">
        <div><h1>{t("rules.title")}</h1><p style={{ maxWidth: "70ch" }}>{t("rules.intro")}</p></div>
        <button className="btn primary" disabled={!dirty} onClick={save}>{t("common.save")}</button>
      </div>
      {error && <p className="error">{error}</p>}
      {rules === null ? <p className="muted">{t("common.loading")}</p> : (
        <div className="panel">
          {rules.length === 0 && <p className="muted" style={{ margin: 0 }}>{t("rules.none")}</p>}
          {rules.length > 0 && (
            <div className="rule-grid">
              <span className="h">{t("access.colSite")}</span><span className="h">{t("access.colGroup")}</span><span className="h">{t("access.colEnv")}</span>
              <span className="h">{t("rules.colApprovals")}</span><span className="h">{t("rules.colSelf")}</span><span />
              {rules.map((r, i) => (
                <div className="rule-row" key={i}>
                  <ScopeSelects value={r} sites={sites} groups={groups} onChange={(v) => update(rules.map((x, j) => (j === i ? { ...x, ...v } : x)))} />
                  <input className="input mono" type="number" min={0} max={10} value={r.requiredApprovals}
                    aria-label={t("rules.colApprovals")}
                    onChange={(e) => update(rules.map((x, j) => (j === i ? { ...x, requiredApprovals: Math.max(0, Math.min(10, Number(e.target.value) || 0)) } : x)))} />
                  <div className="switch" role="group" aria-label={t("rules.colSelf")}>
                    <button type="button" aria-pressed={r.allowSelfApproval} onClick={() => update(rules.map((x, j) => (j === i ? { ...x, allowSelfApproval: true } : x)))}>✓</button>
                    <button type="button" aria-pressed={!r.allowSelfApproval} onClick={() => update(rules.map((x, j) => (j === i ? { ...x, allowSelfApproval: false } : x)))}>✗</button>
                  </div>
                  <button type="button" className="btn ghost" aria-label={t("common.delete")} onClick={() => update(rules.filter((_, j) => j !== i))}>×</button>
                </div>
              ))}
            </div>
          )}
          <div className="row" style={{ justifyContent: "flex-start" }}>
            <button className="btn" onClick={() => update([...rules, { siteId: null, groupId: null, instanceType: null, requiredApprovals: 1, allowSelfApproval: false }])}>{t("rules.add")}</button>
          </div>
        </div>
      )}
    </div>
  );
}
