import {
  BadRequestException, Inject, Injectable, Logger, NotFoundException, type OnModuleDestroy, type OnModuleInit,
} from "@nestjs/common";
import { createHash } from "node:crypto";
import { mkdir, rm, writeFile, readFile, stat } from "node:fs/promises";
import { join, basename } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { and, desc, eq, getTableColumns, is, sql } from "drizzle-orm";
import { getTableConfig, PgTable as PgTableClass, type PgTable } from "drizzle-orm/pg-core";
import { DB } from "../db/tokens";
import type { Database } from "../db/types";
import * as schema from "../db/schema";
import { AuditService } from "../audit/audit.service";
import { KEYRING } from "../crypto/tokens";
import { decryptBackup, encryptBackup, type Keyring } from "../crypto/secrets";

/** Sessions and sign-in challenges are left out: they are short-lived and only useful to an attacker. */
const EXCLUDED = new Set(["sessions", "login_challenges"]);

export function backupTables(): PgTable[] {
  return (Object.values(schema) as unknown[])
    .filter((v): v is PgTable => is(v, PgTableClass))
    .filter((t) => !EXCLUDED.has(getTableConfig(t).name));
}

export type BackupTables = Record<string, Record<string, unknown>[]>;

/** Decrypts and checks a backup file. Files made before backups were encrypted are refused. */
export function readBackupFile(data: Buffer, keyring: Keyring): { createdAt?: string; tables: BackupTables } {
  const parsed = JSON.parse(gunzipSync(decryptBackup(data, keyring)).toString()) as { format?: number; app?: string; createdAt?: string; tables?: BackupTables };
  if (parsed.format !== 1 || parsed.app !== "sfcc-arcana" || !parsed.tables) throw new BadRequestException("Not an sfcc-arcana backup");
  return { createdAt: parsed.createdAt, tables: parsed.tables };
}

export type BackupTrigger = "scheduled" | "manual" | "pre_publish" | "import" | "pre_delete" | "pre_restore";

/**
 * Automatic backup schedule. everyHours 0 = off. With `at` (UTC "HH:MM") and a whole number of days, backups run at
 * that time of day; otherwise every N hours from the last one. `keep` applies to scheduled backups only.
 */
export interface BackupSchedule { everyHours: number; at: string | null; keep: number; updatedAt?: string | null }

export const ALLOWED_HOURS = [0, 1, 6, 12, 24, 168];

export function validateSchedule(s: Partial<BackupSchedule>): BackupSchedule {
  const everyHours = Number(s.everyHours);
  if (!ALLOWED_HOURS.includes(everyHours)) throw new BadRequestException(`everyHours must be one of ${ALLOWED_HOURS.join(", ")}`);
  const keep = Number(s.keep);
  if (!Number.isInteger(keep) || keep < 1 || keep > 1000) throw new BadRequestException("keep must be between 1 and 1000");
  const at = s.at ?? null;
  if (at !== null && !/^([01]\d|2[0-3]):[0-5]\d$/.test(at)) throw new BadRequestException("at must be HH:MM (UTC)");
  return { everyHours, keep, at: everyHours >= 24 ? at : null };
}

/** When the next scheduled backup is due, given the previous one (or when the schedule started). */
export function nextRun(s: BackupSchedule, from: Date): Date | null {
  if (s.everyHours <= 0) return null;
  if (s.at && s.everyHours % 24 === 0) {
    const [h, m] = s.at.split(":").map(Number);
    const earliest = new Date(from.getTime() + (s.everyHours - 24) * 3_600_000);
    const d = new Date(Date.UTC(earliest.getUTCFullYear(), earliest.getUTCMonth(), earliest.getUTCDate(), h, m));
    while (d.getTime() <= earliest.getTime() + 60_000) d.setUTCDate(d.getUTCDate() + 1);
    return d;
  }
  return new Date(from.getTime() + s.everyHours * 3_600_000);
}

const SCHEDULE_KEY = "backup.schedule";

