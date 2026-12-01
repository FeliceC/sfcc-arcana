import { describe, it, expect } from "vitest";
import { and, eq } from "drizzle-orm";
import { makeApp } from "./helpers";
import { BackupService } from "../src/backup/backup.service";
import { RestoreService } from "../src/restore/restore.service";
import { decryptSecret, type SecretBlob } from "../src/crypto/secrets";
import { secretAad, type ItemInput } from "../src/changesets/changesets.service";
import { changesetItems, changesets, grants, preferenceDefinitions, preferenceValueVersions, roles, secretBlobs, sites, userRoles } from "../src/db/schema";

async function setup() {
  const app = await makeApp();
  await app.demo.seed();
  const admin = await app.auth.setup("root@example.com", "Root", "root password long");
  const restore = new RestoreService(app.db, app.keyring, app.changesets, app.perms, new BackupService(app.db, app.audit, app.keyring), app.audit);
  const [site] = await app.db.select().from(sites).where(eq(sites.sfccSiteId, "RefArch"));
  const definitions = await app.db.select().from(preferenceDefinitions);
  const byAttribute = (attributeId: string) => definitions.find((d) => d.attributeId === attributeId)!;
  const threshold = byAttribute("freeShippingThreshold");
  const apiKey = byAttribute("paymentGatewayApiKey");
  // Development needs no approval in the demo policy: submit is enough to publish.
  const publishValues = async (actorId: string, title: string, values: Omit<ItemInput, "siteId" | "instanceType">[]) => {
    const changeset = await app.changesets.create(actorId, title);
    await app.changesets.setItems(actorId, changeset.id, values.map((v) => ({ ...v, siteId: site!.id, instanceType: "development" as const })));
    await app.changesets.submit(actorId, changeset.id);
    return app.changesets.publish(actorId, changeset.id);
  };
  const revertItems = async (changesetId: string) => app.db.select().from(changesetItems).where(eq(changesetItems.changesetId, changesetId));
  const hasVersion = async (definitionId: string) => (await app.db.select().from(preferenceValueVersions).where(and(
    eq(preferenceValueVersions.siteId, site!.id), eq(preferenceValueVersions.definitionId, definitionId), eq(preferenceValueVersions.instanceType, "development"),
  ))).length > 0;
  return { app, admin, restore, site: site!, definitions, threshold, apiKey, publishValues, revertItems, hasVersion };
}

