import { describe, it, expect, beforeAll } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strToU8, unzipSync, zipSync } from "fflate";
import { eq } from "drizzle-orm";
import { makeApp } from "./helpers";
import { BackupService } from "../src/backup/backup.service";
import { ImportService } from "../src/import/import.service";
import { SitesService } from "../src/sites/sites.service";
import { coerce, parseUpload, ImportFormatError } from "../src/import/parse";
import { changesetItems, grants, preferenceValueVersions, roles, sites, userRoles } from "../src/db/schema";

const PREFS = (body: string) => `<?xml version="1.0" encoding="UTF-8"?>
<preferences xmlns="http://www.demandware.com/xml/impex/preferences/2007-03-31">
  <custom-preferences>${body}</custom-preferences>
</preferences>`;

const META = `<?xml version="1.0" encoding="UTF-8"?>
<metadata xmlns="http://www.demandware.com/xml/impex/metadata/2006-10-31">
  <type-extension type-id="SitePreferences">
    <custom-attribute-definitions>
      <attribute-definition attribute-id="newsletterOptInText">
        <type>string</type><localizable-flag>false</localizable-flag>
      </attribute-definition>
      <attribute-definition attribute-id="freeShippingThreshold"><type>double</type></attribute-definition>
    </custom-attribute-definitions>
    <group-definitions>
      <attribute-group group-id="Marketing"><attribute attribute-id="newsletterOptInText"/></attribute-group>
    </group-definitions>
  </type-extension>
  <type-extension type-id="Product"><custom-attribute-definitions/></type-extension>
</metadata>`;

function exportZip() {
  return zipSync({
    "site_export/sites/RefArch/preferences.xml": strToU8(PREFS(`
      <all-instances><preference preference-id="enableApplePay">true</preference></all-instances>
      <development>
        <preference preference-id="freeShippingThreshold">49.90</preference>
        <preference preference-id="searchResultsPerPage">lots</preference>
        <preference preference-id="paymentGatewayApiKey">sk_live_from_file</preference>
      </development>
      <production><preference preference-id="unknownPref">x</preference></production>`)),
    "site_export/sites/NewSite/preferences.xml": strToU8(PREFS(`
      <staging><preference preference-id="newsletterOptInText">Iscriviti</preference></staging>`)),
    "site_export/sites/NewSite/site.xml": strToU8(`<site xmlns="x" site-id="NewSite"><name xml:lang="x-default">New Site</name></site>`),
    "site_export/meta/system-objecttype-extensions.xml": strToU8(META),
    "site_export/catalogs/storefront/catalog.xml": strToU8("<catalog/>"),
    "site_export/sites/RefArch/library/library.xml": strToU8("<library/>"),
  });
}

describe("import parsing", () => {
  it("reads sites, values and SitePreferences definitions, lists the rest as skipped", () => {
    const p = parseUpload(exportZip());
    expect(p.sites.map((s) => s.sfccSiteId)).toEqual(["NewSite", "RefArch"]);
    expect(p.sites[0]!.name).toBe("New Site");
    const ref = p.sites[1]!;
    // all-instances lands on each instance type
    expect(ref.values.filter((v) => v.attributeId === "enableApplePay").map((v) => v.instanceType).sort())
      .toEqual(["development", "production", "staging"]);
    expect(p.definitions.find((d) => d.attributeId === "newsletterOptInText")?.groupId).toBe("Marketing");
    expect(p.skipped).toEqual(["site_export/catalogs/storefront/catalog.xml", "site_export/sites/RefArch/library/library.xml"]);
  });

  it("refuses DOCTYPE, non-preferences XML and a lone XML without a site", () => {
    expect(() => parseUpload(strToU8(PREFS("")))).toThrow(ImportFormatError);
    expect(() => parseUpload(strToU8(`<!DOCTYPE x [<!ENTITY a "b">]><preferences/>`), "RefArch")).toThrow(/DOCTYPE/);
    expect(() => parseUpload(strToU8(`<catalog/>`), "RefArch")).toThrow(/root element/);
  });

  it("coerces by type", () => {
    expect(coerce("true", "boolean", null)).toEqual({ value: true });
    expect(coerce("49.90", "double", null)).toEqual({ value: 49.9 });
    expect("error" in coerce("lots", "int", null)).toBe(true);
    expect(coerce("IT\nDE", "set_of_string", null)).toEqual({ value: ["IT", "DE"] });
    expect("error" in coerce("x", "enum_of_string", ["a", "b"])).toBe(true);
  });
});

