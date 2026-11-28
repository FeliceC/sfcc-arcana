import { describe, it, expect } from "vitest";
import { makeApp } from "./helpers";
import { ImportService } from "../src/import/import.service";
import { EnvironmentsService } from "../src/environments/environments.service";
import { DriftService } from "../src/drift/drift.service";
import { exportZip } from "./sfcc-fixtures";


describe("drift check", () => {
  it("compares SFCC with the current values, keeps secrets out of the report, and takes SFCC values into a changeset", async () => {
    const app = await makeApp();
    const admin = await app.auth.setup("root@example.com", "Root", "root password long");
    await new ImportService(app.db, app.keyring, app.perms, app.audit, app.changesets).run(admin.id,
      exportZip(), { dryRun: false, baseline: true, secrets: ["Acme_API_Key"] });
    const envs = new EnvironmentsService(app.db, app.keyring, app.audit);
    const { id: envId } = await envs.create(admin.id, { name: "Staging", shortCode: "kv7kzm78", organizationId: "f_ecom_zzxx_stg", clientId: "cid", clientSecret: "sec" });
    const urls: string[] = [];
    envs.fetchImpl = (async (url: string | URL) => {
      const u = String(url);
      urls.push(u);
      if (u.includes("access_token")) return new Response(JSON.stringify({ access_token: "t", expires_in: 1800 }));
      if (u.includes("/Other/")) return new Response("{}", { status: 404 });
      return new Response(JSON.stringify({ site: { id: "Acme" }, c_shopMode: "open", c_maxItems: 60, c_Acme_API_Key: "k-999", c_newThing: "y" }));
    }) as typeof fetch;
    const drift = new DriftService(app.db, app.keyring, envs, app.perms, app.audit, app.changesets);

    const r = await drift.run(admin.id, envId);
    expect(r.instanceType).toBe("staging");
    expect(urls.some((u) => u.includes("/site-preference-groups/Shop/staging?siteId=Acme&maskPasswords=true"))).toBe(true);
    const kinds = Object.fromEntries(r.items.map((i) => [i.attributeId ?? `${i.groupId}:${i.kind}`, i]));
    expect(kinds.maxItems).toMatchObject({ kind: "changed", app: 50, sfcc: 60 });
    expect(kinds.enableChat).toMatchObject({ kind: "missing_in_sfcc", app: true });
    expect(kinds.newThing).toMatchObject({ kind: "only_in_sfcc", definitionId: null, sfcc: "y" });
    expect(kinds.Acme_API_Key).toMatchObject({ kind: "changed" });
    expect(JSON.stringify(r)).not.toContain("k-123");
    expect(JSON.stringify(r)).not.toContain("k-999");
    expect(kinds["Other:read_failed"]).toMatchObject({ error: "404" });
    expect(kinds.shopMode).toBeUndefined();
    expect((await drift.overview(admin.id))[0]).toMatchObject({ differences: 4, failedReads: 1 });

    const adopted = await drift.adoptSfccValues(admin.id, r.id, [{ siteId: kinds.maxItems!.siteId, definitionId: kinds.maxItems!.definitionId! }]);
    expect(adopted.items).toBe(1);
    expect((await app.changesets.items(adopted.changesetId))[0]).toMatchObject({ instanceType: "staging", valuePlain: 60 });

    const reader = await app.auth.createUser(admin.id, "r@example.com", "R", "reader password long");
    await expect(drift.run(reader.id, envId)).rejects.toThrow(/publish/);
    // Without any role: not even the overview.
    await expect(drift.overview(reader.id)).rejects.toThrow(/read/);
    await expect(drift.latest(reader.id, envId)).rejects.toThrow(/read/);
    await app.close();
  });
});
