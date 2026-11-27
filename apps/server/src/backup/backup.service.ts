import {
  Inject, Injectable, Logger, NotFoundException, type OnModuleDestroy, type OnModuleInit,
} from "@nestjs/common";
import { createHash } from "node:crypto";
import { mkdir, readdir, rm, writeFile, readFile } from "node:fs/promises";
import { join, basename } from "node:path";
import { gzipSync } from "node:zlib";
import { desc, eq, is } from "drizzle-orm";
import { getTableConfig, PgTable as PgTableClass, type PgTable } from "drizzle-orm/pg-core";
import { DB } from "../db/tokens";
import type { Database } from "../db/types";
import * as schema from "../db/schema";
import { AuditService } from "../audit/audit.service";

/** Sessions are left out: they are short-lived and only useful to an attacker. */
const EXCLUDED = new Set(["sessions"]);

export function backupTables(): PgTable[] {
  return (Object.values(schema) as unknown[])
    .filter((v): v is PgTable => is(v, PgTableClass))
    .filter((t) => !EXCLUDED.has(getTableConfig(t).name));
}

@Injectable()
export class BackupService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger("Backup");
  private timer?: NodeJS.Timeout;
  readonly dir = process.env.ARCANA_BACKUP_DIR ?? "/data/backups";
  private readonly keep = Number(process.env.ARCANA_BACKUP_KEEP ?? "30");
  private readonly everyHours = Number(process.env.ARCANA_BACKUP_INTERVAL_HOURS ?? "24");

  constructor(@Inject(DB) private readonly db: Database, private readonly audit: AuditService) {}

  onModuleInit() {
    if (this.everyHours > 0 && process.env.NODE_ENV !== "test") {
      this.timer = setInterval(() => {
        this.create("scheduled").catch((e) => this.log.error(`Scheduled backup failed: ${e}`));
      }, this.everyHours * 3_600_000);
      this.timer.unref();
      this.log.log(`Automatic backups every ${this.everyHours}h, keeping ${this.keep}`);
    }
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  /**
   * Logical backup of every table as gzipped JSON, read in one transaction.
   * Secret values stay encrypted; the master key is never included.
   */
  async create(trigger: "scheduled" | "manual" | "pre_publish" | "import" | "pre_delete", actorId?: string) {
    const tables: Record<string, unknown[]> = {};
    await this.db.transaction(async (tx) => {
      for (const t of backupTables()) tables[getTableConfig(t).name] = await tx.select().from(t);
    });
    const createdAt = new Date().toISOString();
    const body = gzipSync(JSON.stringify({ format: 1, app: "sfcc-arcana", createdAt, tables }));
    const checksum = createHash("sha256").update(body).digest("hex");
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    const file = join(this.dir, `arcana-${createdAt.replace(/[:.]/g, "-")}-${trigger}.json.gz`);
    await writeFile(file, body, { mode: 0o600 });
    const [row] = await this.db.insert(schema.snapshots).values({
      trigger, storageUri: `file://${file}`, checksum, createdBy: actorId ?? null,
    }).returning();
    await this.audit.record({ actorId, action: "backup.created", target: row!.id, details: { trigger, bytes: body.length } });
    if (trigger === "scheduled") await this.prune();
    return row!;
  }

  list() {
    return this.db.select().from(schema.snapshots).orderBy(desc(schema.snapshots.createdAt));
  }

  async read(id: string): Promise<{ name: string; data: Buffer }> {
    const [row] = await this.db.select().from(schema.snapshots).where(eq(schema.snapshots.id, id));
    if (!row || !row.storageUri.startsWith("file://")) throw new NotFoundException();
    const path = row.storageUri.slice("file://".length);
    const data = await readFile(path);
    if (createHash("sha256").update(data).digest("hex") !== row.checksum) throw new Error("Backup checksum mismatch");
    return { name: basename(path), data };
  }

  private async prune() {
    const files = (await readdir(this.dir)).filter((f) => f.endsWith("-scheduled.json.gz")).sort();
    for (const f of files.slice(0, Math.max(0, files.length - this.keep))) await rm(join(this.dir, f));
  }
}