describe("import and sites", () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let admin: string; let editor: string;
  let imp: ImportService; let sitesSvc: SitesService;
  beforeAll(async () => {
    process.env.ARCANA_BACKUP_DIR = mkdtempSync(join(tmpdir(), "arcana-imp-"));
    app = await makeApp();
    await app.demo.seed();
    admin = (await app.auth.setup("admin@example.com", "Admin", "correct horse battery")).id;
    editor = (await app.auth.createUser(admin, "ed@example.com", "Editor", "editor password 1")).id;
    const [role] = await app.db.insert(roles).values({ name: "editors" }).returning();
    await app.db.insert(userRoles).values({ userId: editor, roleId: role!.id });
    await app.db.insert(grants).values([{ roleId: role!.id, action: "edit", instanceType: "development" }]);
    imp = new ImportService(app.db, app.keyring, app.perms, app.audit, app.changesets);
    sitesSvc = new SitesService(app.db, app.perms, app.audit, new BackupService(app.db, app.audit, app.keyring));
  });

  it("a dry run reports without writing anything", async () => {
    const r = await imp.run(admin, exportZip(), { dryRun: true });
    expect(r.sitesNew).toEqual(["NewSite"]);
    expect(r.definitionsNew).toEqual(["newsletterOptInText"]);
    expect(r.unknown).toEqual([{ site: "RefArch", attributeId: "unknownPref" }]);
    expect(r.invalid.map((i) => i.attributeId)).toEqual(["searchResultsPerPage"]);
    expect(r.changes.find((c) => c.attributeId === "paymentGatewayApiKey")?.to).toBe("••••••••");
    expect(r.changesetId).toBeNull();
    expect(await app.db.select().from(sites).where(eq(sites.sfccSiteId, "NewSite"))).toHaveLength(0);
  });

  it("someone without manage_sites cannot create sites through an import", async () => {
    await expect(imp.run(editor, exportZip(), { dryRun: true })).rejects.toThrow(/manage sites/);
  });

  it("an import creates sites and one draft changeset, never current values", async () => {
    const r = await imp.run(admin, exportZip(), { dryRun: false, fileName: "export.zip" });
    expect(r.changesetId).toBeTruthy();
    const cs = await app.changesets.get(r.changesetId!);
    expect(cs.status).toBe("draft");
    const items = await app.changesets.items(r.changesetId!);
    expect(items.length).toBe(r.changes.length);
    const secret = items.find((i) => i.valueSecretId);
    expect(secret?.valuePlain).toBeNull(); // encrypted, never stored in clear
    expect(await app.db.select().from(preferenceValueVersions)).toHaveLength(0);
    const [ns] = await app.db.select().from(sites).where(eq(sites.sfccSiteId, "NewSite"));
    expect(ns?.name).toBe("New Site");
    // A second run sees the sites and the definition as existing.
    const again = await imp.run(admin, exportZip(), { dryRun: true });
    expect(again.sitesNew).toEqual([]);
    expect(again.definitionsNew).toEqual([]);
  });

  it("deleting a site needs manage_sites, the typed id, and takes a backup first", async () => {
    const [ns] = await app.db.select().from(sites).where(eq(sites.sfccSiteId, "NewSite"));
    await expect(sitesSvc.delete(editor, ns!.id, "NewSite")).rejects.toThrow(/manage sites/);
    await expect(sitesSvc.delete(admin, ns!.id, "newsite")).rejects.toThrow(/exactly/);
    const r = await sitesSvc.delete(admin, ns!.id, "NewSite");
    expect(r.backupId).toBeTruthy();
    expect(r.pendingItems).toBe(1);
    expect(await app.db.select().from(sites).where(eq(sites.id, ns!.id))).toHaveLength(0);
    expect(await app.db.select().from(changesetItems).where(eq(changesetItems.siteId, ns!.id))).toHaveLength(0);
  });
});

