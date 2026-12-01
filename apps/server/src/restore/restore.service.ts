import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable } from "@nestjs/common";
import { and, desc, eq, inArray, isNull, lte } from "drizzle-orm";
import { DB } from "../db/tokens";
import type { Database } from "../db/types";
import { changesets, preferenceDefinitions, preferenceValueVersions, secretBlobs, sites } from "../db/schema";
import { KEYRING } from "../crypto/tokens";
import { decryptSecret, type Keyring, type SecretBlob } from "../crypto/secrets";
import { ChangesetsService, secretAad, type ItemInput } from "../changesets/changesets.service";
import { grantAllows, PermissionsService } from "../permissions/permissions.service";
import { BackupService } from "../backup/backup.service";
import { AuditService } from "../audit/audit.service";
import type { InstanceType } from "../db/types";

type Version = typeof preferenceValueVersions.$inferSelect;
type Def = typeof preferenceDefinitions.$inferSelect;
interface Val { siteId: string; definitionId: string; instanceType: InstanceType; locale: string; value: unknown }

export interface RestorePlan {
  /** Values that would change, by site. */
  changes: number;
  /** Values set now that didn't exist then: they are cleared. */
  cleared: number;
  /** Changes you have no edit permission for: left out. */
  denied: number;
  /** Values for preferences or sites that no longer exist: left out. */
  missing: number;
  bySite: { siteId: string; changes: number }[];
  changesetId: string | null;
}

/** A value written after the changeset being reverted, which the revert replaces. Secrets never carry their value. */
export interface OverwrittenValue {
  siteId: string;
  definitionId: string;
  instanceType: InstanceType;
  locale: string;
  changesetId: string | null;
  changesetTitle: string | null;
  isSecret: boolean;
  lostValue: unknown;
}

/** What the scheduler did with an expired changeset: the revert draft it created, or why there is none. */
export interface ExpiryRun { id: string; revertChangesetId: string | null; error?: string }

const OPEN_STATUSES = ["draft", "in_review", "approved"] as const;
/** Versions are sorted newest first, so the first older one is the one just before. */
const previousVersion = (versions: Version[], written: Version) => versions.find((v) => key(v) === key(written) && v.version < written.version);
const TEXT_TYPES = new Set(["string", "text", "html", "password", "email", "image"]);
const key = (v: { siteId: string; definitionId: string; instanceType: string; locale: string }) => `${v.siteId}|${v.definitionId}|${v.instanceType}|${v.locale}`;
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * Going back in time never writes values directly: it builds a changeset that holds the differences between now and
 * then, and that changeset follows the usual approvals. Two sources:
 * - a point in time, read from the value history (which is append-only, so every past state is still there);
 * - a backup file, for when the history itself is not trusted or comes from another installation.
 */
