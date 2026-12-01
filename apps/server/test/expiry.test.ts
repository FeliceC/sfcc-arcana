import { describe, it, expect } from "vitest";
import { and, eq } from "drizzle-orm";
import { makeApp } from "./helpers";
import { auditLog, changesets, grants, preferenceDefinitions, roles, sites, userRoles } from "../src/db/schema";
import type { ItemInput } from "../src/changesets/changesets.service";
import { hashItems } from "../src/changesets/approval-rules";
import { BackupService } from "../src/backup/backup.service";
import { RestoreService } from "../src/restore/restore.service";

const inOneHour = () => new Date(Date.now() + 3_600_000);

async function setup() {
  const app = await makeApp();
  await app.demo.seed();
  const admin = await app.auth.setup("root@example.com", "Root", "root password long");
  const [site] = await app.db.select().from(sites).where(eq(sites.sfccSiteId, "RefArch"));
  const [threshold] = await app.db.select().from(preferenceDefinitions).where(eq(preferenceDefinitions.attributeId, "freeShippingThreshold"));
  const draftWith = async (actorId: string, title: string, value: number | null, instanceType: ItemInput["instanceType"] = "development") => {
    const changeset = await app.changesets.create(actorId, title);
    await app.changesets.setItem(actorId, changeset.id, { siteId: site!.id, definitionId: threshold!.id, instanceType, value });
    return changeset;
  };
  const restore = new RestoreService(app.db, app.keyring, app.changesets, app.perms, new BackupService(app.db, app.audit, app.keyring), app.audit);
  // Development needs no approval in the demo policy: submit is enough to publish.
  const publishExpiring = async (authorId: string, title: string, value: number, expiresAt: Date) => {
    const changeset = await draftWith(authorId, title, value);
    await app.changesets.setExpiry(authorId, changeset.id, expiresAt);
    await app.changesets.submit(authorId, changeset.id);
    return app.changesets.publish(admin.id, changeset.id);
  };
  const revertsOf = (changesetId: string) => app.db.select().from(changesets).where(eq(changesets.revertsChangesetId, changesetId));
  const expiredEvents = async (changesetId: string) => (await app.db.select().from(auditLog)
    .where(and(eq(auditLog.action, "changeset.expired"), eq(auditLog.target, changesetId)))).map((entry) => entry.details);
  return { app, admin, draftWith, restore, publishExpiring, revertsOf, expiredEvents };
}

