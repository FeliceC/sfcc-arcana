import { describe, it, expect } from "vitest";
import { eq } from "drizzle-orm";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeApp } from "./helpers";
import { auditLog, environments as environmentsTable, preferenceDefinitions, sites } from "../src/db/schema";
import { EnvironmentsService } from "../src/environments/environments.service";
import { SfccPublishService } from "../src/publish/sfcc-publish.service";
import { BackupService } from "../src/backup/backup.service";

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

  it("then sends to the chosen connections, keeping what failed on each", async () => {
    process.env.ARCANA_BACKUP_DIR = mkdtempSync(join(tmpdir(), "arcana-schedule-"));
    const { app, admin, cs } = await setup();
    const environments = new EnvironmentsService(app.db, app.keyring, app.audit);
    const connection = (name: string, organizationId: string) =>
      environments.create(admin.id, { name, shortCode: "kv7kzm78", organizationId, clientId: "cid", clientSecret: "sec" });
    const dev = await connection("Dev", "f_ecom_zzxx_dev");
    const staging = await connection("Staging", "f_ecom_zzxx_stg");
    const unreachable = await connection("Dev 2", "f_ecom_zzyy_dev");
    const production = await connection("Prod", "f_ecom_zzxx_prd");
    const held: Record<string, Record<string, unknown>> = {};
    environments.fetchImpl = (async (url: string | URL, init?: RequestInit) => {
      const address = String(url);
      if (address.includes("access_token")) return new Response(JSON.stringify({ access_token: "t", expires_in: 1800 }));
      if (address.includes("zzyy")) return new Response("", { status: 503 });
      const key = address.split("/site-preference-groups/")[1]!.split("?")[0]!;
      if (init?.method === "PATCH") held[key] = { ...held[key], ...JSON.parse(String(init.body)) };
      return new Response(JSON.stringify(held[key] ?? {}));
    }) as typeof fetch;
    const sfccPublish = new SfccPublishService(app.db, app.keyring, app.changesets, environments, app.perms, app.audit, new BackupService(app.db, app.audit, app.keyring));

    const at = new Date(Date.now() + 120_000);
    await expect(app.changesets.schedule(admin.id, cs.id, at, [production.id])).rejects.toThrow(/can't be written/);
    await app.changesets.schedule(admin.id, cs.id, at, [dev.id, unreachable.id, staging.id]);
    await app.db.update(environmentsTable).set({ writable: false }).where(eq(environmentsTable.id, staging.id));
    const [run] = await app.changesets.runDue(new Date(at.getTime() + 1000), undefined,
      (id, actor, environmentIds) => sfccPublish.pushToEach(actor, id, environmentIds));
    // One connection that fails, and one that can't be written to any more, do not stop the others.
    expect(run).toMatchObject({ ok: true, pushes: [
      { environment: "Dev", ok: true }, { environment: "Dev 2", ok: false, error: expect.stringMatching(/not written/) },
      { environment: "Staging", ok: false, error: expect.stringMatching(/read-only/) },
    ] });
    expect(Object.values(held)).toContainEqual({ c_freeShippingThreshold: 0 });
    const after = await app.changesets.get(cs.id);
    expect(after.status).toBe("published");
    expect(after.pushErrors?.map((failure) => failure.environment)).toEqual(["Dev 2", "Staging"]);
    const actions = (await app.db.select().from(auditLog).where(eq(auditLog.target, cs.id))).map((entry) => entry.action);
    expect(actions).toEqual(expect.arrayContaining(["changeset.scheduled_published", "changeset.pushed", "changeset.push_failed", "changeset.scheduled_failed"]));
  });

  it("can be cancelled", async () => {
    const { app, admin, cs } = await setup();
    await app.changesets.schedule(admin.id, cs.id, new Date(Date.now() + 120_000));
    expect((await app.changesets.unschedule(admin.id, cs.id)).scheduledAt).toBeNull();
  });
});
