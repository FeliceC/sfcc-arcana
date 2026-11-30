import { useEffect, useMemo, useState } from "react";
import { Background, Controls, ReactFlow, type Edge, type Node } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { api, type InstanceType, type Policy, type Site } from "./api";
import { useI18n } from "./i18n";
import type { MessageKey } from "./i18n/en";
import { buildApprovalFlow, type FlowTarget } from "./flowGraph";
import { ruleWhat, ruleWhere } from "./policy";

const COLUMN_X = 230;
const ROW_Y = 84;
const WRITTEN_ON: Record<InstanceType, InstanceType[]> = {
  development: ["development"], sandbox: ["development"], staging: ["development", "staging", "production"], production: [],
};

/** The path of a changeset as a diagram. Clicking a rule opens it in the editor. */
export function ApprovalFlow({ rules, sites, onPickRule }: { rules: Policy[]; sites: Site[]; onPickRule: (index: number) => void }) {
  const { t } = useI18n();
  const [targets, setTargets] = useState<FlowTarget[]>([]);
  useEffect(() => {
    api.environments().then((envs) => setTargets(envs.filter((e) => e.writable).map((e) => ({ id: e.id, name: e.name, receives: WRITTEN_ON[e.kind] })))).catch(() => setTargets([]));
  }, []);

  const graph = useMemo(() => buildApprovalFlow(rules, targets, {
    step: (s) => t(`flow.${s}` as MessageKey),
    instance: (e) => t(`inst.${e}` as MessageKey),
    baseline: (n, self) => n === 0 ? t("rules.noApproval") : `${n === 1 ? t("rules.oneApproval") : t("rules.nApprovals", { n })} · ${self ? t("rules.selfOk") : t("rules.selfNo")}`,
    ruleWhere: (r) => ruleWhere(r, sites, t),
    ruleWhat: (r) => ruleWhat(r, t),
    receives: (list) => t("send.receives", { list: list.map((i) => t(`inst.${i}` as MessageKey)).join(", ") }),
  }), [rules, targets, sites, t]);

  const nodes: Node[] = graph.nodes.map((n) => ({
    id: n.id,
    position: { x: n.column * COLUMN_X, y: n.row * ROW_Y },
    data: { label: <div className="map-node"><b>{n.label}</b>{n.detail && <span>{n.detail}</span>}</div> },
    className: `flow-${n.kind}`,
    draggable: false, connectable: false,
    sourcePosition: "right" as never, targetPosition: "left" as never,
  }));
  const edges: Edge[] = graph.edges.map((e) => ({ ...e, animated: e.source === "published" }));

  return (
    <div className="map-wrap">
      <div className="map-canvas flow-canvas">
        <ReactFlow className="light" nodes={nodes} edges={edges} fitView minZoom={0.2} nodesDraggable={false} nodesConnectable={false} proOptions={{ hideAttribution: true }}
          onNodeClick={(_, n) => { const rule = graph.nodes.find((x) => x.id === n.id)?.ruleIndex; if (rule !== undefined) onPickRule(rule); }}>
          <Background gap={24} />
          <Controls showInteractive={false} />
        </ReactFlow>
      </div>
      <p className="hint">{t("flow.hint")}</p>
    </div>
  );
}
