import type { InstanceType, Policy, Site } from "./api";
import type { MessageKey } from "./i18n/en";

type T = (k: MessageKey, v?: Record<string, string | number>) => string;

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

export function ruleWhere(r: Policy, sites: Site[], t: T) {
  const parts = [
    r.instanceType ? t(`inst.${r.instanceType}` as MessageKey) : t("rules.allEnvs"),
    r.siteId ? sites.find((s) => s.id === r.siteId)?.name ?? "?" : t("rules.allSites"),
  ];
  if (r.groupId) parts.push(r.groupId);
  return parts.join(" · ");
}
export function ruleWhat(r: Policy, t: T) {
  const n = r.requiredApprovals === 0 ? t("rules.noApproval") : r.requiredApprovals === 1 ? t("rules.oneApproval") : t("rules.nApprovals", { n: r.requiredApprovals });
  return r.requiredApprovals === 0 ? n : `${n} · ${r.allowSelfApproval ? t("rules.selfOk") : t("rules.selfNo")}`;
}
