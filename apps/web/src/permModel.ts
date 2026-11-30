import { INSTANCES, type Action, type InstanceType, type RoleGrant, type Site } from "./api";

/** The app's modules and the actions under each, as the permissions tree draws them. */
export const MODULES: { id: string; actions: Action[] }[] = [
  { id: "prefs", actions: ["read", "edit"] },
  { id: "changesets", actions: ["approve", "publish"] },
  { id: "secrets", actions: ["reveal_secret"] },
  { id: "backups", actions: ["backup", "restore"] },
  { id: "sites", actions: ["manage_sites"] },
  { id: "admin", actions: ["admin"] },
];

/**
 * How an action can be limited, matching how the server checks it:
 * - "site-env": per site, preference group and instance type (edit, approve, publish, reveal);
 * - "site": per site only (reading: any grant on a site lets you see it);
 * - "global": the server checks it without a scope, so a limited grant would never match.
 */
export type ScopeKind = "site-env" | "site" | "global";
export function scopeKind(a: Action): ScopeKind {
  if (a === "read") return "site";
  if (a === "edit" || a === "approve" || a === "publish" || a === "reveal_secret") return "site-env";
  return "global";
}

export interface Scope { cells: Set<string>; group: string | null; mixedGroups: boolean; everywhere: boolean }
const key = (site: string, env: string) => `${site}|${env}`;

/** The cells (site × env) a role's grants for one action cover. */
export function scopeOf(grants: RoleGrant[], action: Action, sites: Site[]): Scope | null {
  const gs = grants.filter((g) => g.action === action);
  if (!gs.length) return null;
  const cells = new Set<string>();
  const covers = (grant: RoleGrant, siteId: string, instance: InstanceType) =>
    (!grant.siteId || grant.siteId === siteId) && (!grant.instanceType || grant.instanceType === instance);
  for (const g of gs) for (const s of sites) {
    INSTANCES.filter((instance) => covers(g, s.id, instance)).forEach((instance) => cells.add(key(s.id, instance)));
  }
  const groups = new Set(gs.map((g) => g.groupId));
  const everywhere = gs.some((g) => !g.siteId && !g.instanceType && !g.groupId);
  return { cells, group: groups.size === 1 ? [...groups][0]! : null, mixedGroups: groups.size > 1, everywhere };
}

export function hasCell(s: Scope, site: string, env: InstanceType) { return s.cells.has(key(site, env)); }

/** Grants for one action from the cells that are on, as few as possible; null columns where every value is on. */
export function grantsFromCells(action: Action, cells: Set<string>, sites: Site[], group: string | null): RoleGrant[] {
  const kind = scopeKind(action);
  if (kind === "global") return [{ action, siteId: null, groupId: null, instanceType: null }];
  const g = kind === "site-env" ? group : null;
  const envsOf = (siteId: string) => INSTANCES.filter((e) => cells.has(key(siteId, e)));
  const onSites = sites.filter((s) => envsOf(s.id).length > 0);
  if (!onSites.length) return [];
  const allSites = onSites.length === sites.length;
  if (kind === "site") {
    return allSites ? [{ action, siteId: null, groupId: null, instanceType: null }]
      : onSites.map((s) => ({ action, siteId: s.id, groupId: null, instanceType: null }));
  }
  const sig = (siteId: string) => envsOf(siteId).join(",");
  const sameEnvs = onSites.every((s) => sig(s.id) === sig(onSites[0]!.id));
  if (allSites && sameEnvs) {
    const envs = envsOf(onSites[0]!.id);
    if (envs.length === INSTANCES.length) return [{ action, siteId: null, groupId: g, instanceType: null }];
    return envs.map((e) => ({ action, siteId: null, groupId: g, instanceType: e }));
  }
  const out: RoleGrant[] = [];
  for (const s of onSites) {
    const envs = envsOf(s.id);
    if (envs.length === INSTANCES.length) out.push({ action, siteId: s.id, groupId: g, instanceType: null });
    else for (const e of envs) out.push({ action, siteId: s.id, groupId: g, instanceType: e });
  }
  return out;
}

export function allCells(sites: Site[]) {
  return new Set(sites.flatMap((s) => INSTANCES.map((e) => key(s.id, e))));
}

export function toggleCell(cells: Set<string>, site: string, env: InstanceType, kind: ScopeKind): Set<string> {
  const next = new Set(cells);
  const envs = kind === "site" ? INSTANCES : [env];
  const on = next.has(key(site, env));
  for (const e of envs) { if (on) next.delete(key(site, e)); else next.add(key(site, e)); }
  return next;
}

/** Grants ready-made roles start from. */
export const PRESETS: { id: string; grants: RoleGrant[] }[] = [
  { id: "reader", grants: [{ action: "read", siteId: null, groupId: null, instanceType: null }] },
  { id: "editor", grants: [
    { action: "read", siteId: null, groupId: null, instanceType: null },
    { action: "edit", siteId: null, groupId: null, instanceType: "development" },
    { action: "edit", siteId: null, groupId: null, instanceType: "staging" },
  ] },
  { id: "reviewer", grants: [
    { action: "read", siteId: null, groupId: null, instanceType: null },
    { action: "approve", siteId: null, groupId: null, instanceType: null },
  ] },
  { id: "publisher", grants: [
    { action: "read", siteId: null, groupId: null, instanceType: null },
    { action: "approve", siteId: null, groupId: null, instanceType: null },
    { action: "publish", siteId: null, groupId: null, instanceType: null },
    { action: "backup", siteId: null, groupId: null, instanceType: null },
  ] },
  { id: "admin", grants: [{ action: "admin", siteId: null, groupId: null, instanceType: null }] },
];

/** Same check as the server (grantAllows), for "try as". */
export function allows(grants: RoleGrant[], action: Action, scope: { siteId?: string; groupId?: string; instanceType?: InstanceType }) {
  return grants.some((g) => (g.action === action || g.action === "admin")
    && (!g.siteId || g.siteId === scope.siteId) && (!g.groupId || g.groupId === scope.groupId)
    && (!g.instanceType || g.instanceType === scope.instanceType));
}
