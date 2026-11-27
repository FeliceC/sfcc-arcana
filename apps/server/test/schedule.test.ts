import { describe, it, expect } from "vitest";
import { eq } from "drizzle-orm";
import { makeApp } from "./helpers";
import { preferenceDefinitions, sites } from "../src/db/schema";

async function setup() {
  const app = await makeApp();
  await app.demo.seed();
  const admin = await app.auth.setup("root@example.com", "Root", "root password long");
  const site = (await app.db.select().from(sites).where(eq(sites.sfccSiteId, "RefArch")))[0]!;
  const def = (await app.db.select().from(preferenceDefinitions).where(eq(preferenceDefinitions.attributeId, "freeShippingThreshold")))[0]!;
  const cs = await app.changesets.create(admin.id, "Black Friday");
  await app.changesets.setItem(admin.id, cs.id, { siteId: site.id, definitionId: def.id, instanceType: "development", value: 0 });
  await app.changesets.submit(admin.id, cs.id);
  return { app, admin, site, def, cs };
}

describe("scheduled publication", () => {
  it("publishes when due, with a hook before", async () => {
    const { app, admin, site, cs } = await setup();
    await expect(app.changesets.schedule(admin.id, cs.id, new Date(Date.now() - 1000))).rejects.toThrow(/one minute/);
    const at = new Date(Date.now() + 120_000);
    await app.changesets.schedule(admin.id, cs.id, at);
    expect(await app.changesets.runDue(new Date())).toEqual([]);
    const hooked: string[] = [];
    const r = await app.changesets.runDue(new Date(at.getTime() + 1000), async (id) => { hooked.push(id); });
    expect(r).toEqual([{ id: cs.id, ok: true }]);
    expect(hooked).toEqual([cs.id]);
    expect((await app.changesets.get(cs.id)).status).toBe("published");
    expect((await app.values.current(site.id, "development"))[0]?.value).toBe(0);
    expect(await app.changesets.runDue(new Date(at.getTime() + 5000))).toEqual([]);
  });

  it("does not publish if the changeset was edited after scheduling", async () => {
    const { app, admin, site, def, cs } = await setup();
    await app.changesets.schedule(admin.id, cs.id, new Date(Date.now() + 120_000));
    await app.changesets.setItem(admin.id, cs.id, { siteId: site.id, definitionId: def.id, instanceType: "development", value: 5 });
    const after = await app.changesets.get(cs.id);
    expect(after.status).toBe("draft");
    expect(after.scheduledAt).toBeNull();
  });

  it("keeps the error when publication fails at run time", async () => {
    const { app, admin, cs } = await setup();
    const at = new Date(Date.now() + 120_000);
    await app.changesets.schedule(admin.id, cs.id, at);
    const r = await app.changesets.runDue(new Date(at.getTime() + 1000), async () => { throw new Error("backup failed"); });
    expect(r[0]).toMatchObject({ ok: false, error: "backup failed" });
    const after = await app.changesets.get(cs.id);
    expect(after.status).toBe("approved");
    expect(after.scheduledAt).toBeNull();
    expect(after.scheduleError).toBe("backup failed");
  });

  it("can be cancelled", async () => {
    const { app, admin, cs } = await setup();
    await app.changesets.schedule(admin.id, cs.id, new Date(Date.now() + 120_000));
    expect((await app.changesets.unschedule(admin.id, cs.id)).scheduledAt).toBeNull();
  });
});