@Injectable()
export class BackupService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger("Backup");
  private timer?: NodeJS.Timeout;
  private running = false;
  private readonly bootedAt = new Date();
  readonly dir = process.env.ARCANA_BACKUP_DIR ?? "/data/backups";
  private readonly envDefault: BackupSchedule = {
    everyHours: Number(process.env.ARCANA_BACKUP_INTERVAL_HOURS ?? "24"),
    keep: Number(process.env.ARCANA_BACKUP_KEEP ?? "30"),
    at: process.env.ARCANA_BACKUP_AT ?? null,
  };

  constructor(@Inject(DB) private readonly db: Database, private readonly audit: AuditService, @Inject(KEYRING) private readonly keyring: Keyring) {}

  onModuleInit() {
    if (process.env.NODE_ENV === "test") return;
    // A one-minute tick reads the schedule from the database, so changes from the UI apply without a restart.
    this.timer = setInterval(() => { void this.tick(); }, 60_000);
    this.timer.unref();
    void this.schedule().then((s) => this.log.log(s.everyHours ? `Automatic backups every ${s.everyHours}h${s.at ? ` at ${s.at} UTC` : ""}, keeping ${s.keep}` : "Automatic backups are off"));
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  async schedule(): Promise<BackupSchedule> {
    const [row] = await this.db.select().from(schema.settings).where(eq(schema.settings.key, SCHEDULE_KEY));
    if (!row) return { ...this.envDefault, updatedAt: null };
    return { ...(row.value as BackupSchedule), updatedAt: row.updatedAt.toISOString() };
  }

  async setSchedule(actorId: string, input: Partial<BackupSchedule>): Promise<BackupSchedule> {
    const s = validateSchedule(input);
    await this.db.insert(schema.settings).values({ key: SCHEDULE_KEY, value: s, updatedBy: actorId })
      .onConflictDoUpdate({ target: schema.settings.key, set: { value: s, updatedBy: actorId, updatedAt: new Date() } });
    await this.audit.record({ actorId, action: "backup.schedule_changed", details: { ...s } });
    return this.schedule();
  }

  /** The next automatic backup, or null when they are off. */
  async next(): Promise<Date | null> {
    const s = await this.schedule();
    const [last] = await this.db.select().from(schema.snapshots).where(eq(schema.snapshots.trigger, "scheduled"))
      .orderBy(desc(schema.snapshots.createdAt)).limit(1);
    const changed = s.updatedAt ? new Date(s.updatedAt) : this.bootedAt;
    // A schedule changed after the last run counts from the change, so "daily at 02:00" doesn't fire at once.
    const from = last && last.createdAt > changed ? last.createdAt : changed;
    return nextRun(s, from);
  }

  async tick(now = new Date()) {
    if (this.running) return;
    this.running = true;
    try {
      const due = await this.next();
      if (due && due <= now) await this.create("scheduled");
    } catch (e) {
      this.log.error(`Scheduled backup failed: ${e}`);
    } finally {
      this.running = false;
    }
  }

  /**
   * Logical backup of every table as gzipped JSON, read in one transaction, then encrypted whole with the master key.
   * The master key is never included, so a backup is unreadable without it.
   */
  async create(trigger: BackupTrigger, actorId?: string) {
    const tables: Record<string, unknown[]> = {};
    await this.db.transaction(async (tx) => {
      for (const t of backupTables()) tables[getTableConfig(t).name] = await tx.select().from(t);
    });
    const createdAt = new Date().toISOString();
    const body = encryptBackup(gzipSync(JSON.stringify({ format: 1, app: "sfcc-arcana", createdAt, tables })), this.keyring);
    const checksum = createHash("sha256").update(body).digest("hex");
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    const file = join(this.dir, `arcana-${createdAt.replace(/[:.]/g, "-")}-${trigger}.json.gz.enc`);
    await writeFile(file, body, { mode: 0o600 });
    const [row] = await this.db.insert(schema.snapshots).values({
      trigger, storageUri: `file://${file}`, checksum, createdBy: actorId ?? null,
    }).returning();
    await this.audit.record({ actorId, action: "backup.created", target: row!.id, details: { trigger, bytes: body.length } });
    if (trigger === "scheduled") await this.prune();
    return row!;
  }

  async list() {
    const rows = await this.db.select().from(schema.snapshots).orderBy(desc(schema.snapshots.createdAt));
    const sizes = await Promise.all(rows.map((r) => stat(r.storageUri.replace(/^file:\/\//, "")).then((s) => s.size).catch(() => null)));
    return rows.map((r, i) => ({ ...r, bytes: sizes[i], missing: sizes[i] === null }));
  }

  async read(id: string): Promise<{ name: string; data: Buffer; createdAt: Date }> {
    const [row] = await this.db.select().from(schema.snapshots).where(eq(schema.snapshots.id, id));
    if (!row || !row.storageUri.startsWith("file://")) throw new NotFoundException();
    const path = row.storageUri.slice("file://".length);
    const data = await readFile(path).catch(() => { throw new NotFoundException("The backup file is missing"); });
    if (createHash("sha256").update(data).digest("hex") !== row.checksum) throw new Error("Backup checksum mismatch");
    return { name: basename(path), data, createdAt: row.createdAt };
  }

  /** The tables inside a backup, checked for format. */
  async contents(id: string): Promise<{ createdAt: Date; tables: BackupTables }> {
    const { data, createdAt } = await this.read(id);
    return { createdAt, tables: readBackupFile(data, this.keyring).tables };
  }

  /** Deletes a backup file and its record. Publications that pointed to it as their pre-publish backup keep their history. */
  async remove(id: string, actorId?: string) {
    const [row] = await this.db.select().from(schema.snapshots).where(eq(schema.snapshots.id, id));
    if (!row) throw new NotFoundException();
    await this.db.transaction(async (tx) => {
      await tx.update(schema.publications).set({ preBackupId: null }).where(eq(schema.publications.preBackupId, id));
      await tx.delete(schema.snapshots).where(eq(schema.snapshots.id, id));
    });
    if (row.storageUri.startsWith("file://")) await rm(row.storageUri.slice("file://".length), { force: true });
    await this.audit.record({ actorId, action: "backup.deleted", target: id, details: { trigger: row.trigger, createdAt: row.createdAt.toISOString() } });
  }

  /**
   * Replaces every table with the contents of a backup, in one transaction. Meant for disaster recovery from the command
   * line (see cli/restore.ts), not from the UI: it also replaces users, roles and history, and signs everyone out.
   * A backup of the current state is taken first.
   */
  async restoreAll(tables: Record<string, Record<string, unknown>[]>) {
    const pre = await this.create("pre_restore");
    // The list of backups describes files on disk: keep it, plus whatever the backup itself listed.
    const listed = await this.db.select().from(schema.snapshots);
    const all = backupTables();
    const byName = new Map(all.map((t) => [getTableConfig(t).name, t]));
    // Parents before children, following foreign keys.
    const order: PgTable[] = [];
    const seen = new Set<string>();
    const visit = (t: PgTable) => {
      const name = getTableConfig(t).name;
      if (seen.has(name)) return;
      seen.add(name);
      for (const fk of getTableConfig(t).foreignKeys) {
        const parent = getTableConfig(fk.reference().foreignTable).name;
        if (parent !== name && byName.has(parent)) visit(byName.get(parent)!);
      }
      order.push(t);
    };
    all.forEach(visit);
    const counts: Record<string, number> = {};
    await this.db.transaction(async (tx) => {
      const names = [...all.map((t) => getTableConfig(t).name), "sessions"].map((n) => `"${n}"`).join(", ");
      await tx.execute(sql.raw(`TRUNCATE ${names} CASCADE`));
      for (const t of order) {
        const rows = tables[getTableConfig(t).name] ?? [];
        // A revert references the changeset it undoes, which is always older: parents first across insert batches.
        if (t === schema.changesets) rows.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
        const cols = Object.entries(getTableColumns(t));
        const revived = rows.map((r) => {
          const o: Record<string, unknown> = {};
          for (const [k, c] of cols) {
            if (!(k in r)) continue;
            o[k] = c.columnType === "PgTimestamp" && typeof r[k] === "string" ? new Date(r[k] as string) : r[k];
          }
          return o;
        });
        for (let i = 0; i < revived.length; i += 500) await tx.insert(t).values(revived.slice(i, i + 500) as never);
        counts[getTableConfig(t).name] = revived.length;
      }
      // Backups made after this one (and the one taken just before the restore) stay listed, so the restore can be undone.
      // Who made them may not exist any more in the restored data.
      const userIds = new Set((tables.users ?? []).map((u) => u.id as string));
      const envIds = new Set((tables.environments ?? []).map((e) => e.id as string));
      for (const r of listed) {
        await tx.insert(schema.snapshots).values({
          ...r, createdBy: r.createdBy && userIds.has(r.createdBy) ? r.createdBy : null,
          environmentId: r.environmentId && envIds.has(r.environmentId) ? r.environmentId : null,
        }).onConflictDoNothing();
      }
    });
    await this.audit.record({ action: "backup.restored", details: { counts, preRestoreBackup: pre.storageUri } });
    return { counts, preRestore: pre.storageUri };
  }

  /** Keeps the newest `keep` scheduled backups; others (manual, pre-publish…) are only deleted by hand. */
  private async prune() {
    const { keep } = await this.schedule();
    const rows = await this.db.select().from(schema.snapshots)
      .where(and(eq(schema.snapshots.trigger, "scheduled"))).orderBy(desc(schema.snapshots.createdAt));
    for (const r of rows.slice(keep)) await this.remove(r.id);
  }
}