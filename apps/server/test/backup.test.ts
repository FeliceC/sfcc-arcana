import { describe, it, expect } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { makeApp } from "./helpers";
import { BackupService, readBackupFile } from "../src/backup/backup.service";

describe("backups", () => {
  it("writes an encrypted, checksummed file with every table except sessions", async () => {
    process.env.ARCANA_BACKUP_DIR = mkdtempSync(join(tmpdir(), "arcana-bk-"));
    const app = await makeApp();
    await app.demo.seed();
    const admin = await app.auth.setup("a@example.com", "A", "long enough password");
    await app.auth.login("a@example.com", "long enough password");
    const svc = new BackupService(app.db, app.audit, app.keyring);
    const snap = await svc.create("manual", admin.id);
    const { data } = await svc.read(snap.id);
    const { tables } = readBackupFile(data, app.keyring);
    expect(tables.sites).toHaveLength(2);
    expect(tables.users!.map((u) => u.email)).toContain("a@example.com");
    expect(tables.sessions).toBeUndefined();
    expect(tables.preference_definitions!.length).toBe(8);

    // Nothing readable without the key: not a gzip, no email in the bytes.
    expect(snap.storageUri).toMatch(/\.json\.gz\.enc$/);
    expect(() => gunzipSync(data)).toThrow();
    expect(data.includes(Buffer.from("a@example.com"))).toBe(false);
    // Another key, or one flipped byte, is refused.
    expect(() => readBackupFile(data, { current: 1, keys: new Map([[1, randomBytes(32)]]) })).toThrow(/can't be decrypted/);
    const tampered = Buffer.from(data); tampered[tampered.length - 20]! ^= 1;
    expect(() => readBackupFile(tampered, app.keyring)).toThrow(/can't be decrypted/);
    // The restore paths go through the same reader.
    expect((await svc.contents(snap.id)).tables.sites).toHaveLength(2);
  });

  it("refuses a backup written before encryption", async () => {
    const app = await makeApp();
    expect(() => readBackupFile(Buffer.from("not encrypted"), app.keyring)).toThrow(/Not an encrypted/);
  });
});
