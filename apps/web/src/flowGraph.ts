import { INSTANCES, type InstanceType, type Policy } from "./api";
import { effective } from "./policy";

export interface FlowNode { id: string; column: number; row: number; kind: "step" | "env" | "rule" | "target"; label: string; detail?: string; ruleIndex?: number }
export interface FlowEdge { id: string; source: string; target: string }
export interface FlowTarget { id: string; name: string; receives: InstanceType[] }

/**
 * The path of a changeset: draft → review → the rules of each environment → approved → published → the SFCC
 * connections that receive it. `text` turns the parts into words; the strictest matching rule wins, as on the server.
 */
export function buildApprovalFlow(rules: Policy[], targets: FlowTarget[], text: {
  step: (s: "draft" | "review" | "approved" | "published") => string;
  instance: (e: InstanceType) => string;
  baseline: (required: number, allowSelf: boolean) => string;
  ruleWhere: (r: Policy) => string;
  ruleWhat: (r: Policy) => string;
  receives: (list: InstanceType[]) => string;
}): { nodes: FlowNode[]; edges: FlowEdge[] } {
  const nodes: FlowNode[] = [];
  const edges: FlowEdge[] = [];
  const edge = (source: string, target: string) => edges.push({ id: `${source}->${target}`, source, target });
  const middle = (INSTANCES.length - 1) / 2;

  nodes.push({ id: "draft", column: 0, row: middle, kind: "step", label: text.step("draft") });
  nodes.push({ id: "review", column: 1, row: middle, kind: "step", label: text.step("review") });
  edge("draft", "review");

  let ruleRow = 0;
  INSTANCES.forEach((e, row) => {
    // Rules limited to a site or group are drawn on their own; the environment shows what applies everywhere else.
    const base = effective(rules, { siteId: "", groupId: null, instanceType: e });
    nodes.push({ id: `env:${e}`, column: 2, row, kind: "env", label: text.instance(e), detail: text.baseline(base.required, base.allowSelf) });
    edge("review", `env:${e}`);
    if (!rules.some((r) => !r.instanceType || r.instanceType === e)) edge(`env:${e}`, "approved");
  });
  rules.forEach((r, i) => {
    nodes.push({ id: `rule:${i}`, column: 3, row: ruleRow++, kind: "rule", label: text.ruleWhere(r), detail: text.ruleWhat(r), ruleIndex: i });
    for (const e of INSTANCES) if (!r.instanceType || r.instanceType === e) edge(`env:${e}`, `rule:${i}`);
    edge(`rule:${i}`, "approved");
  });

  nodes.push({ id: "approved", column: 4, row: middle, kind: "step", label: text.step("approved") });
  nodes.push({ id: "published", column: 5, row: middle, kind: "step", label: text.step("published") });
  edge("approved", "published");
  targets.forEach((t, row) => {
    nodes.push({ id: `target:${t.id}`, column: 6, row, kind: "target", label: t.name, detail: text.receives(t.receives) });
    edge("published", `target:${t.id}`);
  });
  return { nodes, edges };
}
