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

describe("incoming webhooks", () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let svc: InboundWebhooksService;
  let admin: string;
  let imports: ImportService;

  beforeAll(async () => {
    process.env.ARCANA_BACKUP_DIR = mkdtempSync(join(tmpdir(), "arcana-hooks-"));
    app = await makeApp();
    admin = (await app.auth.setup("admin@example.com", "Admin", "correct horse battery")).id;
    const drift = new DriftService(app.db, app.keyring, new EnvironmentsService(app.db, app.keyring, app.audit), app.perms, app.audit, app.changesets);
    const live = new LiveService(app.auth, app.perms);
    const tools = new ArcanaTools(app.db, app.perms, app.values, app.changesets, drift, live, app.audit);
    imports = new ImportService(app.db, app.keyring, app.perms, app.audit, app.changesets);
    svc = new InboundWebhooksService(app.db, app.audit, app.perms, tools, imports, new BackupService(app.db, app.audit, app.keyring), drift, live);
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

  it("limits heavy actions and refuses unknown ones", async () => {
    await expect(svc.create(admin, { name: "x", action: "publish_changeset" })).rejects.toThrow(/Unknown action/);
    const backup = await svc.create(admin, { name: "backup", action: InboundJob.BackupCreate });
    await svc.call(backup.token, { body: {}, query: {} });
    await expect(svc.call(backup.token, { body: {}, query: {} })).rejects.toThrow(/at most every 10 minutes/);
  });
});