describe("import report: counts per site and what is not loaded", () => {
  it("every value read is accounted for, and every drop has a reason", async () => {
    const app = await makeApp();
    await app.demo.seed();
    const admin = await app.auth.setup("root@example.com", "Root", "root password long");
    const svc = new ImportService(app.db, app.keyring, app.perms, app.audit, app.changesets);
    const zip = zipSync({
      "x/sites/Shop/preferences.xml": strToU8(`<?xml version="1.0" encoding="UTF-8"?>
<preferences xmlns="http://www.demandware.com/xml/impex/preferences/2007-03-31">
  <standard-preferences><all-instances>
    <preference preference-id="SiteCurrency">EUR</preference><preference preference-id="SiteTimezone">UTC</preference>
  </all-instances></standard-preferences>
  <custom-preferences>
    <all-instances><preference preference-id="enableApplePay">true</preference></all-instances>
    <development><preference preference-id="freeShippingThreshold">abc</preference><preference>no id</preference></development>
    <production><preference preference-id="unknownPref">x</preference></production>
    <sandbox><preference preference-id="enableApplePay">false</preference></sandbox>
    <foo><preference preference-id="enableApplePay">false</preference></foo>
  </custom-preferences>
</preferences>`),
      "x/meta/system-objecttype-extensions.xml": strToU8(META),
      "x/catalogs/a/one.xml": strToU8("<catalog/>"),
      "x/catalogs/b/two.xml": strToU8("<catalog/>"),
      "x/version.txt": strToU8("1"),
    });
    const r = await svc.run(admin.id, zip, { dryRun: true, baseline: true });

    const shop = r.perSite.find((s) => s.site === "Shop")!;
    expect(shop).toMatchObject({ isNew: true, values: 5, byInstance: { development: 2, staging: 1, production: 2 }, baselined: 3, invalid: 1, unknown: 1, unchanged: 0 });
    expect(shop.baselined + shop.toChangeset + shop.notAllowed + shop.unchanged + shop.unknown + shop.invalid).toBe(shop.values);

    expect(r.definitions).toMatchObject({ inFile: 2, withoutValues: 1 });
    expect(r.definitions.new + r.definitions.existing).toBe(r.definitions.inFile);

    const reason = (k: string) => r.notLoaded.find((n) => n.reason === k);
    expect(reason("standard_preferences")).toEqual({ reason: "standard_preferences", count: 2, items: [{ name: "Shop", count: 2 }] });
    expect(reason("sandbox_values")?.count).toBe(1);
    expect(reason("preference_without_id")?.count).toBe(1);
    expect(reason("unrecognised_block")?.items).toEqual([{ name: "Shop: <foo>", count: 1 }]);
    expect(reason("other_object_types")?.items).toEqual([{ name: "Product", count: 1 }]);
    expect(reason("file_not_read")?.items).toEqual([{ name: "x/catalogs/", count: 2 }, { name: "x/version.txt", count: 1 }]);
    expect(reason("unknown_preference")?.items).toEqual([{ name: "unknownPref", count: 1 }]);
    expect(reason("invalid_value")?.count).toBe(1);
    await app.close();
  });
});