describe("reverting a changeset", () => {
  it("puts back the previous values, clears new ones, keeps secrets encrypted and marks the original rolled back", async () => {
    const { app, admin, restore, site, definitions, threshold, apiKey, publishValues, revertItems, hasVersion } = await setup();
    const untouched = definitions.find((d) => d.valueType === "boolean" && d.groupId === threshold.groupId)!;
    let fresh = definitions.find((d) => d.valueType === "string" && !d.isSecret && d.id !== threshold.id)!;
    for (const d of definitions) if (d.valueType === "string" && !d.isSecret && !(await hasVersion(d.id))) { fresh = d; break; }
    expect(await hasVersion(fresh.id)).toBe(false);

    await publishValues(admin.id, "Before", [{ definitionId: threshold.id, value: 40 }, { definitionId: apiKey.id, value: "old-key" }, { definitionId: untouched.id, value: true }]);
    const original = await publishValues(admin.id, "Winter promo", [{ definitionId: threshold.id, value: 80 }, { definitionId: apiKey.id, value: "new-key" }, { definitionId: fresh.id, value: "hello" }]);

    const preview = await restore.revert(admin.id, original.id, { dryRun: true });
    expect(preview).toMatchObject({ changes: 3, cleared: 1, denied: 0, missing: 0, changesetId: null, overwritten: [] });

    const plan = await restore.revert(admin.id, original.id, { dryRun: false });
    const revert = await app.changesets.get(plan.changesetId!);
    expect(revert).toMatchObject({ title: "Revert: Winter promo", status: "draft", revertsChangesetId: original.id });
    const items = await revertItems(revert.id);
    expect(items.map((i) => i.definitionId).sort()).toEqual([threshold.id, apiKey.id, fresh.id].sort());
    expect(items.find((i) => i.definitionId === threshold.id)?.valuePlain).toBe(40);
    expect(items.find((i) => i.definitionId === fresh.id)?.valuePlain).toBeNull();
    const secretItem = items.find((i) => i.definitionId === apiKey.id)!;
    expect(secretItem.valuePlain).toBeNull();
    const [blob] = await app.db.select().from(secretBlobs).where(eq(secretBlobs.id, secretItem.valueSecretId!));
    expect(decryptSecret(blob as SecretBlob, app.keyring, secretAad(site.id, apiKey.id, "development", ""))).toBe("old-key");

    await expect(restore.revert(admin.id, original.id, { dryRun: true })).rejects.toThrow(/already open/);
    expect((await app.changesets.getWithAuthor(original.id)).revertedBy).toMatchObject({ id: revert.id, status: "draft" });
    await expect(app.changesets.setExpiry(admin.id, revert.id, new Date(Date.now() + 3_600_000))).rejects.toThrow(/revert has no expiry/);
    const before = await restore.valuesBefore(admin.id, original.id);
    expect(before.find((v) => v.definitionId === threshold.id)).toMatchObject({ value: 40, secret: false });
    expect(before.find((v) => v.definitionId === apiKey.id)).toMatchObject({ value: null, secret: true });
    expect(before.some((v) => v.definitionId === fresh.id)).toBe(false);
    await app.changesets.submit(admin.id, revert.id);
    await app.changesets.publish(admin.id, revert.id);
    expect((await app.changesets.get(original.id)).status).toBe("rolled_back");
    expect((await app.changesets.getWithAuthor(original.id)).revertedBy).toEqual({ id: revert.id, title: "Revert: Winter promo", status: "published" });
    expect((await app.changesets.getWithAuthor(revert.id)).reverts).toEqual({ id: original.id, title: "Winter promo" });
    await expect(restore.revert(admin.id, original.id, { dryRun: true })).rejects.toThrow(/Only a published/);
    await app.close();
  });

  it("overwrites later changes to the same values and lists them, without secret values", async () => {
    const { app, admin, restore, threshold, apiKey, publishValues, revertItems } = await setup();
    await publishValues(admin.id, "Before", [{ definitionId: threshold.id, value: 40 }, { definitionId: apiKey.id, value: "old-key" }]);
    const original = await publishValues(admin.id, "Winter promo", [{ definitionId: threshold.id, value: 80 }, { definitionId: apiKey.id, value: "new-key" }]);
    const later = await publishValues(admin.id, "Spring promo", [{ definitionId: threshold.id, value: 90 }, { definitionId: apiKey.id, value: "newest-key" }]);

    const plan = await restore.revert(admin.id, original.id, { dryRun: false });
    expect(plan.overwritten).toHaveLength(2);
    expect(plan.overwritten.find((o) => o.definitionId === threshold.id)).toMatchObject({ changesetId: later.id, changesetTitle: "Spring promo", isSecret: false, lostValue: 90 });
    expect(plan.overwritten.find((o) => o.definitionId === apiKey.id)).toMatchObject({ isSecret: true, lostValue: null });
    expect(JSON.stringify(plan)).not.toContain("newest-key");
    expect((await revertItems(plan.changesetId!)).find((i) => i.definitionId === threshold.id)?.valuePlain).toBe(40);
    expect(await restore.revertOverwrites(admin.id, original.id)).toEqual(plan.overwritten);
    await app.close();
  });

  it("needs the restore permission and refuses a partial revert", async () => {
    const { app, admin, restore, threshold, publishValues } = await setup();
    const original = await publishValues(admin.id, "Winter promo", [{ definitionId: threshold.id, value: 80 }]);
    const editor = await app.auth.createUser(admin.id, "ed@example.com", "Ed", "editor password 1");
    await expect(restore.revert(editor.id, original.id, { dryRun: true })).rejects.toThrow(/restore permission/);

    const [role] = await app.db.insert(roles).values({ name: "prod restorer" }).returning();
    await app.db.insert(grants).values([{ roleId: role!.id, action: "restore" }, { roleId: role!.id, action: "edit", instanceType: "production" }]);
    await app.db.insert(userRoles).values({ userId: editor.id, roleId: role!.id });
    await expect(restore.revert(editor.id, original.id, { dryRun: true })).rejects.toThrow(/can't be reverted in full/);
    expect(await app.db.select().from(changesets).where(eq(changesets.revertsChangesetId, original.id))).toHaveLength(0);
    await app.close();
  });
});
