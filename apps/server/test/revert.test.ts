import { describe, it, expect } from "vitest";
import { eq } from "drizzle-orm";
import { makeApp } from "./helpers";
import { changesets, preferenceDefinitions, sites } from "../src/db/schema";

async function setup() {
  const app = await makeApp();
  await app.demo.seed();
  const admin = await app.auth.setup("root@example.com", "Root", "root password long");
  const [site] = await app.db.select().from(sites).where(eq(sites.sfccSiteId, "RefArch"));
  const [threshold] = await app.db.select().from(preferenceDefinitions).where(eq(preferenceDefinitions.attributeId, "freeShippingThreshold"));
  // Development needs no approval in the demo policy: submit is enough to publish.
  const publishValue = async (title: string, value: unknown, revertsChangesetId?: string) => {
    const changeset = await app.changesets.create(admin.id, title);
    if (revertsChangesetId) await app.db.update(changesets).set({ revertsChangesetId }).where(eq(changesets.id, changeset.id));
    await app.changesets.setItem(admin.id, changeset.id, { siteId: site!.id, definitionId: threshold!.id, instanceType: "development", value });
    await app.changesets.submit(admin.id, changeset.id);
    return app.changesets.publish(admin.id, changeset.id);
  };
  return { app, admin, site: site!, threshold: threshold!, publishValue };
}

describe("revert status", () => {
  it("marks the reverted changeset rolled back when the revert is published", async () => {
    const { app, publishValue } = await setup();
    const original = await publishValue("Raise threshold", 80);
    const revert = await publishValue("Revert: Raise threshold", 50, original.id);
    expect(revert.status).toBe("published");
    expect((await app.changesets.get(original.id)).status).toBe("rolled_back");
    await app.close();
  });
});
