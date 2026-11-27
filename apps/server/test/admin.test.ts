import { describe, it, expect } from "vitest";
import { makeApp } from "./helpers";
import { AdminService } from "../src/admin/admin.service";

describe("admin", () => {
  it("manages users, roles and grants, and keeps at least one admin", async () => {
    const app = await makeApp();
    await app.demo.seed();
    const admin = await app.auth.setup("root@example.com", "Root", "root password long");
    const svc = new AdminService(app.db, app.audit);
    const sites = await app.db.query.sites.findMany();
    const site = sites[0]!.id;

    const { id: roleId } = await svc.createRole(admin.id, "Checkout editors", "dev only", [
      { action: "edit", siteId: site, groupId: "Checkout", instanceType: "development" },
      { action: "read" },
    ]);
    const { id: userId } = await svc.createUser(admin.id, "mara@example.com", "Mara", "mara password long", [roleId]);
    expect(await app.perms.can(userId, "edit", { siteId: site, groupId: "Checkout", instanceType: "development" })).toBe(true);
    expect(await app.perms.can(userId, "edit", { siteId: site, groupId: "Checkout", instanceType: "production" })).toBe(false);
    expect(await app.perms.can(userId, "edit", { siteId: site, groupId: "Payments", instanceType: "development" })).toBe(false);

    await svc.updateRole(admin.id, roleId, { grants: [{ action: "edit", instanceType: "staging" }] });
    expect(await app.perms.can(userId, "edit", { siteId: site, groupId: "Payments", instanceType: "staging" })).toBe(true);

    const adminRole = (await svc.listRoles()).find((r) => r.name === "admin")!;
    await expect(svc.updateUser(admin.id, admin.id, { roleIds: [] })).rejects.toThrow(/admin must remain/);
    await expect(svc.updateRole(admin.id, adminRole.id, { grants: [{ action: "read" }] })).rejects.toThrow(/admin must remain/);
    await expect(svc.deleteRole(admin.id, adminRole.id)).rejects.toThrow(/admin must remain/);
    await expect(svc.updateUser(admin.id, admin.id, { disabled: true })).rejects.toThrow(/own account/);

    const { token } = await app.auth.login("mara@example.com", "mara password long");
    await svc.updateUser(admin.id, userId, { disabled: true });
    expect(await app.auth.resolve(token)).toBeNull();

    await svc.replacePolicies(admin.id, [{ instanceType: "production", requiredApprovals: 2, allowSelfApproval: false }]);
    expect((await app.db.query.approvalPolicies.findMany())).toHaveLength(1);
    expect((await svc.auditLog()).map((a) => a.action)).toContain("policies.replaced");
  });
});