@Injectable()
export class RestoreService {
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(KEYRING) private readonly keyring: Keyring,
    private readonly changesets: ChangesetsService,
    private readonly perms: PermissionsService,
    private readonly backups: BackupService,
    private readonly audit: AuditService,
  ) {}

  /** Latest version per key, optionally as of a moment, with secrets decrypted (only to compare and re-encrypt). */
  private latest(versions: Version[], blobs: Map<string, SecretBlob>): Map<string, Val> {
    const sorted = [...versions].sort((a, b) => b.version - a.version);
    const out = new Map<string, Val>();
    for (const v of sorted) {
      const k = key(v);
      if (out.has(k)) continue;
      let value: unknown = v.valuePlain;
      if (v.valueSecretId) {
        const b = blobs.get(v.valueSecretId);
        if (!b) throw new BadRequestException("A secret value is missing from the data");
        value = decryptSecret(b, this.keyring, secretAad(v.siteId, v.definitionId, v.instanceType, v.locale));
      }
      out.set(k, { siteId: v.siteId, definitionId: v.definitionId, instanceType: v.instanceType, locale: v.locale, value });
    }
    return out;
  }

  private async dbVersions(siteIds: string[], at?: Date) {
    const versions = await this.db.select().from(preferenceValueVersions).where(and(
      inArray(preferenceValueVersions.siteId, siteIds), at ? lte(preferenceValueVersions.createdAt, at) : undefined,
    )).orderBy(desc(preferenceValueVersions.version));
    const ids = versions.map((v) => v.valueSecretId).filter((x): x is string => !!x);
    const blobs = ids.length ? await this.db.select().from(secretBlobs).where(inArray(secretBlobs.id, ids)) : [];
    return { versions, blobs: new Map(blobs.map((b) => [b.id, b as SecretBlob])) };
  }

  private async scopeSites(actorId: string, siteId?: string): Promise<string[]> {
    const all = await this.db.select().from(sites);
    const ids = siteId ? all.filter((s) => s.id === siteId).map((s) => s.id) : all.map((s) => s.id);
    if (siteId && !ids.length) throw new BadRequestException("Unknown site");
    const visible: string[] = [];
    for (const id of ids) if (await this.perms.canSeeSite(actorId, id)) visible.push(id);
    return visible;
  }

  /** Compares the target state with now and, unless dry, writes the differences into a new changeset. */
  private async plan(actorId: string, request: {
    siteIds: string[]; target: Map<string, Val>; title: string; dryRun: boolean; audit: Record<string, unknown>;
    revertsChangesetId?: string; auditAction?: string;
  }): Promise<RestorePlan> {
    const { siteIds, target, title, dryRun, audit } = request;
    if (!(await this.perms.can(actorId, "restore"))) throw new ForbiddenException("Going back to an earlier state needs the restore permission");
    const nowData = await this.dbVersions(siteIds);
    const now = this.latest(nowData.versions, nowData.blobs);
    const defs = await this.db.select().from(preferenceDefinitions);
    const defById = new Map<string, Def>(defs.map((d) => [d.id, d]));
    const grants = await this.perms.grantsFor(actorId);
    const inScope = new Set(siteIds);

    const items: ItemInput[] = [];
    const r: RestorePlan = { changes: 0, cleared: 0, denied: 0, missing: 0, bySite: [], changesetId: null };
    const per = new Map<string, number>();
    const consider = (v: Val, value: unknown, clearing: boolean) => {
      const def = defById.get(v.definitionId);
      if (!def || !inScope.has(v.siteId)) { r.missing++; return; }
      // Backups taken before a driver fix could hold "5" as 5: text preferences always get text back.
      if (value !== null && value !== undefined && TEXT_TYPES.has(def.valueType) && typeof value !== "string") value = typeof value === "object" ? JSON.stringify(value) : String(value);
      if (!grants.some((g) => grantAllows(g, "edit", { siteId: v.siteId, groupId: def.groupId, instanceType: v.instanceType }))) { r.denied++; return; }
      items.push({ siteId: v.siteId, definitionId: v.definitionId, instanceType: v.instanceType, locale: v.locale, value: value ?? null });
      r.changes++; if (clearing) r.cleared++;
      per.set(v.siteId, (per.get(v.siteId) ?? 0) + 1);
    };
    for (const [k, then] of target) {
      if (!inScope.has(then.siteId)) continue;
      const cur = now.get(k);
      if (cur && same(cur.value, then.value)) continue;
      if (!cur && (then.value === null || then.value === undefined)) continue;
      consider(then, then.value, false);
    }
    for (const [k, cur] of now) {
      if (target.has(k) || cur.value === null || cur.value === undefined) continue;
      consider(cur, null, true);
    }
    r.bySite = [...per.entries()].map(([siteId, changes]) => ({ siteId, changes }));
    if (!dryRun && items.length) {
      r.changesetId = await this.createChangeset(actorId, {
        title, items, details: { ...audit, changes: r.changes, cleared: r.cleared },
        revertsChangesetId: request.revertsChangesetId, auditAction: request.auditAction,
      });
    }
    return r;
  }

  private async createChangeset(actorId: string, draft: { title: string; items: ItemInput[]; details: Record<string, unknown>; revertsChangesetId?: string; auditAction?: string }): Promise<string> {
    const changeset = await this.changesets.create(actorId, draft.title);
    try {
      if (draft.revertsChangesetId) await this.db.update(changesets).set({ revertsChangesetId: draft.revertsChangesetId }).where(eq(changesets.id, changeset.id));
      await this.changesets.setItems(actorId, changeset.id, draft.items, "changeset.items_restored");
    } catch (error) { await this.changesets.discard(actorId, changeset.id).catch(() => undefined); throw error; }
    await this.audit.record({ actorId, action: draft.auditAction ?? "restore.changeset_created", target: changeset.id, details: draft.details });
    return changeset.id;
  }

  /** "Time machine": the values as they were at `at`, read from the history. */
  async pointInTime(actorId: string, at: Date, opts: { siteId?: string; dryRun: boolean; title: string }): Promise<RestorePlan> {
    if (Number.isNaN(at.getTime())) throw new BadRequestException("Invalid date");
    if (at.getTime() > Date.now()) throw new BadRequestException("The date is in the future");
    if (!(await this.perms.can(actorId, "restore"))) throw new ForbiddenException("Going back to an earlier state needs the restore permission");
    const siteIds = await this.scopeSites(actorId, opts.siteId);
    if (!siteIds.length) return { changes: 0, cleared: 0, denied: 0, missing: 0, bySite: [], changesetId: null };
    const then = await this.dbVersions(siteIds, at);
    return this.plan(actorId, { siteIds, target: this.latest(then.versions, then.blobs), title: opts.title, dryRun: opts.dryRun, audit: { from: "history", at: at.toISOString(), siteId: opts.siteId ?? null } });
  }

  /** What a published changeset wrote, with the full history of its sites; every one of those sites must be visible. */
  private async revertSources(actorId: string, changesetId: string) {
    const written = await this.db.select().from(preferenceValueVersions).where(eq(preferenceValueVersions.changesetId, changesetId));
    const siteIds = [...new Set(written.map((v) => v.siteId))];
    for (const siteId of siteIds) {
      if (!(await this.perms.canSeeSite(actorId, siteId))) throw new ForbiddenException("This changeset touches a site you can't see");
    }
    const history = siteIds.length ? await this.dbVersions(siteIds) : { versions: [] as Version[], blobs: new Map<string, SecretBlob>() };
    return { written, siteIds, ...history };
  }

  private async overwritesOf(written: Version[], versions: Version[]): Promise<OverwrittenValue[]> {
    const newestByKey = new Map<string, Version>();
    for (const version of versions) if (!newestByKey.has(key(version))) newestByKey.set(key(version), version);
    const overwritten = written.map((w) => newestByKey.get(key(w))!).filter((newest, index) => newest.version > written[index]!.version);
    const changesetIds = [...new Set(overwritten.map((v) => v.changesetId).filter((id): id is string => !!id))];
    const titles = changesetIds.length ? await this.db.select({ id: changesets.id, title: changesets.title }).from(changesets).where(inArray(changesets.id, changesetIds)) : [];
    const titleById = new Map(titles.map((t) => [t.id, t.title]));
    return overwritten.map((v) => ({
      siteId: v.siteId, definitionId: v.definitionId, instanceType: v.instanceType, locale: v.locale,
      changesetId: v.changesetId, changesetTitle: v.changesetId ? titleById.get(v.changesetId) ?? null : null,
      isSecret: !!v.valueSecretId, lostValue: v.valueSecretId ? null : v.valuePlain,
    }));
  }

  /** What a published changeset replaced, for its before → after record. A secret only says that one was set. */
  async valuesBefore(actorId: string, changesetId: string) {
    const { written, versions } = await this.revertSources(actorId, changesetId);
    return written.map((writtenVersion) => previousVersion(versions, writtenVersion)).filter((v): v is Version => !!v)
      .map((v) => ({ siteId: v.siteId, definitionId: v.definitionId, instanceType: v.instanceType, locale: v.locale, value: v.valueSecretId ? null : v.valuePlain, secret: !!v.valueSecretId }));
  }

  /** Values written after the changeset that reverting it would replace; read live, so it stays true until the revert is published. */
  async revertOverwrites(actorId: string, changesetId: string): Promise<OverwrittenValue[]> {
    const { written, versions } = await this.revertSources(actorId, changesetId);
    return this.overwritesOf(written, versions);
  }

  /**
   * Undoes a published changeset: a new draft that puts back, for every value it wrote, the version just before it
   * (or clears it when there was none). Later changes to the same values are overwritten and listed. All or nothing:
   * a revert that left out values you can't edit would mark the changeset rolled back while it is still half in place.
   */
  async revert(actorId: string, changesetId: string, opts: { dryRun: boolean }): Promise<RestorePlan & { overwritten: OverwrittenValue[] }> {
    if (!(await this.perms.can(actorId, "restore"))) throw new ForbiddenException("Reverting a changeset needs the restore permission");
    const original = await this.changesets.get(changesetId);
    if (original.status !== "published") throw new ConflictException("Only a published changeset can be reverted");
    const [open] = await this.db.select({ id: changesets.id }).from(changesets)
      .where(and(eq(changesets.revertsChangesetId, changesetId), inArray(changesets.status, [...OPEN_STATUSES])));
    if (open) throw new ConflictException("A revert of this changeset is already open");

    const { written, siteIds, versions, blobs } = await this.revertSources(actorId, changesetId);
    const target = this.latest(versions, blobs);
    for (const writtenVersion of written) {
      let writtenKey = key(writtenVersion);
      let previous = previousVersion(versions, writtenVersion);
      if (previous) target.set(writtenKey, this.latest([previous], blobs).get(writtenKey)!);
      else target.delete(writtenKey);
    }
    const overwritten = await this.overwritesOf(written, versions);
    const request = {
      siteIds, target, title: `Revert: ${original.title}`.slice(0, 200), revertsChangesetId: changesetId, auditAction: "changeset.revert_created",
      audit: { revertsChangesetId: changesetId, overwritten: overwritten.length },
    };
    const preview = await this.plan(actorId, { ...request, dryRun: true });
    const uncovered = preview.denied + preview.missing;
    if (uncovered) throw new ForbiddenException(`${uncovered} values of this changeset are outside what you can edit, or no longer exist: it can't be reverted in full`);
    const result = opts.dryRun ? preview : await this.plan(actorId, { ...request, dryRun: false });
    return { ...result, overwritten };
  }

  /**
   * Published changesets whose expiry has come: each gets a revert draft, created as its author with the usual checks,
   * that is then approved like any other. Claimed first so two runs can't both act; handled once, even when it fails.
   */
  async revertExpired(now = new Date()): Promise<ExpiryRun[]> {
    const due = await this.db.select().from(changesets).where(and(
      inArray(changesets.status, ["published", "rolled_back"]), lte(changesets.expiresAt, now), isNull(changesets.expiryHandledAt),
    ));
    const runs: ExpiryRun[] = [];
    for (let expired of due) {
      let claimed = await this.db.update(changesets).set({ expiryHandledAt: now })
        .where(and(eq(changesets.id, expired.id), isNull(changesets.expiryHandledAt))).returning({ id: changesets.id });
      if (!claimed.length) continue;
      let run = await this.revertOnExpiry(expired);
      await this.audit.record({ actorId: expired.authorId, action: "changeset.expired", target: expired.id, details: { revertChangesetId: run.revertChangesetId, error: run.error } });
      runs.push(run);
    }
    return runs;
  }

  private async revertOnExpiry({ id, authorId, status }: typeof changesets.$inferSelect): Promise<ExpiryRun> {
    if (status === "rolled_back") return { id, revertChangesetId: null, error: "Already rolled back: nothing to revert" };
    try {
      const plan = await this.revert(authorId, id, { dryRun: false });
      if (!plan.changesetId) return { id, revertChangesetId: null, error: "The values are already as they were before it: nothing to revert" };
      return { id, revertChangesetId: plan.changesetId };
    } catch (error) {
      return { id, revertChangesetId: null, error: (error as Error).message };
    }
  }

  /** The values held in a backup file. */
  async fromBackup(actorId: string, backupId: string, opts: { siteId?: string; dryRun: boolean; title: string }): Promise<RestorePlan> {
    if (!(await this.perms.can(actorId, "restore"))) throw new ForbiddenException("Going back to an earlier state needs the restore permission");
    const { tables } = await this.backups.contents(backupId);
    const revive = (rows: Record<string, unknown>[] | undefined) => rows ?? [];
    const versions = revive(tables.preference_value_versions) as unknown as Version[];
    const blobs = new Map((revive(tables.secret_blobs) as unknown as (SecretBlob & { id: string })[]).map((b) => [b.id, b]));
    const siteIds = await this.scopeSites(actorId, opts.siteId);
    if (!siteIds.length) return { changes: 0, cleared: 0, denied: 0, missing: 0, bySite: [], changesetId: null };
    return this.plan(actorId, { siteIds, target: this.latest(versions, blobs), title: opts.title, dryRun: opts.dryRun, audit: { from: "backup", backupId, siteId: opts.siteId ?? null } });
  }
}
