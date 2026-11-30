import { describe, expect, it } from "vitest";
import { ALL_SITES, buildPermissionGraph, pathThrough } from "./permGraph";
import type { AdminUser, Role, Site } from "./api";

const sites: Site[] = [{ id: "s1", sfccSiteId: "SAN_IT", name: "SAN_IT" }, { id: "s2", sfccSiteId: "SAN_FR", name: "SAN_FR" }] as Site[];
const roles: Role[] = [
  { id: "r1", name: "Approvers IT", description: null, memberCount: 1, grants: [{ action: "approve", siteId: "s1", groupId: null, instanceType: "production" }] },
  { id: "r2", name: "Readers", description: null, memberCount: 1, grants: [{ action: "read", siteId: null, groupId: null, instanceType: null }] },
];
const users: AdminUser[] = [
  { id: "u1", email: "m@x", displayName: "Mario", disabled: false, createdAt: "", roleIds: ["r1"], sso: true, hasPassword: false, twoFactor: false },
  { id: "u2", email: "l@x", displayName: "Lia", disabled: false, createdAt: "", roleIds: ["r2"], sso: false, hasPassword: true, twoFactor: false },
];
const label = (kind: string, value?: string) => value ?? kind;

describe("permission map", () => {
  const g = buildPermissionGraph({ users, roles, sites, mapping: { claim: "groups", mappings: [{ group: "g-approvers", roleId: "r1" }] }, label });

  it("lays out groups, people, roles, permissions and sites, with a node for all sites", () => {
    expect(g.nodes.map((n) => n.id)).toEqual(["group:g-approvers", "user:u1", "user:u2", "role:r1", "grant:r1:0", "role:r2", "grant:r2:0", ALL_SITES, "site:s1", "site:s2"]);
    expect(g.edges.map((e) => e.id)).toContain("grant:r2:0->site:*");
    expect(g.nodes.find((n) => n.id === "grant:r1:0")).toMatchObject({ label: "approve", detail: "allGroups · production" });
  });

  it("lights up one person's path, and a site's path includes permissions on all sites", () => {
    expect([...pathThrough("user:u1", g.edges)].sort()).toEqual(["grant:r1:0", "role:r1", "site:s1", "user:u1"]);
    const fr = pathThrough("site:s2", g.edges);
    expect(fr.has("user:u2")).toBe(true);
    expect(fr.has("user:u1")).toBe(false);
    expect(pathThrough("site:s1", g.edges).has("group:g-approvers")).toBe(true);
  });
});