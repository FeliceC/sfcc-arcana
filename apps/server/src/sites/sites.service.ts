import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { eq, inArray, isNotNull, and } from "drizzle-orm";
import { DB } from "../db/tokens";
import type { Database } from "../db/types";
import {
  approvalPolicies, approvals, changesetItems, changesets, driftReports, grants, preferenceDefinitions, preferenceValueVersions,
  publications, secretBlobs, sites,
} from "../db/schema";
import { PermissionsService } from "../permissions/permissions.service";
import { AuditService } from "../audit/audit.service";
import { BackupService } from "../backup/backup.service";

const SITE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
/** What the web app sends once the person has typed the confirmation phrase in their language. */
export const RESET_CONFIRMATION = "delete all data";

@Injectable()
export class SitesService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly perms: PermissionsService,
    private readonly audit: AuditService,
    private readonly backups: BackupService,
  ) {}

  private async require(actorId: string) {
    if (!(await this.perms.can(actorId, "manage_sites"))) throw new ForbiddenException("Needs the manage sites permission");
  }

  async create(actorId: string, input: { sfccSiteId: string; name?: string }) {
    await this.require(actorId);
    if (!SITE_ID_RE.test(input.sfccSiteId)) throw new BadRequestException("Site id: letters, digits, - and _ only, as in Business Manager");
    const [dup] = await this.db.select({ id: sites.id }).from(sites).where(eq(sites.sfccSiteId, input.sfccSiteId));
    if (dup) throw new ConflictException("A site with this id already exists");
    const [row] = await this.db.insert(sites).values({ sfccSiteId: input.sfccSiteId, name: input.name?.trim() || input.sfccSiteId }).returning();
    await this.audit.record({ actorId, action: "site.created", target: row!.id, details: { sfccSiteId: row!.sfccSiteId } });
    return row!;
  }

  /**
   * Deletes a site from sfcc-arcana (never from SFCC) with its values, history, pending changeset
   * items and site-scoped grants and rules. A backup is taken first, so it can be restored; the
   * audit log keeps the record. `confirm` must repeat the site id, as typed by the person.
   */
  async delete(actorId: string, id: string, confirm: string) {
    await this.require(actorId);
    const [site] = await this.db.select().from(sites).where(eq(sites.id, id));
    if (!site) throw new NotFoundException();
    if (confirm !== site.sfccSiteId) throw new BadRequestException("Type the site id exactly to confirm");
    const backup = await this.backups.create("pre_delete", actorId);
    const counts = await this.db.transaction(async (tx) => {
      const versionSecrets = await tx.select({ s: preferenceValueVersions.valueSecretId }).from(preferenceValueVersions)
        .where(and(eq(preferenceValueVersions.siteId, id), isNotNull(preferenceValueVersions.valueSecretId)));
      const itemSecrets = await tx.select({ s: changesetItems.valueSecretId }).from(changesetItems)
        .where(and(eq(changesetItems.siteId, id), isNotNull(changesetItems.valueSecretId)));
      const values = await tx.delete(preferenceValueVersions).where(eq(preferenceValueVersions.siteId, id)).returning({ id: preferenceValueVersions.id });
      const items = await tx.delete(changesetItems).where(eq(changesetItems.siteId, id)).returning({ id: changesetItems.id });
      const blobIds = [...versionSecrets, ...itemSecrets].map((r) => r.s!).filter(Boolean);
      if (blobIds.length) await tx.delete(secretBlobs).where(inArray(secretBlobs.id, blobIds));
      await tx.delete(grants).where(eq(grants.siteId, id));
      await tx.delete(approvalPolicies).where(eq(approvalPolicies.siteId, id));
      await tx.delete(sites).where(eq(sites.id, id));
      return { values: values.length, pendingItems: items.length, secrets: blobIds.length };
    });
    await this.audit.record({ actorId, action: "site.deleted", target: id, details: { sfccSiteId: site.sfccSiteId, name: site.name, backupId: backup.id, ...counts } });
    return { ok: true, backupId: backup.id, ...counts };
  }

  /**
   * Empties sfcc-arcana to start again: every site, preference definition, value and its history, changeset, approval,
   * publication record and drift report, the secrets they hold, and the grants and rules scoped to a site.
   * Kept: people, roles, global grants and rules, SFCC connections (and their secrets), settings, backups and the audit
   * log. A backup is taken first, so a full restore brings everything back.
   */
  async reset(actorId: string, confirm: string) {
    if (!(await this.perms.can(actorId, "admin"))) throw new ForbiddenException("Needs the admin permission");
    if (confirm !== RESET_CONFIRMATION) throw new BadRequestException("Type the confirmation phrase to go ahead");
    const backup = await this.backups.create("pre_delete", actorId);
    const counts = await this.db.transaction(async (tx) => {
      const versionSecrets = await tx.select({ s: preferenceValueVersions.valueSecretId }).from(preferenceValueVersions).where(isNotNull(preferenceValueVersions.valueSecretId));
      const itemSecrets = await tx.select({ s: changesetItems.valueSecretId }).from(changesetItems).where(isNotNull(changesetItems.valueSecretId));
      await tx.delete(approvals);
      await tx.delete(publications);
      await tx.delete(driftReports);
      const items = await tx.delete(changesetItems).returning({ id: changesetItems.id });
      const values = await tx.delete(preferenceValueVersions).returning({ id: preferenceValueVersions.id });
      const sets = await tx.delete(changesets).returning({ id: changesets.id });
      const blobIds = [...versionSecrets, ...itemSecrets].map((r) => r.s!).filter(Boolean);
      if (blobIds.length) await tx.delete(secretBlobs).where(inArray(secretBlobs.id, blobIds));
      await tx.delete(grants).where(isNotNull(grants.siteId));
      await tx.delete(approvalPolicies).where(isNotNull(approvalPolicies.siteId));
      const definitions = await tx.delete(preferenceDefinitions).returning({ id: preferenceDefinitions.id });
      const removedSites = await tx.delete(sites).returning({ id: sites.id });
      return { sites: removedSites.length, definitions: definitions.length, values: values.length, changesets: sets.length, pendingItems: items.length, secrets: blobIds.length };
    });
    await this.audit.record({ actorId, action: "data.reset", details: { backupId: backup.id, ...counts } });
    return { ok: true, backupId: backup.id, ...counts };
  }
}
