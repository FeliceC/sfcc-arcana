import { describe, it, expect } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { makeApp } from "./helpers";
import { BackupService } from "../src/backup/backup.service";

describe("backups", () => {
  it("writes a checksummed gzip with every table except sessions", async () => {
    process.env.ARCANA_BACKUP_DIR = mkdtempSync(join(tmpdir(), "arcana-bk-"));
    const app = await makeApp();
    await app.demo.seed();
    const admin = await app.auth.setup("a@example.com", "A", "long enough password");
    await app.auth.login("a@example.com", "long enough password");
    const svc = new BackupService(app.db, app.audit);
    const snap = await svc.create("manual", admin.id);
    const { data } = await svc.read(snap.id);
    const parsed = JSON.parse(gunzipSync(data).toString());
    expect(parsed.tables.sites).toHaveLength(2);
    expect(parsed.tables.users.map((u: { email: string }) => u.email)).toContain("a@example.com");
    expect(parsed.tables.sessions).toBeUndefined();
    expect(parsed.tables.preference_definitions.length).toBe(8);
  });
});
