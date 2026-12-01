import { createHash } from "node:crypto";
import type { approvalPolicies, changesetItems } from "../db/schema";
import type { Scope } from "../permissions/permissions.service";

type Item = typeof changesetItems.$inferSelect;
type Policy = typeof approvalPolicies.$inferSelect;

const DEFAULT_REQUIRED = Number(process.env.ARCANA_DEFAULT_REQUIRED_APPROVALS ?? "1");

export function policyMatches(p: Policy, s: Required<Pick<Scope, "siteId" | "groupId" | "instanceType">>): boolean {
  return (!p.siteId || p.siteId === s.siteId)
    && (!p.groupId || p.groupId === s.groupId)
    && (!p.instanceType || p.instanceType === s.instanceType);
}

/** Most restrictive rule wins: highest approval count, self-approval only if every matching policy allows it. */
export function effectivePolicy(policies: Policy[], scopes: Required<Pick<Scope, "siteId" | "groupId" | "instanceType">>[]) {
  const matching = policies.filter((p) => scopes.some((s) => policyMatches(p, s)));
  if (matching.length === 0) return { required: DEFAULT_REQUIRED, allowSelf: false };
  return {
    required: Math.max(...matching.map((p) => p.requiredApprovals)),
    allowSelf: matching.every((p) => p.allowSelfApproval),
  };
}

/** The expiry is approved with the values; without one the hash stays what it was before expiry existed. */
export function hashItems(items: Item[], expiresAt: Date | null = null): string {
  const norm = items
    .map((i) => [i.siteId, i.definitionId, i.instanceType, i.locale, i.valueSecretId ?? null, i.valuePlain ?? null])
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  const content = expiresAt ? { items: norm, expiresAt: expiresAt.toISOString() } : norm;
  return createHash("sha256").update(JSON.stringify(content)).digest("hex");
}
