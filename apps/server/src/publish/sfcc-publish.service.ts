import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { desc, eq, inArray } from "drizzle-orm";
import { DB } from "../db/tokens";
import type { Database, InstanceType } from "../db/types";
import { changesetItems, environments, preferenceDefinitions, publications, secretBlobs, sites } from "../db/schema";
import { KEYRING } from "../crypto/tokens";
import { decryptSecret, type Keyring, type SecretBlob } from "../crypto/secrets";
import { ChangesetsService, secretAad, type PushOutcome } from "../changesets/changesets.service";
import { EnvironmentsService } from "../environments/environments.service";
import { PermissionsService } from "../permissions/permissions.service";
import { AuditService } from "../audit/audit.service";
import { BackupService } from "../backup/backup.service";
import { deepEqual } from "../drift/compare";
import { isMaskedPassword, SfccError } from "../sfcc/client";

/**
 * Which instance types' values each kind of connection receives. Production values go to staging and reach production
 * through SFCC replication; production itself is never written.
 */
export const WRITTEN_ON: Record<InstanceType, InstanceType[]> = {
  development: ["development"],
  sandbox: ["development"],
  staging: ["development", "staging", "production"],
  production: [],
};

/** What happened to one preference group. Before-values of secrets are never kept, only whether they were set. */
export interface PushedGroup {
  site: string; groupId: string; instanceType: InstanceType; attributes: string[];
  before?: Record<string, unknown>; verified?: boolean; mismatched?: string[]; error?: string;
}

/**
 * Sends the values of a published changeset to one SFCC connection: for each preference group it reads what SFCC holds,
 * writes the new values (PATCH), then reads again to check them.
 */
