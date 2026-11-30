import type { AdminUser, Role, Site, SsoRoleMapping } from "./api";

export type Lane = "group" | "user" | "role" | "grant" | "site";
export interface GraphNode { id: string; lane: Lane; label: string; detail?: string }
export interface GraphEdge { id: string; source: string; target: string }

export const LANES: Lane[] = ["group", "user", "role", "grant", "site"];
export const ALL_SITES = "site:*";

/**
 * Who can do what, as columns: provider groups → people → roles → permissions → sites.
 * A permission without a site points to "all sites". `label` turns an action, group or instance into words.
 */
export function buildPermissionGraph(input: {
  users: AdminUser[]; roles: Role[]; sites: Site[]; mapping: SsoRoleMapping | null;
  label: (kind: "action" | "instance" | "allGroups" | "allInstances" | "allSites", value?: string) => string;
}): { nodes: GraphNode[]; edges: GraphEdge[] } {
  const { users, roles, sites, mapping, label } = input;
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  const edge = (source: string, target: string) => edges.push({ id: `${source}->${target}`, source, target });
  const roleIds = new Set(roles.map((r) => r.id));
  const mappings = mapping?.mappings ?? [];

  for (const g of [...new Set(mappings.map((m) => m.group))]) nodes.push({ id: `group:${g}`, lane: "group", label: g });
  for (const m of mappings) if (roleIds.has(m.roleId)) edge(`group:${m.group}`, `role:${m.roleId}`);

  for (const u of users) {
    nodes.push({ id: `user:${u.id}`, lane: "user", label: u.displayName, detail: u.disabled ? "disabled" : u.email });
    for (const r of u.roleIds) if (roleIds.has(r)) edge(`user:${u.id}`, `role:${r}`);
  }

  let usesAllSites = false;
  for (const r of roles) {
    nodes.push({ id: `role:${r.id}`, lane: "role", label: r.name, detail: r.description ?? undefined });
    r.grants.forEach((g, i) => {
      const id = `grant:${r.id}:${i}`;
      nodes.push({ id, lane: "grant", label: label("action", g.action), detail: grantDetail(g, label) });
      edge(`role:${r.id}`, id);
      if (g.siteId) edge(id, `site:${g.siteId}`);
      else { edge(id, ALL_SITES); usesAllSites = true; }
    });
  }

  if (usesAllSites) nodes.push({ id: ALL_SITES, lane: "site", label: label("allSites") });
  for (const s of sites) nodes.push({ id: `site:${s.id}`, lane: "site", label: s.sfccSiteId, detail: s.name !== s.sfccSiteId ? s.name : undefined });
  return { nodes, edges };
}

function grantDetail(grant: Role["grants"][number], label: Parameters<typeof buildPermissionGraph>[0]["label"]): string {
  const instance = grant.instanceType ? label("instance", grant.instanceType) : label("allInstances");
  return `${grant.groupId ?? label("allGroups")} · ${instance}`;
}

/**
 * Everything upstream and downstream of a node, so the map can light up one person's or one site's path.
 * A specific site also counts the permissions given on all sites, since they reach it too.
 */
export function pathThrough(start: string, edges: GraphEdge[]): Set<string> {
  const seen = new Set([start]);
  const follow = (from: "source" | "target", to: "source" | "target", starts: string[]) => {
    const queue = [...starts];
    while (queue.length) {
      let current = queue.shift()!;
      for (const e of edges) {
        if (e[from] === current && !seen.has(e[to])) { seen.add(e[to]); queue.push(e[to]); }
      }
    }
  };
  follow("source", "target", [start]);
  const viaAllSites = start.startsWith("site:") && start !== ALL_SITES && edges.some((e) => e.target === ALL_SITES);
  if (viaAllSites) seen.add(ALL_SITES);
  follow("target", "source", viaAllSites ? [start, ALL_SITES] : [start]);
  return seen;
}
