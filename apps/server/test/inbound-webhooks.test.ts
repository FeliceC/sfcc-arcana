import { describe, it, expect, beforeAll } from "vitest";
import { strToU8, zipSync } from "fflate";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeApp } from "./helpers";
import { exportZip, META, PREFS } from "./sfcc-fixtures";
import { InboundWebhooksService, InboundJob } from "../src/webhooks/inbound.service";
import { ArcanaTools } from "../src/mcp/tools";
import { DriftService } from "../src/drift/drift.service";
import { EnvironmentsService } from "../src/environments/environments.service";
import { LiveService } from "../src/live/live.service";
import { ImportService } from "../src/import/import.service";
import { BackupService } from "../src/backup/backup.service";
import { SfccPublishService } from "../src/publish/sfcc-publish.service";
import { approvalPolicies } from "../src/db/schema";

describe("incoming webhooks", () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let svc: InboundWebhooksService;
  let admin: string;
  let imports: ImportService;
  let environments: EnvironmentsService;

  beforeAll(async () => {
    process.env.ARCANA_BACKUP_DIR = mkdtempSync(join(tmpdir(), "arcana-hooks-"));
    app = await makeApp();
    admin = (await app.auth.setup("admin@example.com", "Admin", "correct horse battery")).id;
    environments = new EnvironmentsService(app.db, app.keyring, app.audit);
    const drift = new DriftService(app.db, app.keyring, environments, app.perms, app.audit, app.changesets);
    const live = new LiveService(app.auth, app.perms);
    const tools = new ArcanaTools(app.db, app.perms, app.values, app.changesets, drift, live, app.audit);
    imports = new ImportService(app.db, app.keyring, app.perms, app.audit, app.changesets);
    const backups = new BackupService(app.db, app.audit, app.keyring);
    const sfccPublish = new SfccPublishService(app.db, app.keyring, app.changesets, environments, app.perms, app.audit, backups);
    svc = new InboundWebhooksService(app.db, app.audit, app.perms, tools, imports, backups, drift, live, app.changesets, sfccPublish);
    await imports.run(admin, exportZip(), { dryRun: false, baseline: true });
  });

  it("runs its one action as its creator, behind a token that is shown once and stored as a hash", async () => {
    const { id, token } = await svc.create(admin, { name: "n8n sites", action: "list_sites" });
    expect(token).toMatch(/^arh_/);
    expect(JSON.stringify(await svc.list())).not.toContain(token);
    expect(await svc.call(token, { body: {}, query: {} })).toMatchObject([{ siteId: "Acme" }]);
    await expect(svc.call(token + "x", { body: {}, query: {} })).rejects.toThrow(/Not Found/);
    await svc.setEnabled(admin, id, false);
    await expect(svc.call(token, { body: {}, query: {} })).rejects.toThrow(/Not Found/);
  });

  it("proposes changes marked as coming from the webhook, and refuses bodies that don't fit the action", async () => {
    const { token } = await svc.create(admin, { name: "pricing flow", action: "create_changeset" });
    const cs = await svc.call(token, { body: { title: "From n8n" }, query: {} }) as { id: string };
    expect((await app.changesets.get(cs.id)).proposedVia).toBe("webhook:pricing flow");
    await expect(svc.call(token, { body: { title: 42 }, query: {} })).rejects.toThrow(/Invalid body/);
  });

  it("imports into a changeset but never creates sites, and analyses without writing", async () => {
    const analyze = await svc.create(admin, { name: "check", action: InboundJob.ImportAnalyze });
    const edited = zipSync({ "x/meta/m.xml": strToU8(META), "x/sites/Acme/preferences.xml": strToU8(PREFS.replace("open", "closed")) });
    expect(await svc.call(analyze.token, { body: Buffer.from(edited), query: {} })).toMatchObject({ dryRun: true, changesetId: null });
    const importer = await svc.create(admin, { name: "nightly", action: InboundJob.ImportToChangeset });
    const newSite = zipSync({ "x/meta/m.xml": strToU8(META), "x/sites/Other/preferences.xml": strToU8(PREFS) });
    await expect(svc.call(importer.token, { body: Buffer.from(newSite), query: {} })).rejects.toThrow(/create sites/);
    const other = await svc.create(admin, { name: "nightly 2", action: InboundJob.ImportToChangeset });
    const report = await svc.call(other.token, { body: Buffer.from(edited), query: {} }) as { changesetId: string };
    expect(report.changesetId).toBeTruthy();
  });

  it("publishes on a release signal only what was set to wait for that release on that connection", async () => {
    await app.db.insert(approvalPolicies).values({ requiredApprovals: 0 });
    const { id: connectionId } = await environments.create(admin, { name: "Staging", shortCode: "kv7kzm78", organizationId: "f_ecom_zzxx_stg", clientId: "cid", clientSecret: "sec" });
    environments.fetchImpl = (async (url: string | URL, init?: RequestInit) => {
      if (String(url).includes("access_token")) return new Response(JSON.stringify({ access_token: "t", expires_in: 1800 }));
      return new Response(init?.method === "PATCH" ? "{}" : JSON.stringify({ c_maxItems: 70 }));
    }) as typeof fetch;
    const [site] = await app.db.query.sites.findMany();
    const definition = (await app.db.query.preferenceDefinitions.findMany()).find((d) => d.attributeId === "maxItems")!;
    const cs = await app.changesets.create(admin, "Release 24.3");
    await app.changesets.setItem(admin, cs.id, { siteId: site!.id, definitionId: definition.id, instanceType: "staging", value: 70 });
    await app.changesets.submit(admin, cs.id);
    await app.changesets.waitForRelease(admin, cs.id, "v24.3.0", connectionId);

    const { token } = await svc.create(admin, { name: "pipeline", action: InboundJob.ReleaseDeployed });
    await expect(svc.call(token, { body: { tag: "v24.3.0", environment: "Nowhere" }, query: {} })).rejects.toThrow(/No SFCC connection/);
    await expect(svc.call(token, { body: { tag: "v24 3" }, query: {} })).rejects.toThrow();
    expect(await svc.call(token, { body: { tag: "v24.3.0", environment: "Staging" }, query: {} })).toEqual({
      tag: "v24.3.0", environment: "Staging", changesets: [{ id: cs.id, ok: true, pushes: [{ environment: "Staging", ok: true }] }],
    });
    expect((await app.changesets.get(cs.id)).status).toBe("published");
    expect(await svc.call(token, { body: { tag: "v24.3.0", environment: "Staging" }, query: {} })).toMatchObject({ changesets: [] });
  });

  it("limits heavy actions and refuses unknown ones", async () => {
    // Publishing on demand stays out of reach: only a release someone set a changeset to wait for publishes it.
    await expect(svc.create(admin, { name: "x", action: "publish_changeset" })).rejects.toThrow(/Unknown action/);
    const backup = await svc.create(admin, { name: "backup", action: InboundJob.BackupCreate });
    await svc.call(backup.token, { body: {}, query: {} });
    await expect(svc.call(backup.token, { body: {}, query: {} })).rejects.toThrow(/at most every 10 minutes/);
  });
});
