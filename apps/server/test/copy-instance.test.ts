import { describe, it, expect } from "vitest";
import { and, eq } from "drizzle-orm";
import { makeApp } from "./helpers";
import { CopyInstanceService, copiedValue } from "../src/changesets/copy-instance.service";
import { encryptSecret } from "../src/crypto/secrets";
import { secretAad } from "../src/changesets/changesets.service";
import { auditLog, changesetItems, grants, preferenceDefinitions, preferenceValueVersions, roles, secretBlobs, sites, userRoles } from "../src/db/schema";
import type { InstanceType } from "../src/db/types";

async function setup() {
  const app = await makeApp();
  await app.demo.seed();
  const admin = await app.auth.setup("root@example.com", "Root", "root password long");
  const copies = new CopyInstanceService(app.db, app.values, app.changesets, app.perms);
  const [site] = await app.db.select().from(sites).where(eq(sites.sfccSiteId, "RefArch"));
  const definitions = await app.db.select().from(preferenceDefinitions);
  const plain = ["enableApplePay", "freeShippingThreshold", "paymentGatewayEndpoint", "searchResultsPerPage"]
    .map((attributeId) => definitions.find((definition) => definition.attributeId === attributeId)!);
  const secret = definitions.find((definition) => definition.isSecret)!;
  await app.db.delete(preferenceValueVersions);
  const put = async (definitionId: string, instanceType: InstanceType, value: unknown, isSecret = false) => {
    let valueSecretId: string | null = null;
    if (isSecret) {
      const [blob] = await app.db.insert(secretBlobs).values(encryptSecret(value as string, app.keyring, secretAad(site!.id, definitionId, instanceType, ""))).returning();
      valueSecretId = blob!.id; value = null;
    }
    await app.db.insert(preferenceValueVersions).values({ siteId: site!.id, definitionId, instanceType, locale: "", version: 1, valuePlain: value, valueSecretId, createdBy: admin.id });
  };
  // Staging: two values to bring over, one already equal, a secret. Production: one value staging doesn't have.
  await put(plain[0]!.id, "staging", true);
  await put(plain[1]!.id, "staging", 50);
  await put(plain[1]!.id, "production", 50);
  await put(plain[2]!.id, "staging", "https://staging.example.com");
  await put(plain[3]!.id, "production", 24);
  await put(secret.id, "staging", "sk_staging", true);
  return { app, admin, copies, site: site!, plain, secret };
}

async function userWith(app: Awaited<ReturnType<typeof makeApp>>, adminId: string, scopes: { action: "read" | "edit"; instanceType: InstanceType }[]) {
  const user = await app.auth.createUser(adminId, "ed@example.com", "Ed", "editor password 1");
  const [role] = await app.db.insert(roles).values({ name: "copier" }).returning();
  await app.db.insert(grants).values(scopes.map((scope) => ({ roleId: role!.id, ...scope })));
  await app.db.insert(userRoles).values({ userId: user.id, roleId: role!.id });
  return user.id;
}

describe("copying values between instance types", () => {
  it("decides per value: copy, leave, or clear only when asked", () => {
    expect(copiedValue("a", "b", false)).toEqual({ value: "a" });
    expect(copiedValue("a", undefined, false)).toEqual({ value: "a" });
    expect(copiedValue({ a: 1 }, { a: 1 }, false)).toBeUndefined();
    expect(copiedValue(null, "b", false)).toBeUndefined();
    expect(copiedValue("", "b", true)).toEqual({ value: null });
    expect(copiedValue(undefined, null, true)).toBeUndefined();
  });

  it("counts on a dry run without creating anything, and lists the secrets it skips", async () => {
    const { app, admin, copies, site, secret } = await setup();
    const plan = await copies.copy(admin.id, { siteIds: [site.id], from: "staging", to: "production", dryRun: true });
    expect(plan).toMatchObject({ values: 2, cleared: 0, changesetId: null, bySite: [{ siteId: site.id, values: 2 }] });
    expect(plan.byGroup.reduce((total, group) => total + group.values, 0)).toBe(2);
    expect(plan.skippedSecrets).toEqual({ count: 1, items: [{ siteId: site.id, definitionId: secret.id, attributeId: secret.attributeId, locale: "" }] });
    expect(await app.db.select().from(changesetItems)).toHaveLength(0);
    await app.close();
  });

  it("creates a draft changeset by the caller with the source values written on the target", async () => {
    const { app, admin, copies, site, plain, secret } = await setup();
    const plan = await copies.copy(admin.id, { siteIds: [site.id], from: "staging", to: "production" });
    const changeset = await app.changesets.get(plan.changesetId!);
    expect(changeset).toMatchObject({ status: "draft", authorId: admin.id, proposedVia: null });
    const items = await app.db.select().from(changesetItems).where(eq(changesetItems.changesetId, changeset.id));
    expect(items.map((item) => [item.definitionId, item.instanceType, item.valuePlain]).sort()).toEqual([
      [plain[0]!.id, "production", true], [plain[2]!.id, "production", "https://staging.example.com"],
    ].sort());
    expect(items.some((item) => item.definitionId === secret.id)).toBe(false);
    const [created] = await app.db.select().from(auditLog).where(and(eq(auditLog.target, changeset.id), eq(auditLog.action, "changeset.created")));
    expect(created).toMatchObject({ action: "changeset.created", details: { via: "copy:staging->production" } });
    await app.close();
  });

  it("clears values missing in the source only with clearMissing", async () => {
    const { app, admin, copies, site, plain } = await setup();
    const plan = await copies.copy(admin.id, { siteIds: [site.id], from: "staging", to: "production", clearMissing: true });
    expect(plan).toMatchObject({ values: 3, cleared: 1 });
    const items = await app.db.select().from(changesetItems).where(eq(changesetItems.changesetId, plan.changesetId!));
    expect(items.find((item) => item.definitionId === plain[3]!.id)?.valuePlain).toBeNull();
    await app.close();
  });

  it("creates nothing when the instance types already match", async () => {
    const { app, admin, copies, site } = await setup();
    await app.db.delete(preferenceValueVersions);
    expect(await copies.copy(admin.id, { siteIds: [site.id], from: "staging", to: "production" })).toMatchObject({ values: 0, changesetId: null });
    await app.close();
  });

  it("refuses the same instance type, unknown groups, and callers who can't read the source or edit the target", async () => {
    const { app, admin, copies, site } = await setup();
    await expect(copies.copy(admin.id, { siteIds: [site.id], from: "staging", to: "staging", dryRun: true })).rejects.toThrow(/different/);
    await expect(copies.copy(admin.id, { siteIds: [site.id], from: "staging", to: "production", groupIds: ["Nope"], dryRun: true })).rejects.toThrow(/Unknown preference group/);
    const editor = await userWith(app, admin.id, [{ action: "read", instanceType: "staging" }, { action: "edit", instanceType: "development" }]);
    await expect(copies.copy(editor, { siteIds: [site.id], from: "staging", to: "production", dryRun: true })).rejects.toThrow(/No edit permission/);
    await expect(copies.copy(editor, { siteIds: [site.id], from: "production", to: "development", dryRun: true })).rejects.toThrow(/No read permission/);
    expect((await copies.copy(editor, { siteIds: [site.id], from: "staging", to: "development", dryRun: true })).values).toBe(3);
    await app.close();
  });
});
