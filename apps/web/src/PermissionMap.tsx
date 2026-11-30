import { useEffect, useMemo, useState } from "react";
import { Background, Controls, ReactFlow, type Edge, type Node } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { api, type AdminUser, type Role, type Site, type SsoRoleMapping } from "./api";
import { useI18n } from "./i18n";
import type { MessageKey } from "./i18n/en";
import { buildPermissionGraph, LANES, pathThrough } from "./permGraph";

const LANE_X = 260;
const ROW_Y = 64;

/** Read-only map of who can do what. Click a node to light up its path; editing stays in the roles tree. */
export function PermissionMap({ users, roles, sites }: { users: AdminUser[]; roles: Role[]; sites: Site[] }) {
  const { t } = useI18n();
  const [mapping, setMapping] = useState<SsoRoleMapping | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  useEffect(() => { api.ssoRoleMapping().then(setMapping).catch(() => setMapping(null)); }, []);

  const graph = useMemo(() => buildPermissionGraph({
    users, roles, sites, mapping,
    label: (kind, value) => kind === "action" ? t(`action.${value}` as MessageKey)
      : kind === "instance" ? t(`inst.${value}` as MessageKey)
        : t(`map.${kind}` as MessageKey),
  }), [users, roles, sites, mapping, t]);
  const lit = useMemo(() => (selected ? pathThrough(selected, graph.edges) : null), [selected, graph]);

  const nodes: Node[] = LANES.flatMap((lane, column) => graph.nodes.filter((n) => n.lane === lane).map((n, row) => ({
    id: n.id,
    position: { x: column * LANE_X, y: row * ROW_Y },
    data: { label: <div className="map-node"><b>{n.label}</b>{n.detail && <span>{n.detail}</span>}</div> },
    className: `map-${n.lane}${lit && !lit.has(n.id) ? " is-dim" : ""}${n.id === selected ? " is-selected" : ""}`,
    draggable: false, connectable: false,
    sourcePosition: "right" as never, targetPosition: "left" as never,
  })));
  const edges: Edge[] = graph.edges.map((e) => ({ ...e, className: lit && !(lit.has(e.source) && lit.has(e.target)) ? "is-dim" : undefined }));

  return (
    <div className="map-wrap">
      <div className="map-lanes">{LANES.map((l) => <span key={l} style={{ width: LANE_X }}>{t(`map.lane.${l}` as MessageKey)}</span>)}</div>
      <div className="map-canvas">
        <ReactFlow className="light" nodes={nodes} edges={edges} fitView minZoom={0.2} nodesDraggable={false} nodesConnectable={false} elementsSelectable
          onNodeClick={(_, n) => setSelected(selected === n.id ? null : n.id)} onPaneClick={() => setSelected(null)} proOptions={{ hideAttribution: true }}>
          <Background gap={24} />
          <Controls showInteractive={false} />
        </ReactFlow>
      </div>
      <p className="hint">{t("map.hint")}</p>
    </div>
  );
}
