/**
 * Full restore from a backup file, for disaster recovery. It replaces EVERYTHING (values, history, users, roles,
 * connections) and signs everyone out. To bring back only preference values, use the time machine or "Restore values"
 * in the web UI instead: that goes through a changeset and its approvals.
 *
 *   docker compose exec app node apps/server/dist/cli/restore.js /data/backups/<file>.json.gz --yes
 *
 * Secrets in the backup are encrypted with the master key of the installation that made it: the same key must be loaded.
 */
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { join } from "node:path";
import * as schema from "../db/schema";
import { AuditService } from "../audit/audit.service";
import { BackupService } from "../backup/backup.service";
import { resolveMasterKey } from "../config/master-key";
import type { Database } from "../db/types";

async function main() {
  const [file, ...flags] = process.argv.slice(2);
  if (!file) { console.error("Usage: restore.js <backup.json.gz> [--yes]"); process.exit(2); }
  const body = readFileSync(file);
  const parsed = JSON.parse(gunzipSync(body).toString()) as { format?: number; app?: string; createdAt?: string; tables?: Record<string, Record<string, unknown>[]> };
  if (parsed.format !== 1 || parsed.app !== "sfcc-arcana" || !parsed.tables) throw new Error("Not an sfcc-arcana backup");
  const t = parsed.tables;
  console.log(`Backup of ${parsed.createdAt} · sha256 ${createHash("sha256").update(body).digest("hex").slice(0, 16)}`);
  console.log(`  ${t.sites?.length ?? 0} sites, ${t.preference_definitions?.length ?? 0} preferences, ${t.preference_value_versions?.length ?? 0} value versions, ${t.users?.length ?? 0} users`);

  const { keyring } = resolveMasterKey();
  const missing = [...new Set((t.secret_blobs ?? []).map((b) => Number(b.keyVersion)))].filter((v) => !keyring.keys.has(v));
  if (missing.length) throw new Error(`The backup's secrets use master key version(s) ${missing.join(", ")}, which are not loaded here. Load the original master key first.`);

  if (!flags.includes("--yes")) {
    console.log("\nThis replaces all data and signs everyone out. A backup of the current state is taken first.\nRun again with --yes to go ahead.");
    return;
  }
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  const client = postgres(url, { max: 1, types: { jsonText: { to: 114, from: [114, 3802], serialize: (v: string) => v, parse: (v: string) => v } } });
  const db = drizzle(client, { schema }) as unknown as Database;
  await migrate(db as never, { migrationsFolder: process.env.ARCANA_MIGRATIONS_DIR ?? join(__dirname, "..", "..", "drizzle") });
  const backups = new BackupService(db, new AuditService(db));
  const r = await backups.restoreAll(t);
  console.log(`Restored. The state before the restore is saved in ${r.preRestore}`);
  await client.end();
}

main().catch((e) => { console.error((e as Error).message); process.exit(1); });
