import { ForbiddenException, Inject, Injectable } from "@nestjs/common";
import { desc, eq, inArray } from "drizzle-orm";
import { zipSync, strToU8 } from "fflate";
import { DB } from "../db/tokens";
import type { Database } from "../db/types";
import { preferenceDefinitions, preferenceValueVersions, secretBlobs, sites } from "../db/schema";
import { KEYRING } from "../crypto/tokens";
import { decryptSecret, type Keyring, type SecretBlob } from "../crypto/secrets";
import { grantAllows, PermissionsService } from "../permissions/permissions.service";
import { AuditService } from "../audit/audit.service";
import { secretAad } from "../changesets/changesets.service";
import { buildPreferencesXml, type XmlValue } from "./xml";

export interface ExportResult {
  filename: string;
  contentType: string;
  data: Buffer;
  omittedSecrets: number;
}

@Injectable()
export class ExportService {
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(KEYRING) private readonly keyring: Keyring,
    private readonly perms: PermissionsService,
    private readonly audit: AuditService,
  ) {}

  /** Current values of one site as XmlValue rows. Secrets are included only with reveal_secret on their scope. */
  private async siteValues(userId: string, siteId: string): Promise<{ values: XmlValue[]; omitted: number }> {
    const rows = await this.db
      .select({ v: preferenceValueVersions, d: preferenceDefinitions })
      .from(preferenceValueVersions)
      .innerJoin(preferenceDefinitions, eq(preferenceDefinitions.id, preferenceValueVersions.definitionId))
      .where(eq(preferenceValueVersions.siteId, siteId))
      .orderBy(desc(preferenceValueVersions.version));
    const seen = new Set<string>();
    const latest = rows.filter(({ v }) => {
      const k = `${v.definitionId}|${v.instanceType}|${v.locale}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    const blobIds = latest.map(({ v }) => v.valueSecretId).filter((x): x is string => !!x);
    const blobs = blobIds.length ? await this.db.select().from(secretBlobs).where(inArray(secretBlobs.id, blobIds)) : [];
    const blobById = new Map(blobs.map((b) => [b.id, b]));
    const grants = await this.perms.grantsFor(userId);

    let omitted = 0;
    const values: XmlValue[] = [];
    for (const { v, d } of latest) {
      let value: unknown = v.valuePlain;
      if (d.isSecret) {
        const allowed = grants.some((g) => grantAllows(g, "reveal_secret", { siteId, groupId: d.groupId, instanceType: v.instanceType }));
        const blob = v.valueSecretId ? blobById.get(v.valueSecretId) : undefined;
        if (!allowed || !blob) { omitted++; continue; }
        value = decryptSecret(blob as SecretBlob, this.keyring, secretAad(v.siteId, v.definitionId, v.instanceType, v.locale));
      }
      values.push({ attributeId: d.attributeId, instanceType: v.instanceType, locale: v.locale, valueType: d.valueType, value });
    }
    return { values, omitted };
  }

  /** A zip laid out as a site import archive: <name>/sites/<siteId>/preferences.xml */
  async exportSites(userId: string, siteIds: string[] | "all", ip?: string): Promise<ExportResult> {
    const all = await this.db.select().from(sites);
    const chosen = siteIds === "all" ? all : all.filter((s) => siteIds.includes(s.id));
    const files: Record<string, Uint8Array> = {};
    const stamp = new Date().toISOString().replace(/[-:]/g, "").slice(0, 15);
    const root = `arcana_preferences_${stamp}`;
    let omitted = 0;
    for (const s of chosen) {
      if (!(await this.perms.canSeeSite(userId, s.id))) throw new ForbiddenException(`No access to site ${s.sfccSiteId}`);
      const r = await this.siteValues(userId, s.id);
      omitted += r.omitted;
      files[`${root}/sites/${s.sfccSiteId}/preferences.xml`] = strToU8(buildPreferencesXml(r.values));
    }
    const data = Buffer.from(zipSync(files, { level: 6 }));
    await this.audit.record({
      actorId: userId, action: "export.xml", ip,
      details: { sites: chosen.map((s) => s.sfccSiteId), omittedSecrets: omitted },
    });
    return { filename: `${root}.zip`, contentType: "application/zip", data, omittedSecrets: omitted };
  }
}