describe("baseline import, metadata only, secret suggestions", () => {
  const META2 = `<?xml version="1.0" encoding="UTF-8"?>
<metadata xmlns="http://www.demandware.com/xml/impex/metadata/2006-10-31">
  <type-extension type-id="SitePreferences">
    <custom-attribute-definitions>
      <attribute-definition attribute-id="shopMode"><type>string</type></attribute-definition>
      <attribute-definition attribute-id="Acme_API_Key"><type>string</type></attribute-definition>
    </custom-attribute-definitions>
    <group-definitions><attribute-group group-id="Shop"><attribute attribute-id="shopMode"/><attribute attribute-id="Acme_API_Key"/></attribute-group></group-definitions>
  </type-extension>
</metadata>`;
  const values = (mode: string) => zipSync({
    "x/sites/Acme/preferences.xml": strToU8(PREFS(`<production>
      <preference preference-id="shopMode">${mode}</preference>
      <preference preference-id="Acme_API_Key">k-123</preference></production>`)),
  });

  it("masks the value of a suggested secret in the preview, ticked or not", async () => {
    const app = await makeApp();
    const admin = await app.auth.setup("root@example.com", "Root", "root password long");
    const svc = new ImportService(app.db, app.keyring, app.perms, app.audit, app.changesets);
    const zip = zipSync({ ...unzipSync(values("open")), "x/meta/system-objecttype-extensions.xml": strToU8(META2) });
    const r = await svc.run(admin.id, zip, { dryRun: true, baseline: true });
    expect(r.suggestedSecrets).toEqual(["Acme_API_Key"]);
    expect(r.changes.find((c) => c.attributeId === "Acme_API_Key")?.to).toBe("••••••••");
    expect(r.changes.find((c) => c.attributeId === "shopMode")?.to).toBe("open");
    await app.close();
  });

  it("imports metadata alone, suggests secrets by name, then uses the first values as the current state", async () => {
    const app = await makeApp();
    const admin = await app.auth.setup("root@example.com", "Root", "root password long");
    const svc = new ImportService(app.db, app.keyring, app.perms, app.audit, app.changesets);

    // Values before the metadata: nothing is known, and the report says the metadata is missing.
    const early = await svc.run(admin.id, values("open"), { dryRun: true });
    expect(early.needsMeta).toBe(true);

    // Metadata alone (the single XML file).
    const meta = await svc.run(admin.id, strToU8(META2), { dryRun: true });
    expect(meta.definitionsOnly).toBe(true);
    expect(meta.suggestedSecrets).toEqual(["Acme_API_Key"]);
    await svc.run(admin.id, strToU8(META2), { dryRun: false, secrets: ["Acme_API_Key"] });
    const defs = await app.db.query.preferenceDefinitions.findMany();
    expect(defs.find((d) => d.attributeId === "Acme_API_Key")!.isSecret).toBe(true);

    // First values: baseline, current at once, no changeset; the secret is stored encrypted.
    const first = await svc.run(admin.id, values("open"), { dryRun: false, baseline: true });
    expect(first.baselined).toBe(2);
    expect(first.changesetId).toBeNull();
    const vs = await app.db.select().from(preferenceValueVersions);
    expect(vs).toHaveLength(2);
    const key = vs.find((v) => v.valueSecretId)!;
    expect(key.valuePlain).toBeNull();
    expect(vs.find((v) => !v.valueSecretId)!.valuePlain).toBe("open");

    // A later import with a different value never overwrites: it becomes a changeset.
    const second = await svc.run(admin.id, values("closed"), { dryRun: false, baseline: true });
    expect(second.baselined).toBe(0);
    expect(second.changesetId).not.toBeNull();
    expect(second.unchanged).toBe(1);

    // Display names and descriptions follow the metadata at every import.
    await svc.run(admin.id, strToU8(META2.replace('<attribute-definition attribute-id="shopMode">', '<attribute-definition attribute-id="shopMode"><display-name xml:lang="x-default">Shop mode</display-name>')), { dryRun: false });
    expect((await app.db.query.preferenceDefinitions.findMany()).find((d) => d.attributeId === "shopMode")?.displayName).toBe("Shop mode");

    // Baseline is admin only.
    const reader = await app.auth.createUser(admin.id, "r@example.com", "R", "reader password long");
    await expect(svc.run(reader.id, values("x"), { dryRun: true, baseline: true })).rejects.toThrow(/admin/);
    await app.close();
  });
});
