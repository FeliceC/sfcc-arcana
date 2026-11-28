import { describe, expect, it } from "vitest";
import { buildApprovalFlow } from "./flowGraph";
import type { Policy } from "./api";

const text = {
  step: (s: string) => s, instance: (e: string) => e,
  baseline: (n: number, self: boolean) => `${n}${self ? "+self" : ""}`,
  ruleWhere: (r: Policy) => r.instanceType ?? "all", ruleWhat: (r: Policy) => String(r.requiredApprovals),
  receives: (l: string[]) => l.join(","),
};

describe("approval flow", () => {
  const rules: Policy[] = [
    { siteId: null, groupId: null, instanceType: "production", requiredApprovals: 2, allowSelfApproval: false },
    { siteId: "s1", groupId: null, instanceType: null, requiredApprovals: 1, allowSelfApproval: true },
  ];
  const g = buildApprovalFlow(rules, [{ id: "e1", name: "Staging", receives: ["development", "staging", "production"] }], text);

  it("goes from draft through each environment's rules to the connections", () => {
    const ids = g.edges.map((e) => e.id);
    expect(ids).toEqual(expect.arrayContaining(["draft->review", "review->env:production", "env:production->rule:0", "rule:0->approved", "approved->published", "published->target:e1"]));
    // A rule for every environment hangs off all three; one for production only off production.
    expect(ids.filter((i) => i.endsWith("->rule:1"))).toHaveLength(3);
    expect(ids.filter((i) => i.endsWith("->rule:0"))).toEqual(["env:production->rule:0"]);
  });

  it("shows what applies everywhere on each environment: the strictest rule without a site", () => {
    const byId = Object.fromEntries(g.nodes.map((n) => [n.id, n]));
    expect(byId["env:production"]!.detail).toBe("2");
    expect(byId["env:staging"]!.detail).toBe("1");
    expect(byId["target:e1"]!.detail).toBe("development,staging,production");
    expect(byId["rule:1"]!.ruleIndex).toBe(1);
  });
});
