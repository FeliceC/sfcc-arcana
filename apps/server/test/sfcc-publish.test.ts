import { describe, it, expect } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeApp } from "./helpers";
import { ImportService } from "../src/import/import.service";
import { EnvironmentsService } from "../src/environments/environments.service";
import { SfccPublishService } from "../src/publish/sfcc-publish.service";
import { BackupService } from "../src/backup/backup.service";
import { exportZip } from "./sfcc-fixtures";
import { grants, roles, userRoles } from "../src/db/schema";

describe("sending a published changeset to SFCC", () => {
  it("reads before, writes each group, reads back to check, and keeps secrets out of the log", async () => {
    process.env.ARCANA_BACKUP_DIR = mkdtempSync(join(tmpdir(), "arcana-push-"));
    const app = await makeApp();
    const admin = await app.auth.setup("root@example.com", "Root", "root password long");
    await new ImportService(app.db, app.keyring, app.perms, app.audit, app.changesets).run(admin.id, exportZip(), { dryRun: false, baseline: true, secrets: ["Acme_API_Key"] });
    const defs = await app.db.query.preferenceDefinitions.findMany();
    const def = (a: string) => defs.find((d) => d.attributeId === a)!.id;
    const [site] = await app.db.query.sites.findMany();
    const cs = await app.changesets.create(admin.id, "More items, new key");
    await app.changesets.setItems(admin.id, cs.id, [
      { siteId: site!.id, definitionId: def("maxItems"), instanceType: "staging", value: 70 },
      { siteId: site!.id, definitionId: def("Acme_API_Key"), instanceType: "staging", value: "k-new" },
      { siteId: site!.id, definitionId: def("maxItems"), instanceType: "production", value: 80 },
    ]);
    await app.changesets.submit(admin.id, cs.id);
    // Production values need someone other than the author to approve.
    const approver = await app.auth.createUser(admin.id, "ap@example.com", "Approver", "approver password 1");
    const [role] = await app.db.insert(roles).values({ name: "approver" }).returning();
    await app.db.insert(grants).values({ roleId: role!.id, action: "approve" });
    await app.db.insert(userRoles).values({ userId: approver.id, roleId: role!.id });
    await app.changesets.review(approver.id, cs.id, "approved");

    const envs = new EnvironmentsService(app.db, app.keyring, app.audit);
    const { id: staging } = await envs.create(admin.id, { name: "Staging", shortCode: "kv7kzm78", organizationId: "f_ecom_zzxx_stg", clientId: "cid", clientSecret: "sec" });
    const { id: dev } = await envs.create(admin.id, { name: "Dev", shortCode: "kv7kzm78", organizationId: "f_ecom_zzxx_dev", clientId: "cid", clientSecret: "sec" });
    const { id: prod } = await envs.create(admin.id, { name: "Prod", shortCode: "kv7kzm78", organizationId: "f_ecom_zzxx_prd", clientId: "cid", clientSecret: "sec" });
    // A fake SFCC that stores what is written, per group and instance type.
    const held: Record<string, Record<string, unknown>> = {};
    const patches: { url: string; body: unknown }[] = [];
    envs.fetchImpl = (async (url: string | URL, init?: RequestInit) => {
      const u = String(url);
      if (u.includes("access_token")) return new Response(JSON.stringify({ access_token: "t", expires_in: 1800 }));
      const key = u.split("/site-preference-groups/")[1]!.split("?")[0]!;
      if (init?.method === "PATCH") {
        const body = JSON.parse(String(init.body));
        patches.push({ url: u, body });
        held[key] = { ...held[key], ...body };
        return new Response("{}");
      }
      return new Response(JSON.stringify({ c_maxItems: 50, c_Acme_API_Key: "k-old", ...held[key] }));
    }) as typeof fetch;
    const push = new SfccPublishService(app.db, app.keyring, app.changesets, envs, app.perms, app.audit, new BackupService(app.db, app.audit, app.keyring));

    await expect(push.push(admin.id, cs.id, staging)).rejects.toThrow(/published/);
    await app.changesets.publish(admin.id, cs.id);
    await expect(push.push(admin.id, cs.id, prod)).rejects.toThrow(/read-only/);

    const done = await push.push(admin.id, cs.id, staging);
    expect(done.status).toBe("succeeded");
    expect(patches.map((p) => p.url.split("/site-preference-groups/")[1])).toEqual(["Shop/staging?siteId=Acme", "Shop/production?siteId=Acme"]);
    expect(patches[0]!.body).toEqual({ c_maxItems: 70, c_Acme_API_Key: "k-new" });
    const log = done.log as { groups: { instanceType: string; before: Record<string, unknown>; verified: boolean }[] };
    expect(log.groups.find((g) => g.instanceType === "staging")).toMatchObject({ verified: true, before: { maxItems: 50, Acme_API_Key: "(set)" } });
    expect(JSON.stringify(done)).not.toContain("k-new");
    expect(JSON.stringify(done)).not.toContain("k-old");

    // A development connection gets nothing from this changeset.
    await expect(push.push(admin.id, cs.id, dev)).rejects.toThrow(/Nothing/);
    const listed = await push.list(admin.id, cs.id);
    expect(listed.publications).toHaveLength(1);
    expect(listed.targets.map((t) => t.name).sort()).toEqual(["Dev", "Staging"]);
    // The send log holds values read from SFCC: someone who can't see the site can't read it.
    const outsider = await app.auth.createUser(admin.id, "o@example.com", "Outsider", "outsider password 1");
    await expect(push.list(outsider.id, cs.id)).rejects.toThrow(/can't see/);
    await app.close();
  });
});
