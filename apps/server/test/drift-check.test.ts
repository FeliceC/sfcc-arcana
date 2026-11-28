import { describe, it, expect } from "vitest";
import { strToU8, zipSync } from "fflate";
import { makeApp } from "./helpers";
import { ImportService } from "../src/import/import.service";
import { EnvironmentsService } from "../src/environments/environments.service";
import { DriftService } from "../src/drift/drift.service";

const META = `<?xml version="1.0" encoding="UTF-8"?>
<metadata xmlns="http://www.demandware.com/xml/impex/metadata/2006-10-31">
  <type-extension type-id="SitePreferences">
    <custom-attribute-definitions>
      <attribute-definition attribute-id="shopMode"><type>string</type></attribute-definition>
      <attribute-definition attribute-id="maxItems"><type>int</type></attribute-definition>
      <attribute-definition attribute-id="enableChat"><type>boolean</type></attribute-definition>
      <attribute-definition attribute-id="Acme_API_Key"><type>string</type></attribute-definition>
      <attribute-definition attribute-id="label"><type>string</type></attribute-definition>
    </custom-attribute-definitions>
    <group-definitions>
      <attribute-group group-id="Shop"><attribute attribute-id="shopMode"/><attribute attribute-id="maxItems"/><attribute attribute-id="enableChat"/><attribute attribute-id="Acme_API_Key"/></attribute-group>
      <attribute-group group-id="Other"><attribute attribute-id="label"/></attribute-group>
    </group-definitions>
  </type-extension>
</metadata>`;
const PREFS = `<?xml version="1.0" encoding="UTF-8"?>
<preferences xmlns="http://www.demandware.com/xml/impex/preferences/2007-03-31"><custom-preferences><staging>
  <preference preference-id="shopMode">open</preference><preference preference-id="maxItems">50</preference>
  <preference preference-id="enableChat">true</preference><preference preference-id="Acme_API_Key">k-123</preference>
  <preference preference-id="label">x</preference>
</staging></custom-preferences></preferences>`;

describe("drift check", () => {
  it("compares SFCC with the current values, keeps secrets out of the report, and takes SFCC values into a changeset", async () => {
    const app = await makeApp();
    const admin = await app.auth.setup("root@example.com", "Root", "root password long");
    await new ImportService(app.db, app.keyring, app.perms, app.audit, app.changesets).run(admin.id,
      zipSync({ "x/meta/m.xml": strToU8(META), "x/sites/Acme/preferences.xml": strToU8(PREFS) }), { dryRun: false, baseline: true, secrets: ["Acme_API_Key"] });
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
    expect((await drift.overview())[0]).toMatchObject({ differences: 4, failedReads: 1 });

    const adopted = await drift.adoptSfccValues(admin.id, r.id, [{ siteId: kinds.maxItems!.siteId, definitionId: kinds.maxItems!.definitionId! }]);
    expect(adopted.items).toBe(1);
    expect((await app.changesets.items(adopted.changesetId))[0]).toMatchObject({ instanceType: "staging", valuePlain: 60 });

    const reader = await app.auth.createUser(admin.id, "r@example.com", "R", "reader password long");
    await expect(drift.run(reader.id, envId)).rejects.toThrow(/publish/);
    expect((await drift.latest(reader.id, envId))!.items).toEqual([]);
    await app.close();
  });
});
