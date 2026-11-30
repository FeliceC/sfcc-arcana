import { describe, it, expect } from "vitest";
import { and, eq } from "drizzle-orm";
import { makeApp } from "./helpers";
import { ImportService } from "../src/import/import.service";
import { EnvironmentsService } from "../src/environments/environments.service";
import { DriftService } from "../src/drift/drift.service";
import { WebhooksService } from "../src/webhooks/webhooks.service";
import { auditLog, driftReports, environments, webhookDeliveries } from "../src/db/schema";
import { exportZip } from "./sfcc-fixtures";

const DAY = 86_400_000;

async function setup({ withCatalog = true, sfccRefuses = false } = {}) {
  const app = await makeApp();
  const admin = await app.auth.setup("root@example.com", "Root", "root password long");
  if (withCatalog) {
    await new ImportService(app.db, app.keyring, app.perms, app.audit, app.changesets).run(admin.id,
      exportZip(), { dryRun: false, baseline: true, secrets: ["Acme_API_Key"] });
  }
  const envs = new EnvironmentsService(app.db, app.keyring, app.audit);
  envs.fetchImpl = (async (url: string | URL) => {
    if (sfccRefuses) return new Response("{}", { status: 401 });
    if (String(url).includes("access_token")) return new Response(JSON.stringify({ access_token: "t", expires_in: 1800 }));
    return new Response(JSON.stringify({ site: { id: "Acme" }, c_shopMode: "open", c_maxItems: 60, c_Acme_API_Key: "k-999" }));
  }) as typeof fetch;
  const { id: stagingId } = await envs.create(admin.id, { name: "Staging", shortCode: "kv7kzm78", organizationId: "f_ecom_zzxx_stg", clientId: "cid", clientSecret: "sec" });
  const { id: brokenId } = await envs.create(admin.id, { name: "Broken", shortCode: "kv7kzm78", organizationId: "f_ecom_zzxx_dev", clientId: "cid", clientSecret: "sec" });
  // A connection that lost its client id cannot even build a client: the check throws instead of reporting reads.
  await app.db.update(environments).set({ clientId: null }).where(eq(environments.id, brokenId));
  const makeDrift = () => new DriftService(app.db, app.keyring, envs, app.perms, app.audit, app.changesets);
  return { app, admin, stagingId, brokenId, drift: makeDrift(), makeDrift };
}

const auditOf = (app: Awaited<ReturnType<typeof makeApp>>, action: string) => app.db.select().from(auditLog).where(eq(auditLog.action, action));

