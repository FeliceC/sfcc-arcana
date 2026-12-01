import {
  BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException,
} from "@nestjs/common";
import { createHash, randomUUID } from "node:crypto";
import { and, arrayContains, count, desc, eq, inArray, isNotNull, lte, max, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { batches } from "../db/batch";
import { DB } from "../db/tokens";
import type { Database, InstanceType } from "../db/types";
import {
  approvalPolicies, approvals, changesetItems, changesets, environments, preferenceDefinitions,
  preferenceValueVersions, secretBlobs, users,
} from "../db/schema";
import { grantAllows, PermissionsService, type Scope } from "../permissions/permissions.service";
import { AuditService } from "../audit/audit.service";
import { KEYRING } from "../crypto/tokens";
import { encryptSecret, type Keyring } from "../crypto/secrets";
import { invalidValuesMessage, valueProblem } from "../values/validate-value";

export interface ItemInput {
  siteId: string;
  definitionId: string;
  instanceType: InstanceType;
  locale?: string;
  value: unknown;
}

type Changeset = typeof changesets.$inferSelect;
type Item = typeof changesetItems.$inferSelect;
type Policy = typeof approvalPolicies.$inferSelect;

/** What sending a published changeset to one SFCC connection gave, by connection name. */
export interface PushOutcome { environment: string; ok: boolean; error?: string }
type BeforePublish = (changesetId: string, actorId: string) => Promise<void>;
type SendToSfcc = (changesetId: string, actorId: string, environmentIds: string[]) => Promise<PushOutcome[]>;
export interface ScheduledRun { id: string; ok: boolean; error?: string; pushes?: PushOutcome[] }

/** Any edit sends a changeset back to draft: approvals lapse via the hash, and so does any schedule. */
const BACK_TO_DRAFT: Partial<Changeset> = { status: "draft", contentHash: null, scheduledAt: null, scheduledBy: null, pushEnvironmentIds: [], releaseTag: null };

/** A version tag as release pipelines name them, e.g. v24.3.0 or release/2026-12. */
export const ReleaseTag = z.string().regex(/^[A-Za-z0-9][\w.+\-/]{0,99}$/, "A release tag has letters, digits and . _ - + /, up to 100 characters");

const valueKeyOf = (item: Pick<Item, "siteId" | "definitionId" | "instanceType" | "locale">) =>
  `${item.siteId}|${item.definitionId}|${item.instanceType}|${item.locale}`;

export const secretAad = (siteId: string, definitionId: string, instanceType: string, locale: string) =>
  `pref:${siteId}:${definitionId}:${instanceType}:${locale}`;

const DEFAULT_REQUIRED = Number(process.env.ARCANA_DEFAULT_REQUIRED_APPROVALS ?? "1");

export function policyMatches(p: Policy, s: Required<Pick<Scope, "siteId" | "groupId" | "instanceType">>): boolean {
  return (!p.siteId || p.siteId === s.siteId)
    && (!p.groupId || p.groupId === s.groupId)
    && (!p.instanceType || p.instanceType === s.instanceType);
}

/** Most restrictive rule wins: highest approval count, self-approval only if every matching policy allows it. */
export function effectivePolicy(policies: Policy[], scopes: Required<Pick<Scope, "siteId" | "groupId" | "instanceType">>[]) {
  const matching = policies.filter((p) => scopes.some((s) => policyMatches(p, s)));
  if (matching.length === 0) return { required: DEFAULT_REQUIRED, allowSelf: false };
  return {
    required: Math.max(...matching.map((p) => p.requiredApprovals)),
    allowSelf: matching.every((p) => p.allowSelfApproval),
  };
}

/** The expiry is approved with the values; without one the hash stays what it was before expiry existed. */
export function hashItems(items: Item[], expiresAt: Date | null = null): string {
  const norm = items
    .map((i) => [i.siteId, i.definitionId, i.instanceType, i.locale, i.valueSecretId ?? null, i.valuePlain ?? null])
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  const content = expiresAt ? { items: norm, expiresAt: expiresAt.toISOString() } : norm;
  return createHash("sha256").update(JSON.stringify(content)).digest("hex");
}

@Injectable()
export class ChangesetsService {
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(KEYRING) private readonly keyring: Keyring,
    private readonly perms: PermissionsService,
    private readonly audit: AuditService,
  ) {}

  /** `auditVia` names the origin in the audit entry only, where `proposedVia` also marks the changeset as an assistant's. */
  async create(actorId: string, title: string, proposedVia?: string, auditVia?: string): Promise<Changeset> {
    const [cs] = await this.db.insert(changesets).values({ title, authorId: actorId, proposedVia: proposedVia ?? null }).returning();
    const via = proposedVia ?? auditVia;
    await this.audit.record({ actorId, action: "changeset.created", target: cs!.id, details: { title, ...(via ? { via } : {}) } });
    return cs!;
  }

  async get(id: string) {
    const [cs] = await this.db.select().from(changesets).where(eq(changesets.id, id));
    if (!cs) throw new NotFoundException("Changeset not found");
    return cs;
  }

  /** The changeset with its author's display name, as the list shows it. */
  async getWithAuthor(id: string) {
    const [row] = await this.db.select({ c: changesets, author: users.displayName }).from(changesets)
      .innerJoin(users, eq(users.id, changesets.authorId)).where(eq(changesets.id, id));
    if (!row) throw new NotFoundException("Changeset not found");
    const [revert] = await this.db.select({ id: changesets.id, title: changesets.title }).from(changesets)
      .where(eq(changesets.revertsChangesetId, id)).orderBy(desc(changesets.createdAt)).limit(1);
    const [reverted] = row.c.revertsChangesetId
      ? await this.db.select({ id: changesets.id, title: changesets.title }).from(changesets).where(eq(changesets.id, row.c.revertsChangesetId))
      : [];
    return { ...row.c, author: row.author, revertedBy: revert ?? null, reverts: reverted ?? null };
  }

  async items(id: string): Promise<Item[]> {
    return this.db.select().from(changesetItems).where(eq(changesetItems.changesetId, id));
  }

  private async scopesOf(items: Item[]) {
    if (items.length === 0) return [];
    const defs = await this.db.select().from(preferenceDefinitions)
      .where(inArray(preferenceDefinitions.id, [...new Set(items.map((i) => i.definitionId))]));
    const groupOf = new Map(defs.map((d) => [d.id, d.groupId]));
    return items.map((i) => ({ siteId: i.siteId, groupId: groupOf.get(i.definitionId)!, instanceType: i.instanceType }));
  }

  /** Adds or replaces a value. Any edit sends the changeset back to draft; earlier approvals lapse via the hash. */
  async setItem(actorId: string, changesetId: string, input: ItemInput): Promise<void> {
    const cs = await this.get(changesetId);
    if (cs.authorId !== actorId) throw new ForbiddenException("Only the author can edit a changeset");
    if (cs.status === "published" || cs.status === "rolled_back") throw new ConflictException(`Changeset is ${cs.status}`);
    const [def] = await this.db.select().from(preferenceDefinitions).where(eq(preferenceDefinitions.id, input.definitionId));
    if (!def) throw new BadRequestException("Unknown preference");
    const locale = input.locale ?? "";
    if (!(await this.perms.can(actorId, "edit", { siteId: input.siteId, groupId: def.groupId, instanceType: input.instanceType }))) {
      throw new ForbiddenException("No edit permission for this preference");
    }
    const problem = valueProblem(def, input.value);
    if (problem) throw new BadRequestException(problem);

    await this.db.transaction(async (tx) => {
      let valuePlain: unknown = input.value;
      let valueSecretId: string | null = null;
      if (def.isSecret) {
        if (typeof input.value !== "string") throw new BadRequestException("Secret values must be strings");
        const blob = encryptSecret(input.value, this.keyring, secretAad(input.siteId, def.id, input.instanceType, locale));
        const [row] = await tx.insert(secretBlobs).values(blob).returning({ id: secretBlobs.id });
        valueSecretId = row!.id;
        valuePlain = null;
      }
      await tx.delete(changesetItems).where(and(
        eq(changesetItems.changesetId, changesetId), eq(changesetItems.siteId, input.siteId),
        eq(changesetItems.definitionId, def.id), eq(changesetItems.instanceType, input.instanceType),
        eq(changesetItems.locale, locale),
      ));
      await tx.insert(changesetItems).values({
        changesetId, siteId: input.siteId, definitionId: def.id, instanceType: input.instanceType,
        locale, valuePlain, valueSecretId,
      });
      await tx.update(changesets).set(BACK_TO_DRAFT).where(eq(changesets.id, changesetId));
    });
    await this.audit.record({
      actorId, action: "changeset.item_set", target: changesetId,
      details: { siteId: input.siteId, definitionId: def.id, instanceType: input.instanceType, locale, secret: def.isSecret },
    });
  }

  /**
   * Many values at once (imports, time machine): one transaction, permissions read once, one audit entry.
   * Same rules as setItem: author only, edit permission on each value, values that fit their type, back to draft.
   */
  async setItems(actorId: string, changesetId: string, inputs: ItemInput[], auditAction = "changeset.items_set"): Promise<void> {
    const cs = await this.get(changesetId);
    if (cs.authorId !== actorId) throw new ForbiddenException("Only the author can edit a changeset");
    if (cs.status === "published" || cs.status === "rolled_back") throw new ConflictException(`Changeset is ${cs.status}`);
    if (!inputs.length) return;
    const defs = await this.db.select().from(preferenceDefinitions)
      .where(inArray(preferenceDefinitions.id, [...new Set(inputs.map((i) => i.definitionId))]));
    const defById = new Map(defs.map((d) => [d.id, d]));
    const gs = await this.perms.grantsFor(actorId);
    const problems: string[] = [];
    for (const i of inputs) {
      const def = defById.get(i.definitionId);
      if (!def) throw new BadRequestException("Unknown preference");
      if (!gs.some((g) => grantAllows(g, "edit", { siteId: i.siteId, groupId: def.groupId, instanceType: i.instanceType }))) {
        throw new ForbiddenException(`No edit permission for ${def.attributeId}`);
      }
      const problem = valueProblem(def, i.value);
      if (problem) problems.push(problem);
    }
    if (problems.length) throw new BadRequestException(invalidValuesMessage(problems));
    await this.db.transaction(async (tx) => {
      for (const batch of batches(inputs)) {
        let blobs: (typeof secretBlobs.$inferInsert)[] = [];
        let items = batch.map((i) => {
          const def = defById.get(i.definitionId)!;
          const locale = i.locale ?? "";
          if (!def.isSecret || i.value === null) return { changesetId, siteId: i.siteId, definitionId: def.id, instanceType: i.instanceType, locale, valuePlain: i.value, valueSecretId: null };
          const blob = { id: randomUUID(), ...encryptSecret(i.value as string, this.keyring, secretAad(i.siteId, def.id, i.instanceType, locale)) };
          blobs.push(blob);
          return { changesetId, siteId: i.siteId, definitionId: def.id, instanceType: i.instanceType, locale, valuePlain: null, valueSecretId: blob.id };
        });
        if (blobs.length) await tx.insert(secretBlobs).values(blobs);
        // The same key twice in one call keeps the last value, as the old delete-then-insert did.
        items = [...new Map(items.map((x) => [`${x.siteId}|${x.definitionId}|${x.instanceType}|${x.locale}`, x])).values()];
        await tx.insert(changesetItems).values(items).onConflictDoUpdate({
          target: [changesetItems.changesetId, changesetItems.siteId, changesetItems.definitionId, changesetItems.instanceType, changesetItems.locale],
          set: { valuePlain: sql`excluded.value_plain`, valueSecretId: sql`excluded.value_secret_id` },
        });
      }
      await tx.update(changesets).set(BACK_TO_DRAFT).where(eq(changesets.id, changesetId));
    });
    await this.audit.record({ actorId, action: auditAction, target: changesetId, details: { items: inputs.length } });
  }

  /** Removes items (e.g. values that turned out equal to the current ones). Same effect as an edit: back to draft. */
  async removeItems(actorId: string, changesetId: string, itemIds: string[]): Promise<number> {
    const cs = await this.get(changesetId);
    if (cs.authorId !== actorId) throw new ForbiddenException("Only the author can edit a changeset");
    if (cs.status === "published" || cs.status === "rolled_back") throw new ConflictException(`Changeset is ${cs.status}`);
    if (!itemIds.length) return 0;
    const n = await this.db.transaction(async (tx) => {
      const gone = await tx.delete(changesetItems)
        .where(and(eq(changesetItems.changesetId, changesetId), inArray(changesetItems.id, itemIds)))
        .returning({ blob: changesetItems.valueSecretId });
      const blobs = gone.map((g) => g.blob).filter((b): b is string => !!b);
      if (blobs.length) await tx.delete(secretBlobs).where(inArray(secretBlobs.id, blobs));
      await tx.update(changesets).set(BACK_TO_DRAFT).where(eq(changesets.id, changesetId));
      return gone.length;
    });
    await this.audit.record({ actorId, action: "changeset.items_removed", target: changesetId, details: { items: n } });
    return n;
  }

  /** When the published values are undone: a revert draft is created then. Null clears it. Same effect as an edit: back to draft. */
  async setExpiry(actorId: string, changesetId: string, expiresAt: Date | null): Promise<Changeset> {
    const cs = await this.get(changesetId);
    if (cs.authorId !== actorId) throw new ForbiddenException("Only the author can set the expiry");
    if (cs.status !== "draft" && cs.status !== "rejected") throw new ConflictException("The expiry can only change on a draft or a rejected changeset");
    if (expiresAt && expiresAt.getTime() <= Date.now()) throw new BadRequestException("The expiry must be in the future");
    const [updated] = await this.db.update(changesets).set({ ...BACK_TO_DRAFT, expiresAt }).where(eq(changesets.id, changesetId)).returning();
    await this.audit.record({ actorId, action: "changeset.expiry_set", target: changesetId, details: { expiresAt: expiresAt?.toISOString() ?? null } });
    return updated!;
  }

  /** Throws away an unpublished changeset: its items, their encrypted values and its approvals. */
  async discard(actorId: string, changesetId: string): Promise<void> {
    const cs = await this.get(changesetId);
    if (cs.authorId !== actorId && !(await this.perms.can(actorId, "admin"))) throw new ForbiddenException("Only the author or an admin can discard a changeset");
    if (cs.status === "published" || cs.status === "rolled_back") throw new ConflictException("A published changeset is part of the history and can't be discarded");
    await this.db.transaction(async (tx) => {
      const gone = await tx.delete(changesetItems).where(eq(changesetItems.changesetId, changesetId)).returning({ blob: changesetItems.valueSecretId });
      const blobs = gone.map((g) => g.blob).filter((b): b is string => !!b);
      if (blobs.length) await tx.delete(secretBlobs).where(inArray(secretBlobs.id, blobs));
      await tx.delete(approvals).where(eq(approvals.changesetId, changesetId));
      await tx.delete(changesets).where(eq(changesets.id, changesetId));
    });
    await this.audit.record({ actorId, action: "changeset.discarded", target: changesetId, details: { title: cs.title } });
  }

  async submit(actorId: string, changesetId: string): Promise<Changeset> {
    const cs = await this.get(changesetId);
    if (cs.authorId !== actorId) throw new ForbiddenException("Only the author can submit");
    if (cs.status !== "draft" && cs.status !== "rejected") throw new ConflictException(`Changeset is ${cs.status}`);
    const items = await this.items(changesetId);
    if (items.length === 0) throw new BadRequestException("Changeset is empty");
    const policy = effectivePolicy(await this.db.select().from(approvalPolicies), await this.scopesOf(items));
    const status = policy.required === 0 ? "approved" : "in_review";
    const [updated] = await this.db.update(changesets)
      .set({ status, contentHash: hashItems(items, cs.expiresAt) })
      .where(eq(changesets.id, changesetId)).returning();
    await this.audit.record({ actorId, action: "changeset.submitted", target: changesetId, details: { status } });
    return updated!;
  }

  async review(actorId: string, changesetId: string, decision: "approved" | "rejected", comment?: string): Promise<Changeset> {
    const cs = await this.get(changesetId);
    if (cs.status !== "in_review") throw new ConflictException(`Changeset is ${cs.status}`);
    const items = await this.items(changesetId);
    const hash = hashItems(items, cs.expiresAt);
    if (hash !== cs.contentHash) throw new ConflictException("Changeset changed since submission");
    const scopes = await this.scopesOf(items);
    if (!(await this.perms.canAll(actorId, "approve", scopes))) {
      throw new ForbiddenException("Approve permission is required on every preference in the changeset");
    }
    const policy = effectivePolicy(await this.db.select().from(approvalPolicies), scopes);
    if (cs.authorId === actorId && !policy.allowSelf) throw new ForbiddenException("Self-approval is not allowed");

    await this.db.insert(approvals).values({ changesetId, approverId: actorId, decision, contentHash: hash, comment });
    let status: Changeset["status"] = "in_review";
    if (decision === "rejected") {
      status = "rejected";
    } else {
      const valid = await this.db.selectDistinct({ a: approvals.approverId }).from(approvals).where(and(
        eq(approvals.changesetId, changesetId), eq(approvals.contentHash, hash), eq(approvals.decision, "approved"),
      ));
      if (valid.length >= policy.required) status = "approved";
    }
    const [updated] = await this.db.update(changesets).set({ status }).where(eq(changesets.id, changesetId)).returning();
    await this.audit.record({ actorId, action: `changeset.${decision}`, target: changesetId, details: { comment } });
    return updated!;
  }

  /** Makes the approved values current in the app. Pushing to SFCC is layered on top in step 3. */
  async publish(actorId: string, changesetId: string): Promise<Changeset> {
    const cs = await this.get(changesetId);
    if (cs.status !== "approved") throw new ConflictException(`Changeset is ${cs.status}`);
    const items = await this.items(changesetId);
    if (hashItems(items, cs.expiresAt) !== cs.contentHash) throw new ConflictException("Changeset changed since approval");
    if (cs.expiresAt && cs.expiresAt.getTime() <= Date.now()) throw new ConflictException("This changeset expired before it was published");
    if (!(await this.perms.canAll(actorId, "publish", await this.scopesOf(items)))) {
      throw new ForbiddenException("Publish permission is required on every preference in the changeset");
    }
    const updated = await this.db.transaction(async (tx) => {
      for (const i of items) {
        const [cur] = await tx.select({ v: max(preferenceValueVersions.version) }).from(preferenceValueVersions).where(and(
          eq(preferenceValueVersions.siteId, i.siteId), eq(preferenceValueVersions.definitionId, i.definitionId),
          eq(preferenceValueVersions.instanceType, i.instanceType), eq(preferenceValueVersions.locale, i.locale),
        ));
        await tx.insert(preferenceValueVersions).values({
          siteId: i.siteId, definitionId: i.definitionId, instanceType: i.instanceType, locale: i.locale,
          version: (cur?.v ?? 0) + 1, valuePlain: i.valuePlain, valueSecretId: i.valueSecretId,
          changesetId, createdBy: cs.authorId, reason: cs.title,
        });
      }
      const [u] = await tx.update(changesets).set({ status: "published" }).where(eq(changesets.id, changesetId)).returning();
      if (cs.revertsChangesetId) {
        await tx.update(changesets).set({ status: "rolled_back" })
          .where(and(eq(changesets.id, cs.revertsChangesetId), eq(changesets.status, "published")));
      }
      return u!;
    });
    await this.audit.record({ actorId, action: "changeset.published", target: changesetId, details: { items: items.length } });
    if (cs.revertsChangesetId) {
      await this.audit.record({ actorId, action: "changeset.rolled_back", target: cs.revertsChangesetId, details: { revertChangesetId: changesetId } });
    }
    return updated;
  }

  /** Schedules publication of an approved changeset. The scheduler re-checks everything at run time. */
  async schedule(actorId: string, changesetId: string, at: Date, environmentIds: string[] = []): Promise<Changeset> {
    const cs = await this.get(changesetId);
    if (cs.status !== "approved") throw new ConflictException("Only approved changesets can be scheduled");
    if (Number.isNaN(at.getTime()) || at.getTime() < Date.now() + 60_000) throw new BadRequestException("Pick a time at least one minute from now");
    if (cs.expiresAt && at.getTime() >= cs.expiresAt.getTime()) throw new BadRequestException("Pick a time before the changeset expires");
    if (!(await this.perms.canAll(actorId, "publish", await this.scopesOf(await this.items(changesetId))))) {
      throw new ForbiddenException("Publish permission is required on every preference in the changeset");
    }
    const targets = [...new Set(environmentIds)];
    await this.requirePushTargets(targets);
    const [u] = await this.db.update(changesets).set({ scheduledAt: at, scheduledBy: actorId, scheduleError: null, pushEnvironmentIds: targets, pushErrors: null, releaseTag: null })
      .where(eq(changesets.id, changesetId)).returning();
    await this.audit.record({ actorId, action: "changeset.scheduled", target: changesetId, details: { at: at.toISOString(), environmentIds: targets } });
    return u!;
  }

  async unschedule(actorId: string, changesetId: string): Promise<Changeset> {
    const cs = await this.get(changesetId);
    if (!cs.scheduledAt && !cs.releaseTag) throw new ConflictException("Changeset is not scheduled");
    if (cs.scheduledBy !== actorId && !(await this.perms.can(actorId, "admin"))) {
      throw new ForbiddenException("Only who scheduled it, or an admin, can cancel");
    }
    const [u] = await this.db.update(changesets).set({ scheduledAt: null, scheduledBy: null, pushEnvironmentIds: [], releaseTag: null }).where(eq(changesets.id, changesetId)).returning();
    await this.audit.record({ actorId, action: "changeset.unscheduled", target: changesetId });
    return u!;
  }

  /**
   * Publishes every changeset whose time has come, as the person who scheduled it.
   * publish() re-checks status, content hash and permissions, so a changeset edited
   * or a permission revoked after scheduling is not published: the error is kept on
   * the changeset and the schedule is cleared.
   */
  async runDue(now = new Date(), beforePublish?: BeforePublish, sendToSfcc?: SendToSfcc) {
    const due = await this.db.select().from(changesets)
      .where(and(isNotNull(changesets.scheduledAt), lte(changesets.scheduledAt, now)));
    const results: ScheduledRun[] = [];
    for (const cs of due) {
      // Claim it first so two runs can't both publish.
      let claimed = await this.db.update(changesets).set({ scheduledAt: null })
        .where(and(eq(changesets.id, cs.id), isNotNull(changesets.scheduledAt))).returning({ id: changesets.id });
      if (!claimed.length) continue;
      results.push(await this.publishScheduled(cs, beforePublish, sendToSfcc));
    }
    return results;
  }

  /**
   * Instead of a time: publishes when a release with this tag is deployed to this SFCC connection, then sends it there.
   * Refused while another changeset waits for the same release and changes one of the same values.
   */
  async waitForRelease(actorId: string, changesetId: string, releaseTag: string, environmentId: string): Promise<Changeset> {
    const cs = await this.get(changesetId);
    if (cs.status !== "approved") throw new ConflictException("Only approved changesets can wait for a release");
    const items = await this.items(changesetId);
    if (!(await this.perms.canAll(actorId, "publish", await this.scopesOf(items)))) {
      throw new ForbiddenException("Publish permission is required on every preference in the changeset");
    }
    await this.requirePushTargets([environmentId]);
    const keys = new Set(items.map(valueKeyOf));
    const waiting = await this.db.select({ title: changesets.title, item: changesetItems }).from(changesets)
      .innerJoin(changesetItems, eq(changesetItems.changesetId, changesets.id))
      .where(and(eq(changesets.releaseTag, releaseTag), arrayContains(changesets.pushEnvironmentIds, [environmentId]), ne(changesets.id, changesetId)));
    const clash = waiting.find((row) => keys.has(valueKeyOf(row.item)));
    if (clash) throw new ConflictException(`"${clash.title}" already waits for ${releaseTag} on this connection and changes the same preference`);
    const [u] = await this.db.update(changesets).set({
      releaseTag, pushEnvironmentIds: [environmentId], scheduledBy: actorId, scheduledAt: null, scheduleError: null, pushErrors: null,
    }).where(eq(changesets.id, changesetId)).returning();
    await this.audit.record({ actorId, action: "changeset.waiting_for_release", target: changesetId, details: { releaseTag, environmentId } });
    return u!;
  }

  /**
   * The release signal: publishes every changeset waiting for this tag on this connection, in approval order, each as
   * who set the wait and with the same checks as a scheduled run. The signal itself authorizes nothing.
   */
  async publishReleased(releaseTag: string, environmentId: string, beforePublish?: BeforePublish, sendToSfcc?: SendToSfcc) {
    // Changesets that needed no approval have no approval row: their creation time stands in.
    const approvedAt = sql`coalesce((select max(${approvals.createdAt}) from ${approvals} where ${approvals.changesetId} = ${changesets.id} and ${approvals.decision} = 'approved'), ${changesets.createdAt})`;
    const waiting = await this.db.select().from(changesets)
      .where(and(eq(changesets.releaseTag, releaseTag), arrayContains(changesets.pushEnvironmentIds, [environmentId])))
      .orderBy(approvedAt);
    const results: ScheduledRun[] = [];
    for (let cs of waiting) {
      let claimed = await this.db.update(changesets).set({ releaseTag: null })
        .where(and(eq(changesets.id, cs.id), eq(changesets.releaseTag, releaseTag))).returning({ id: changesets.id });
      if (!claimed.length) continue;
      results.push(await this.publishScheduled(cs, beforePublish, sendToSfcc));
    }
    return results;
  }

  /** Publishes a claimed changeset as who scheduled it, then sends it to the connections they chose. */
  private async publishScheduled(cs: Changeset, beforePublish?: BeforePublish, sendToSfcc?: SendToSfcc): Promise<ScheduledRun> {
    const actor = cs.scheduledBy!;
    try {
      await beforePublish?.(cs.id, actor);
      await this.publish(actor, cs.id);
    } catch (e) {
      const error = (e as Error).message;
      await this.db.update(changesets).set({ scheduledBy: null, scheduleError: error }).where(eq(changesets.id, cs.id));
      await this.audit.record({ actorId: actor, action: "changeset.scheduled_failed", target: cs.id, details: { error } });
      return { id: cs.id, ok: false, error };
    }
    await this.db.update(changesets).set({ scheduledBy: null, scheduleError: null, pushErrors: null }).where(eq(changesets.id, cs.id));
    await this.audit.record({ actorId: actor, action: "changeset.scheduled_published", target: cs.id, details: cs.releaseTag ? { releaseTag: cs.releaseTag } : undefined });
    if (!sendToSfcc || !cs.pushEnvironmentIds.length) return { id: cs.id, ok: true };
    const pushes = await sendToSfcc(cs.id, actor, cs.pushEnvironmentIds);
    const pushErrors = pushes.filter((p) => !p.ok).map((p) => ({ environment: p.environment, error: p.error ?? "" }));
    if (pushErrors.length) {
      await this.db.update(changesets).set({ pushErrors }).where(eq(changesets.id, cs.id));
      await this.audit.record({ actorId: actor, action: "changeset.scheduled_failed", target: cs.id, details: {
        error: `Published, but sending to SFCC failed on ${pushErrors.map((p) => p.environment).join(", ")}`, pushes,
      } });
    }
    return { id: cs.id, ok: true, pushes };
  }

  /** The connections a changeset can be sent to once published: they must exist and accept writes. */
  private async requirePushTargets(environmentIds: string[]) {
    if (!environmentIds.length) return;
    const found = await this.db.select().from(environments).where(inArray(environments.id, environmentIds));
    if (found.length !== environmentIds.length) throw new BadRequestException("Unknown SFCC connection");
    const readOnly = found.find((e) => !e.writable || !e.credentialsSecretId);
    if (readOnly) throw new BadRequestException(`${readOnly.name} can't be written to`);
  }

  async list(limit = 100) {
    const rows = await this.db
      .select({ c: changesets, author: users.displayName })
      .from(changesets)
      .innerJoin(users, eq(users.id, changesets.authorId))
      .orderBy(desc(changesets.createdAt))
      .limit(limit);
    const counts = rows.length
      ? await this.db.select({ id: changesetItems.changesetId, n: count() }).from(changesetItems)
          .where(inArray(changesetItems.changesetId, rows.map((r) => r.c.id))).groupBy(changesetItems.changesetId)
      : [];
    const byId = new Map(counts.map((c) => [c.id, c.n]));
    return rows.map((r) => ({ ...r.c, author: r.author, itemCount: byId.get(r.c.id) ?? 0 }));
  }
}