@Injectable()
export class SfccPublishService {
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(KEYRING) private readonly keyring: Keyring,
    private readonly changesets: ChangesetsService,
    private readonly environments: EnvironmentsService,
    private readonly perms: PermissionsService,
    private readonly audit: AuditService,
    private readonly backups: BackupService,
  ) {}

  async push(actorId: string, changesetId: string, environmentId: string) {
    const cs = await this.changesets.get(changesetId);
    if (cs.status !== "published") throw new ConflictException("Only a published changeset can be sent to SFCC");
    const [env] = await this.db.select().from(environments).where(eq(environments.id, environmentId));
    if (!env) throw new NotFoundException();
    if (!env.writable || !WRITTEN_ON[env.kind].length) throw new BadRequestException("This connection is read-only: production gets its values from staging by replication");
    const items = (await this.db.select().from(changesetItems).where(eq(changesetItems.changesetId, changesetId)))
      .filter((i) => WRITTEN_ON[env.kind].includes(i.instanceType));
    if (!items.length) throw new BadRequestException("Nothing in this changeset goes to this kind of instance");
    const defs = await this.db.select().from(preferenceDefinitions).where(inArray(preferenceDefinitions.id, [...new Set(items.map((i) => i.definitionId))]));
    const defById = new Map(defs.map((d) => [d.id, d]));
    if (!(await this.perms.canAll(actorId, "publish", items.map((i) => ({ siteId: i.siteId, groupId: defById.get(i.definitionId)!.groupId, instanceType: i.instanceType }))))) {
      throw new ForbiddenException("Publish permission is required on every preference sent");
    }
    const siteById = new Map((await this.db.select().from(sites)).map((s) => [s.id, s]));
    const client = await this.environments.clientFor(environmentId);
    const backup = await this.backups.create("pre_publish", actorId);
    const [publication] = await this.db.insert(publications).values({
      changesetId, environmentId, channel: "direct", status: "running", preBackupId: backup.id, startedAt: new Date(),
    }).returning();

    // ponytail: localized values stay out until SFCC's shape for them is checked on a real instance.
    const skippedLocalized = items.filter((i) => i.locale !== "").length;
    const groups = await this.groupByPreferenceGroup(items.filter((x) => x.locale === ""), defById);

    const log: PushedGroup[] = [];
    for (const g of groups.values()) {
      let site = siteById.get(g.siteId)!.sfccSiteId;
      let entry: PushedGroup = { site, groupId: g.groupId, instanceType: g.instanceType, attributes: Object.keys(g.values).sort() };
      try {
        let before = await client.getPreferences(site, g.groupId, g.instanceType);
        entry.before = Object.fromEntries(entry.attributes.map((a) => [a, g.secrets.has(a) ? (before[a] === undefined || before[a] === null || before[a] === "" ? "(empty)" : "(set)") : before[a] ?? null]));
        await client.patchPreferences(site, g.groupId, g.instanceType, g.values);
        let after = await client.getPreferences(site, g.groupId, g.instanceType);
        entry.mismatched = entry.attributes.filter((a) => !(isMaskedPassword(after[a]) && g.secrets.has(a)) && !deepEqual(after[a] ?? null, g.values[a] ?? null));
        entry.verified = entry.mismatched.length === 0;
      } catch (e) {
        entry.error = e instanceof SfccError ? String(e.status) : "network";
      }
      log.push(entry);
    }

    const failed = log.filter((g) => g.error || g.verified === false).length;
    const [done] = await this.db.update(publications).set({
      status: failed ? "failed" : "succeeded", finishedAt: new Date(), log: { groups: log, skippedLocalized },
    }).where(eq(publications.id, publication!.id)).returning();
    await this.audit.record({ actorId, action: failed ? "changeset.push_failed" : "changeset.pushed", target: changesetId,
      details: { environmentId, publicationId: done!.id, groups: log.length, failed, skippedLocalized } });
    return done!;
  }

  /** Sends a just-published changeset to each connection in turn: a failure on one does not stop the others. */
  async pushToEach(actorId: string, changesetId: string, environmentIds: string[]): Promise<PushOutcome[]> {
    const nameById = new Map((await this.db.select({ id: environments.id, name: environments.name }).from(environments)).map((e) => [e.id, e.name]));
    const outcomes: PushOutcome[] = [];
    for (let environmentId of environmentIds) {
      let environment = nameById.get(environmentId) ?? environmentId;
      try {
        let publication = await this.push(actorId, changesetId, environmentId);
        outcomes.push(publication.status === "succeeded" ? { environment, ok: true }
          : { environment, ok: false, error: "Some preference groups were not written, or did not read back as sent" });
      } catch (e) {
        let error = (e as Error).message;
        await this.audit.record({ actorId, action: "changeset.push_failed", target: changesetId, details: { environmentId, error } });
        outcomes.push({ environment, ok: false, error });
      }
    }
    return outcomes;
  }

  private async groupByPreferenceGroup(items: (typeof changesetItems.$inferSelect)[], definitionById: Map<string, typeof preferenceDefinitions.$inferSelect>) {
    const groups = new Map<string, { siteId: string; groupId: string; instanceType: InstanceType; values: Record<string, unknown>; secrets: Set<string> }>();
    for (let item of items) {
      let definition = definitionById.get(item.definitionId)!;
      let key = `${item.siteId}|${definition.groupId}|${item.instanceType}`;
      let group = groups.get(key) ?? { siteId: item.siteId, groupId: definition.groupId, instanceType: item.instanceType, values: {}, secrets: new Set<string>() };
      if (item.valueSecretId) {
        let [blob] = await this.db.select().from(secretBlobs).where(eq(secretBlobs.id, item.valueSecretId));
        group.values[definition.attributeId] = decryptSecret(blob as SecretBlob, this.keyring, secretAad(item.siteId, item.definitionId, item.instanceType, item.locale));
        group.secrets.add(definition.attributeId);
      } else {
        group.values[definition.attributeId] = item.valuePlain;
        if (definition.isSecret) group.secrets.add(definition.attributeId);
      }
      groups.set(key, group);
    }
    return groups;
  }

  /** Past sends of the changeset, and the connections it can be sent to (name and kind only). */
  async list(actorId: string, changesetId: string) {
    // The log holds values read from SFCC: same rule as the changeset itself, every site must be visible.
    const siteIds = new Set((await this.db.select({ siteId: changesetItems.siteId }).from(changesetItems).where(eq(changesetItems.changesetId, changesetId))).map((r) => r.siteId));
    for (const siteId of siteIds) {
      if (!(await this.perms.canSeeSite(actorId, siteId))) throw new ForbiddenException("This changeset touches a site you can't see");
    }
    const sent = await this.db.select().from(publications).where(eq(publications.changesetId, changesetId)).orderBy(desc(publications.startedAt));
    const targets = (await this.db.select().from(environments))
      .filter((e) => e.writable && e.credentialsSecretId && WRITTEN_ON[e.kind].length)
      .map((e) => ({ id: e.id, name: e.name, kind: e.kind, receives: WRITTEN_ON[e.kind], lastTestOk: e.lastTestOk }));
    return { publications: sent, targets };
  }
}
