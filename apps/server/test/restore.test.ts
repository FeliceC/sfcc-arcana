import { describe, it, expect } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { makeApp } from "./helpers";
import { BackupService, nextRun, validateSchedule } from "../src/backup/backup.service";
import { RestoreService } from "../src/restore/restore.service";
import { encryptSecret } from "../src/crypto/secrets";
import { secretAad } from "../src/changesets/changesets.service";
import { changesetItems, preferenceDefinitions, preferenceValueVersions, secretBlobs, sites, snapshots, users } from "../src/db/schema";

async function setup() {
  process.env.ARCANA_BACKUP_DIR = mkdtempSync(join(tmpdir(), "arcana-rs-"));
  const app = await makeApp();
  await app.demo.seed();
  const admin = await app.auth.setup("root@example.com", "Root", "root password long");
  const backups = new BackupService(app.db, app.audit, app.keyring);
  const restore = new RestoreService(app.db, app.keyring, app.changesets, app.perms, backups, app.audit);
  const [site] = await app.db.select().from(sites).where(eq(sites.sfccSiteId, "RefArch"));
  const defs = await app.db.select().from(preferenceDefinitions);
  const text = defs.find((d) => d.valueType === "string" && !d.isSecret)!;
  const secret = defs.find((d) => d.isSecret)!;
  // Start from a clean history for this site.
  await app.db.delete(preferenceValueVersions).where(eq(preferenceValueVersions.siteId, site!.id));
  const put = async (definitionId: string, version: number, value: unknown, at: string, isSecret = false) => {
    let valueSecretId: string | null = null;
    if (isSecret) {
      const [b] = await app.db.insert(secretBlobs).values(encryptSecret(value as string, app.keyring, secretAad(site!.id, definitionId, "production", ""))).returning();
      valueSecretId = b!.id; value = null;
    }
    await app.db.insert(preferenceValueVersions).values({ siteId: site!.id, definitionId, instanceType: "production", locale: "", version, valuePlain: value, valueSecretId, createdBy: admin.id, createdAt: new Date(at) });
  };
  return { app, admin, backups, restore, site: site!, text, secret, put };
}

describe("time machine", () => {
  it("builds a changeset with the values of a past moment, secrets included, and clears what didn't exist", async () => {
    const { app, admin, restore, site, text, secret, put } = await setup();
    await put(text.id, 1, "5", "2026-01-01T10:00:00Z");
    await put(secret.id, 1, "old-key", "2026-01-01T10:00:00Z", true);
    await put(text.id, 2, "7", "2026-02-01T10:00:00Z");
    await put(secret.id, 2, "new-key", "2026-02-01T10:00:00Z", true);
    const later = (await app.db.select().from(preferenceDefinitions)).find((d) => d.valueType === "boolean")!;
    await put(later.id, 1, true, "2026-03-01T10:00:00Z");

    const dry = await restore.pointInTime(admin.id, new Date("2026-01-15T00:00:00Z"), { siteId: site.id, dryRun: true, title: "back" });
    expect(dry).toMatchObject({ changes: 3, cleared: 1, denied: 0, changesetId: null });

    const real = await restore.pointInTime(admin.id, new Date("2026-01-15T00:00:00Z"), { siteId: site.id, dryRun: false, title: "back" });
    const items = await app.db.select().from(changesetItems).where(eq(changesetItems.changesetId, real.changesetId!));
    expect(items.find((i) => i.definitionId === text.id)?.valuePlain).toBe("5");
    expect(items.find((i) => i.definitionId === later.id)?.valuePlain).toBeNull();
    expect(items.find((i) => i.definitionId === secret.id)?.valueSecretId).toBeTruthy();
    // Nothing is current until the changeset is approved and published.
    const cs = await app.changesets.get(real.changesetId!);
    expect(cs.status).toBe("draft");

    // Now is "now": nothing to do.
    expect((await restore.pointInTime(admin.id, new Date(), { siteId: site.id, dryRun: true, title: "x" })).changes).toBe(0);
    await expect(restore.pointInTime(admin.id, new Date(Date.now() + 86_400_000), { dryRun: true, title: "x" })).rejects.toThrow(/future/);
    await app.close();
  });

  it("needs the restore permission", async () => {
    const { app, admin, restore } = await setup();
    const u = await app.auth.createUser(admin.id, "ed@example.com", "Ed", "editor password 1");
    await expect(restore.pointInTime(u.id, new Date("2026-01-01T00:00:00Z"), { dryRun: true, title: "x" })).rejects.toThrow(/restore permission/);
    await app.close();
  });
});

describe("backups", () => {
  it("restores values from a backup as a changeset, deletes backups, and replaces everything from the CLI path", async () => {
    const { app, admin, backups, restore, site, text, put } = await setup();
    await put(text.id, 1, "5", "2026-01-01T10:00:00Z");
    const snap = await backups.create("manual", admin.id);
    await put(text.id, 2, "9", "2026-02-01T10:00:00Z");

    const plan = await restore.fromBackup(admin.id, snap.id, { siteId: site.id, dryRun: false, title: "from backup" });
    expect(plan.changes).toBe(1);
    const [item] = await app.db.select().from(changesetItems).where(eq(changesetItems.changesetId, plan.changesetId!));
    expect(item!.valuePlain).toBe("5");

    // Full restore: everything goes back, a pre-restore backup stays listed.
    const { tables } = await backups.contents(snap.id);
    await app.auth.createUser(admin.id, "late@example.com", "Late", "late password long");
    await backups.restoreAll(tables);
    expect((await app.db.select().from(users)).map((u) => u.email)).not.toContain("late@example.com");
    const versions = await app.db.select().from(preferenceValueVersions).where(eq(preferenceValueVersions.siteId, site.id));
    expect(versions.map((v) => v.valuePlain)).toEqual(["5"]);
    expect((await app.db.select().from(snapshots)).some((s) => s.trigger === "pre_restore")).toBe(true);

    await backups.remove(snap.id, admin.id);
    expect((await backups.list()).some((s) => s.id === snap.id)).toBe(false);
    await app.close();
  });

  it("computes the next scheduled run", () => {
    const daily = validateSchedule({ everyHours: 24, keep: 7, at: "02:00" });
    expect(nextRun(daily, new Date("2026-11-27T10:00:00Z"))!.toISOString()).toBe("2026-11-28T02:00:00.000Z");
    expect(nextRun(daily, new Date("2026-11-27T01:00:00Z"))!.toISOString()).toBe("2026-11-27T02:00:00.000Z");
    const weekly = validateSchedule({ everyHours: 168, keep: 4, at: "03:30" });
    expect(nextRun(weekly, new Date("2026-11-27T10:00:00Z"))!.toISOString()).toBe("2026-12-04T03:30:00.000Z");
    expect(nextRun(validateSchedule({ everyHours: 6, keep: 3, at: "02:00" }), new Date("2026-11-27T10:00:00Z"))!.toISOString()).toBe("2026-11-27T16:00:00.000Z");
    expect(nextRun(validateSchedule({ everyHours: 0, keep: 3 }), new Date())).toBeNull();
    expect(() => validateSchedule({ everyHours: 5, keep: 3 })).toThrow();
  });
});
