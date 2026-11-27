import { describe, it, expect, beforeAll } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strToU8, zipSync } from "fflate";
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
    sitesSvc = new SitesService(app.db, app.perms, app.audit, new BackupService(app.db, app.audit));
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