describe("scheduled drift check", () => {
  it("is off by default and never reads SFCC", async () => {
    const { app, drift } = await setup();
    expect(await drift.schedule()).toMatchObject({ enabled: false });
    expect(await drift.next()).toBeNull();
    expect(await drift.runScheduled(new Date(Date.now() + 30 * DAY))).toBeNull();
    expect(await app.db.select().from(driftReports)).toEqual([]);
    await app.close();
  });

  it("runs once when due, not twice in the same day even after a restart, and again the next day", async () => {
    const { app, admin, drift, makeDrift } = await setup();
    await expect(drift.setSchedule(admin.id, { enabled: true, at: "25:00" })).rejects.toThrow(/HH:MM/);
    await drift.setSchedule(admin.id, { enabled: true, at: "06:00" });
    const due = (await drift.next())!;
    expect(due.toISOString()).toMatch(/T06:00:00/);
    expect(await drift.runScheduled(new Date(due.getTime() - 1000))).toBeNull();
    expect(await drift.runScheduled(new Date(due.getTime() + 1000))).toHaveLength(2);
    expect(await drift.runScheduled(new Date(due.getTime() + 2000))).toBeNull();
    expect(await makeDrift().runScheduled(new Date(due.getTime() + 60_000))).toBeNull();
    expect(await makeDrift().runScheduled(new Date(due.getTime() + DAY + 1000))).toHaveLength(2);
    expect(await app.db.select().from(driftReports)).toHaveLength(2);
    await app.close();
  });

  it("records a failing connection and still checks the others, as the system", async () => {
    const { app, admin, drift, stagingId, brokenId } = await setup();
    await drift.setSchedule(admin.id, { enabled: true, at: "06:00" });
    const due = (await drift.next())!;
    const results = (await drift.runScheduled(new Date(due.getTime() + 1000)))!;
    expect(results.find((r) => r.environmentId === brokenId)).toMatchObject({ error: "400", reportId: null, differences: null });
    const staging = results.find((r) => r.environmentId === stagingId)!;
    expect(staging.error).toBeNull();
    expect(staging.differences).toBeGreaterThan(0);
    expect(await auditOf(app, "drift.check_failed")).toMatchObject([{ actorId: null, target: brokenId, details: { trigger: "scheduled", error: "400" } }]);
    expect(await auditOf(app, "drift.checked")).toMatchObject([{ actorId: null, target: stagingId, details: { trigger: "scheduled" } }]);
    const overview = await drift.overview(admin.id);
    expect(overview.find((o) => o.environmentId === stagingId)?.scheduled).toMatchObject({ reportId: staging.reportId, differences: staging.differences });
    await app.close();
  });

  it("alerts with drift.detected when SFCC differs, with counts and no values in the webhook payload", async () => {
    const { app, admin, drift, stagingId } = await setup();
    const { id: endpointId } = await new WebhooksService(app.db, app.keyring, app.audit)
      .create(admin.id, { name: "Slack", url: "https://hooks.example.com/drift", events: ["drift.detected"] });
    await drift.setSchedule(admin.id, { enabled: true, at: "06:00" });
    await drift.runScheduled(new Date((await drift.next())!.getTime() + 1000));
    const detected = await auditOf(app, "drift.detected");
    expect(detected).toMatchObject([{ actorId: null, target: stagingId, details: { environmentId: stagingId, environment: "Staging", trigger: "scheduled" } }]);
    const [delivery] = await app.db.select().from(webhookDeliveries).where(and(eq(webhookDeliveries.endpointId, endpointId), eq(webhookDeliveries.event, "drift.detected")));
    const payload = delivery!.payload as { actor: unknown; data: Record<string, unknown> };
    expect(payload.actor).toBeNull();
    expect(Object.keys(payload.data).sort()).toEqual(["counts", "differences", "environment", "environmentId", "reportId", "trigger"]);
    expect(payload.data.counts).toMatchObject({ changed: expect.any(Number) });
    const sent = JSON.stringify(payload);
    for (const value of ["k-999", "k-123", "\"sfcc\"", "\"app\"", "maxItems"]) expect(sent).not.toContain(value);
    await app.close();
  });

  it("reports a connection SFCC refuses as not readable, not as in sync, and forgets results when turned off", async () => {
    const { app, admin, drift, stagingId } = await setup({ sfccRefuses: true });
    await drift.setSchedule(admin.id, { enabled: true, at: "06:00" });
    const results = (await drift.runScheduled(new Date((await drift.next())!.getTime() + 1000)))!;
    expect(results.find((r) => r.environmentId === stagingId)).toMatchObject({ error: null, differences: 0 });
    expect(results.find((r) => r.environmentId === stagingId)!.failedReads).toBeGreaterThan(0);
    expect(await auditOf(app, "drift.detected")).toEqual([]);
    await drift.setSchedule(admin.id, { enabled: false, at: "06:00" });
    expect(await drift.scheduledState()).toBeNull();
    expect((await drift.overview(admin.id)).every((o) => o.scheduled === null)).toBe(true);
    await app.close();
  });

  it("does not emit drift.detected when SFCC holds the same values", async () => {
    const { app, admin, drift, stagingId } = await setup({ withCatalog: false });
    await drift.run(admin.id, stagingId);
    expect(await auditOf(app, "drift.checked")).toHaveLength(1);
    expect(await auditOf(app, "drift.detected")).toEqual([]);
    await app.close();
  });
});
