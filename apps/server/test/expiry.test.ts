import { describe, it, expect } from "vitest";
import { and, eq } from "drizzle-orm";
import { makeApp } from "./helpers";
import { auditLog, changesets, grants, preferenceDefinitions, roles, sites, userRoles } from "../src/db/schema";
import { hashItems, type ItemInput } from "../src/changesets/changesets.service";

const inOneHour = () => new Date(Date.now() + 3_600_000);

async function setup() {
  const app = await makeApp();
  await app.demo.seed();
  const admin = await app.auth.setup("root@example.com", "Root", "root password long");
  const [site] = await app.db.select().from(sites).where(eq(sites.sfccSiteId, "RefArch"));
  const [threshold] = await app.db.select().from(preferenceDefinitions).where(eq(preferenceDefinitions.attributeId, "freeShippingThreshold"));
  const draftWith = async (actorId: string, title: string, value: number, instanceType: ItemInput["instanceType"] = "development") => {
    const changeset = await app.changesets.create(actorId, title);
    await app.changesets.setItem(actorId, changeset.id, { siteId: site!.id, definitionId: threshold!.id, instanceType, value });
    return changeset;
  };
  return { app, admin, draftWith };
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
});