describe("changeset expiry", () => {
  it("is set by the author on a draft, in the future, and before any schedule", async () => {
    const { app, admin, draftWith } = await setup();
    const other = await app.auth.createUser(admin.id, "ed@example.com", "Ed", "editor password 1");
    const draft = await draftWith(admin.id, "Winter promo", 80);
    await expect(app.changesets.setExpiry(admin.id, draft.id, new Date(Date.now() - 1000))).rejects.toThrow(/future/);
    await expect(app.changesets.setExpiry(other.id, draft.id, inOneHour())).rejects.toThrow(/Only the author/);
    const expiresAt = inOneHour();
    expect((await app.changesets.setExpiry(admin.id, draft.id, expiresAt)).expiresAt).toEqual(expiresAt);

    await app.changesets.submit(admin.id, draft.id);
    await expect(app.changesets.setExpiry(admin.id, draft.id, null)).rejects.toThrow(/draft or a rejected/);
    await expect(app.changesets.schedule(admin.id, draft.id, new Date(expiresAt.getTime() + 60_000))).rejects.toThrow(/before the changeset expires/);
    await app.changesets.schedule(admin.id, draft.id, new Date(Date.now() + 120_000));
    await app.close();
  });

  it("is part of the content hash: changing it voids the approvals", async () => {
    const { app, admin, draftWith } = await setup();
    const draft = await draftWith(admin.id, "Winter promo", 80, "staging");
    const items = await app.changesets.items(draft.id);
    await app.changesets.submit(admin.id, draft.id);
    // Without an expiry the hash is the one approvals were bound to before expiry existed.
    expect((await app.changesets.get(draft.id)).contentHash).toBe(hashItems(items));

    await app.changesets.review(admin.id, draft.id, "rejected");
    await app.changesets.setExpiry(admin.id, draft.id, inOneHour());
    expect(await app.changesets.get(draft.id)).toMatchObject({ status: "draft", contentHash: null });
    const submitted = await app.changesets.submit(admin.id, draft.id);
    expect(submitted.contentHash).not.toBe(hashItems(items));

    await app.db.update(changesets).set({ expiresAt: new Date(Date.now() + 7_200_000) }).where(eq(changesets.id, draft.id));
    await expect(app.changesets.review(admin.id, draft.id, "approved")).rejects.toThrow(/changed since submission/);
    await app.db.update(changesets).set({ expiresAt: submitted.expiresAt }).where(eq(changesets.id, draft.id));
    await app.changesets.review(admin.id, draft.id, "approved");
    await app.db.update(changesets).set({ expiresAt: null }).where(eq(changesets.id, draft.id));
    await expect(app.changesets.publish(admin.id, draft.id)).rejects.toThrow(/changed since approval/);
    await app.close();
  });

  it("creates a revert draft as the author once expired, only once", async () => {
    const { app, admin, draftWith, restore, publishExpiring, revertsOf, expiredEvents } = await setup();
    const before = await draftWith(admin.id, "Before", 40);
    await app.changesets.submit(admin.id, before.id);
    await app.changesets.publish(admin.id, before.id);
    const expiresAt = inOneHour();
    const promo = await publishExpiring(admin.id, "Winter promo", 80, expiresAt);

    expect(await restore.revertExpired(new Date())).toEqual([]);
    const after = new Date(expiresAt.getTime() + 1000);
    const runs = (await Promise.all([restore.revertExpired(after), restore.revertExpired(after)])).flat();
    expect(runs).toHaveLength(1);
    const [revert] = await revertsOf(promo.id);
    expect(runs[0]).toEqual({ id: promo.id, revertChangesetId: revert!.id });
    expect(revert).toMatchObject({ title: "Revert: Winter promo", status: "draft", authorId: admin.id });
    expect((await app.changesets.items(revert!.id))[0]?.valuePlain).toBe(40);
    expect(await expiredEvents(promo.id)).toEqual([{ revertChangesetId: revert!.id }]);
    expect((await app.changesets.get(promo.id)).expiryHandledAt).toEqual(after);
    expect(await restore.revertExpired(new Date(after.getTime() + 60_000))).toEqual([]);
    await app.close();
  });

  it("marks it handled with the reason when the author can't revert it", async () => {
    const { app, admin, restore, publishExpiring, revertsOf, expiredEvents } = await setup();
    const editor = await app.auth.createUser(admin.id, "ed@example.com", "Ed", "editor password 1");
    const [role] = await app.db.insert(roles).values({ name: "dev editor" }).returning();
    await app.db.insert(grants).values({ roleId: role!.id, action: "edit", instanceType: "development" });
    await app.db.insert(userRoles).values({ userId: editor.id, roleId: role!.id });
    const expiresAt = inOneHour();
    const promo = await publishExpiring(editor.id, "Winter promo", 80, expiresAt);

    const after = new Date(expiresAt.getTime() + 1000);
    expect(await restore.revertExpired(after)).toEqual([{ id: promo.id, revertChangesetId: null, error: expect.stringMatching(/restore permission/) }]);
    expect(await revertsOf(promo.id)).toHaveLength(0);
    expect(await expiredEvents(promo.id)).toEqual([{ revertChangesetId: null, error: expect.stringMatching(/restore permission/) }]);
    expect(await restore.revertExpired(new Date(after.getTime() + 60_000))).toEqual([]);
    await app.close();
  });

  it("creates no revert for a changeset already rolled back, or whose values are already back", async () => {
    const { app, admin, draftWith, restore, publishExpiring, revertsOf } = await setup();
    const expiresAt = inOneHour();
    const rolledBack = await publishExpiring(admin.id, "Winter promo", 80, expiresAt);
    const manual = await restore.revert(admin.id, rolledBack.id, { dryRun: false });
    await app.changesets.submit(admin.id, manual.changesetId!);
    await app.changesets.publish(admin.id, manual.changesetId!);
    const alreadyBack = await publishExpiring(admin.id, "Spring promo", 90, expiresAt);
    // The rolled-back revert cleared the value: clearing it again puts it back as it was before Spring promo.
    const undo = await draftWith(admin.id, "Back to before", null);
    await app.changesets.submit(admin.id, undo.id);
    await app.changesets.publish(admin.id, undo.id);

    const runs = await restore.revertExpired(new Date(expiresAt.getTime() + 1000));
    expect(runs).toHaveLength(2);
    expect(runs.find((run) => run.id === rolledBack.id)).toMatchObject({ revertChangesetId: null, error: expect.stringMatching(/rolled back/) });
    expect(runs.find((run) => run.id === alreadyBack.id)).toMatchObject({ revertChangesetId: null, error: expect.stringMatching(/already as they were/) });
    expect(await revertsOf(rolledBack.id)).toHaveLength(1);
    expect(await revertsOf(alreadyBack.id)).toHaveLength(0);
    await app.close();
  });
});
