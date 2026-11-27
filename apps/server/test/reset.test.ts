import { describe, it, expect } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strToU8, zipSync } from "fflate";
import { makeApp } from "./helpers";
import { BackupService, readBackupFile } from "../src/backup/backup.service";
import { ImportService } from "../src/import/import.service";
import { RESET_CONFIRMATION, SitesService } from "../src/sites/sites.service";
import { encryptSecret } from "../src/crypto/secrets";
import {
  auditLog, changesets, grants, preferenceDefinitions, preferenceValueVersions, roles, secretBlobs, sites, snapshots, users,
} from "../src/db/schema";

const META = `<?xml version="1.0" encoding="UTF-8"?>
<metadata xmlns="http://www.demandware.com/xml/impex/metadata/2006-10-31">
  <type-extension type-id="SitePreferences">
    <custom-attribute-definitions>
      <attribute-definition attribute-id="shopMode"><type>string</type></attribute-definition>
      <attribute-definition attribute-id="Acme_API_Key"><type>string</type></attribute-definition>
    </custom-attribute-definitions>
  </type-extension>
</metadata>`;
const PREFS = (mode: string) => `<?xml version="1.0" encoding="UTF-8"?>
<preferences xmlns="http://www.demandware.com/xml/impex/preferences/2007-03-31"><custom-preferences><production>
  <preference preference-id="shopMode">${mode}</preference><preference preference-id="Acme_API_Key">k-123</preference>
</production></custom-preferences></preferences>`;

describe("reset", () => {
  it("empties sites, definitions, values and changesets, keeps people, roles, connections' secrets and the audit log", async () => {
    process.env.ARCANA_BACKUP_DIR = mkdtempSync(join(tmpdir(), "arcana-reset-"));
    const app = await makeApp();
    const admin = await app.auth.setup("root@example.com", "Root", "root password long");
    const reader = await app.auth.createUser(admin.id, "r@example.com", "R", "reader password long");
    const imp = new ImportService(app.db, app.keyring, app.perms, app.audit, app.changesets);
    const zip = (mode: string) => zipSync({ "x/meta/system-objecttype-extensions.xml": strToU8(META), "x/sites/Acme/preferences.xml": strToU8(PREFS(mode)) });
    await imp.run(admin.id, zip("open"), { dryRun: false, baseline: true, secrets: ["Acme_API_Key"] });
    await imp.run(admin.id, zip("closed"), { dryRun: false, baseline: true });
    const [site] = await app.db.select().from(sites);
    const [role] = await app.db.insert(roles).values({ name: "editors" }).returning();
    await app.db.insert(grants).values([{ roleId: role!.id, action: "edit" }, { roleId: role!.id, action: "edit", siteId: site!.id }]);
    const [connectionSecret] = await app.db.insert(secretBlobs).values(encryptSecret("client-secret", app.keyring, "connection")).returning();
    const backups = new BackupService(app.db, app.audit, app.keyring);
    const svc = new SitesService(app.db, app.perms, app.audit, backups);

    await expect(svc.reset(reader.id, RESET_CONFIRMATION)).rejects.toThrow(/admin/);
    await expect(svc.reset(admin.id, "yes")).rejects.toThrow(/confirmation/);
    expect(await app.db.select().from(changesets)).toHaveLength(1);

    const r = await svc.reset(admin.id, RESET_CONFIRMATION);
    expect(r).toMatchObject({ sites: 1, definitions: 2, values: 2, changesets: 1, secrets: 1 });
    for (const table of [sites, preferenceDefinitions, preferenceValueVersions, changesets]) expect(await app.db.select().from(table)).toHaveLength(0);
    expect((await app.db.select().from(secretBlobs)).map((b) => b.id)).toEqual([connectionSecret!.id]);
    expect(await app.db.select().from(users)).toHaveLength(2);
    expect((await app.db.select().from(grants)).filter((g) => g.roleId === role!.id).map((g) => g.siteId)).toEqual([null]);
    expect((await app.db.select().from(auditLog)).some((a) => a.action === "data.reset")).toBe(true);

    // The backup taken first still holds everything.
    const [snap] = (await app.db.select().from(snapshots)).filter((s) => s.id === r.backupId);
    expect(readBackupFile((await backups.read(snap!.id)).data, app.keyring).tables.sites).toHaveLength(1);
    await app.close();
  });
});
