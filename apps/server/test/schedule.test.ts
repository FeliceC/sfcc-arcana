import { describe, it, expect } from "vitest";
import { eq } from "drizzle-orm";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeApp } from "./helpers";
import { approvalPolicies, auditLog, environments as environmentsTable, grants, preferenceDefinitions, roles, sites, userRoles } from "../src/db/schema";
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

/** SFCC connections behind a fake SFCC that keeps what is written; organizations named zzyy never answer. */
function fakeSfcc(app: Awaited<ReturnType<typeof makeApp>>, adminId: string) {
  process.env.ARCANA_BACKUP_DIR = mkdtempSync(join(tmpdir(), "arcana-schedule-"));
  const environments = new EnvironmentsService(app.db, app.keyring, app.audit);
  const held: Record<string, Record<string, unknown>> = {};
  environments.fetchImpl = (async (url: string | URL, init?: RequestInit) => {
    const address = String(url);
    if (address.includes("access_token")) return new Response(JSON.stringify({ access_token: "t", expires_in: 1800 }));
    if (address.includes("zzyy")) return new Response("", { status: 503 });
    const key = address.split("/site-preference-groups/")[1]!.split("?")[0]!;
    if (init?.method === "PATCH") held[key] = { ...held[key], ...JSON.parse(String(init.body)) };
    return new Response(JSON.stringify(held[key] ?? {}));
  }) as typeof fetch;
  return {
    held,
    connection: (name: string, organizationId: string) =>
      environments.create(adminId, { name, shortCode: "kv7kzm78", organizationId, clientId: "cid", clientSecret: "sec" }),
    sfccPublish: new SfccPublishService(app.db, app.keyring, app.changesets, environments, app.perms, app.audit, new BackupService(app.db, app.audit, app.keyring)),
  };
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
    const { app, admin, cs } = await setup();
    const { connection, held, sfccPublish } = fakeSfcc(app, admin.id);
    const dev = await connection("Dev", "f_ecom_zzxx_dev");
    const staging = await connection("Staging", "f_ecom_zzxx_stg");
    const unreachable = await connection("Dev 2", "f_ecom_zzyy_dev");
    const production = await connection("Prod", "f_ecom_zzxx_prd");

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

describe("waiting for a release", () => {
  it("publishes and sends only on its tag and connection, once", async () => {
    const { app, admin, cs } = await setup();
    const { connection, held, sfccPublish } = fakeSfcc(app, admin.id);
    const dev = await connection("Dev", "f_ecom_zzxx_dev");
    const staging = await connection("Staging", "f_ecom_zzxx_stg");
    const send = (id: string, actor: string, environmentIds: string[]) => sfccPublish.pushToEach(actor, id, environmentIds);
    await expect(app.changesets.waitForRelease(admin.id, cs.id, "v24.3.0", (await connection("Prod", "f_ecom_zzxx_prd")).id)).rejects.toThrow(/can't be written/);
    await app.changesets.waitForRelease(admin.id, cs.id, "v24.3.0", dev.id);
    expect(await app.changesets.runDue(new Date(Date.now() + 86_400_000))).toEqual([]);
    expect(await app.changesets.publishReleased("v24.3.1", dev.id, undefined, send)).toEqual([]);
    expect(await app.changesets.publishReleased("v24.3.0", staging.id, undefined, send)).toEqual([]);
    expect(await app.changesets.publishReleased("v24.3.0", dev.id, undefined, send)).toEqual([{ id: cs.id, ok: true, pushes: [{ environment: "Dev", ok: true }] }]);
    expect((await app.changesets.get(cs.id)).status).toBe("published");
    expect(Object.values(held)).toContainEqual({ c_freeShippingThreshold: 0 });
    expect(await app.changesets.publishReleased("v24.3.0", dev.id, undefined, send)).toEqual([]);
  });

  it("publishes in approval order", async () => {
    const { app, admin, site, def } = await setup();
    const { connection } = fakeSfcc(app, admin.id);
    const dev = await connection("Dev", "f_ecom_zzxx_dev");
    await app.db.insert(approvalPolicies).values({ requiredApprovals: 1 });
    const approver = await app.auth.createUser(admin.id, "ap@example.com", "Approver", "approver password 1");
    const [role] = await app.db.insert(roles).values({ name: "approver" }).returning();
    await app.db.insert(grants).values({ roleId: role!.id, action: "approve" });
    await app.db.insert(userRoles).values({ userId: approver.id, roleId: role!.id });
    const waitingChangeset = async (title: string, instanceType: "development" | "sandbox") => {
      const created = await app.changesets.create(admin.id, title);
      await app.changesets.setItem(admin.id, created.id, { siteId: site.id, definitionId: def.id, instanceType, value: 1 });
      await app.changesets.submit(admin.id, created.id);
      return created;
    };
    const first = await waitingChangeset("Created first", "development");
    const second = await waitingChangeset("Created second", "sandbox");
    await app.changesets.review(approver.id, second.id, "approved");
    await app.changesets.review(approver.id, first.id, "approved");
    await app.changesets.waitForRelease(admin.id, first.id, "v3", dev.id);
    await app.changesets.waitForRelease(admin.id, second.id, "v3", dev.id);
    expect((await app.changesets.publishReleased("v3", dev.id)).map((run) => run.id)).toEqual([second.id, first.id]);
  });

  it("refuses a second changeset waiting for the same release that changes the same value", async () => {
    const { app, admin, site, def, cs } = await setup();
    const { connection } = fakeSfcc(app, admin.id);
    const dev = await connection("Dev", "f_ecom_zzxx_dev");
    const staging = await connection("Staging", "f_ecom_zzxx_stg");
    await app.changesets.waitForRelease(admin.id, cs.id, "v24.3.0", dev.id);
    const second = await app.changesets.create(admin.id, "Cyber Monday");
    await app.changesets.setItem(admin.id, second.id, { siteId: site.id, definitionId: def.id, instanceType: "development", value: 10 });
    await app.changesets.submit(admin.id, second.id);
    await expect(app.changesets.waitForRelease(admin.id, second.id, "v24.3.0", dev.id)).rejects.toThrow(/"Black Friday" already waits for v24.3.0/);
    expect((await app.changesets.waitForRelease(admin.id, second.id, "v24.3.0", staging.id)).releaseTag).toBe("v24.3.0");
  });

  it("stops waiting when published by hand, so the release no longer blocks or fails", async () => {
    const { app, admin, site, def, cs } = await setup();
    const { connection } = fakeSfcc(app, admin.id);
    const dev = await connection("Dev", "f_ecom_zzxx_dev");
    await app.changesets.waitForRelease(admin.id, cs.id, "v5", dev.id);
    expect(await app.changesets.publish(admin.id, cs.id)).toMatchObject({ status: "published", releaseTag: null, scheduledAt: null });
    const second = await app.changesets.create(admin.id, "Cyber Monday");
    await app.changesets.setItem(admin.id, second.id, { siteId: site.id, definitionId: def.id, instanceType: "development", value: 10 });
    await app.changesets.submit(admin.id, second.id);
    await app.changesets.waitForRelease(admin.id, second.id, "v5", dev.id);
    expect((await app.changesets.publishReleased("v5", dev.id)).map((run) => run.id)).toEqual([second.id]);
  });

  it("stops waiting when edited, and does not publish once the permission is gone", async () => {
    const { app, admin, site, def, cs } = await setup();
    const { connection } = fakeSfcc(app, admin.id);
    const dev = await connection("Dev", "f_ecom_zzxx_dev");
    await app.changesets.waitForRelease(admin.id, cs.id, "v1", dev.id);
    await app.changesets.setItem(admin.id, cs.id, { siteId: site.id, definitionId: def.id, instanceType: "development", value: 5 });
    expect(await app.changesets.get(cs.id)).toMatchObject({ status: "draft", releaseTag: null, pushEnvironmentIds: [] });

    await app.changesets.submit(admin.id, cs.id);
    const publisher = await app.auth.createUser(admin.id, "pub@example.com", "Publisher", "publisher password 1");
    const [role] = await app.db.insert(roles).values({ name: "publisher" }).returning();
    await app.db.insert(grants).values({ roleId: role!.id, action: "publish" });
    await app.db.insert(userRoles).values({ userId: publisher.id, roleId: role!.id });
    await app.changesets.waitForRelease(publisher.id, cs.id, "v2", dev.id);
    await app.db.delete(userRoles).where(eq(userRoles.userId, publisher.id));
    const [run] = await app.changesets.publishReleased("v2", dev.id);
    expect(run).toMatchObject({ ok: false, error: expect.stringMatching(/Publish permission/) });
    expect(await app.changesets.get(cs.id)).toMatchObject({ status: "approved", releaseTag: null, scheduleError: expect.stringMatching(/Publish permission/) });
  });
});
