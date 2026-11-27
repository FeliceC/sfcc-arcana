import { ForbiddenException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { and, desc, eq } from "drizzle-orm";
import { DB } from "../db/tokens";
import type { Database, InstanceType } from "../db/types";
import { preferenceDefinitions, preferenceValueVersions, secretBlobs, users } from "../db/schema";
import { PermissionsService } from "../permissions/permissions.service";
import { AuditService } from "../audit/audit.service";
import { KEYRING } from "../crypto/tokens";
import { decryptSecret, type Keyring, type SecretBlob } from "../crypto/secrets";
import { secretAad } from "../changesets/changesets.service";

export interface CurrentValue {
  definitionId: string;
  attributeId: string;
  groupId: string;
  instanceType: InstanceType;
  locale: string;
  version: number;
  value: unknown;          // null for secrets
  secret: boolean;
  versionId: string;
}

@Injectable()
export class ValuesService {
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(KEYRING) private readonly keyring: Keyring,
    private readonly perms: PermissionsService,
    private readonly audit: AuditService,
  ) {}

  /** Latest version per key. Secret values are never returned here. */
  async current(siteId: string, instanceType?: InstanceType): Promise<CurrentValue[]> {
    const rows = await this.db
      .select({ v: preferenceValueVersions, d: preferenceDefinitions })
      .from(preferenceValueVersions)
      .innerJoin(preferenceDefinitions, eq(preferenceDefinitions.id, preferenceValueVersions.definitionId))
      .where(and(
        eq(preferenceValueVersions.siteId, siteId),
        instanceType ? eq(preferenceValueVersions.instanceType, instanceType) : undefined,
      ))
      .orderBy(desc(preferenceValueVersions.version));
    const seen = new Set<string>();
    const out: CurrentValue[] = [];
    for (const { v, d } of rows) {
      const key = `${v.definitionId}|${v.instanceType}|${v.locale}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        definitionId: d.id, attributeId: d.attributeId, groupId: d.groupId, instanceType: v.instanceType,
        locale: v.locale, version: v.version, value: d.isSecret ? null : v.valuePlain, secret: d.isSecret, versionId: v.id,
      });
    }
    return out;
  }

  async history(siteId: string, definitionId: string, instanceType: InstanceType, locale = "") {
    const rows = await this.db
      .select({ v: preferenceValueVersions, author: users.displayName, secret: preferenceDefinitions.isSecret })
      .from(preferenceValueVersions)
      .innerJoin(users, eq(users.id, preferenceValueVersions.createdBy))
      .innerJoin(preferenceDefinitions, eq(preferenceDefinitions.id, preferenceValueVersions.definitionId))
      .where(and(
        eq(preferenceValueVersions.siteId, siteId), eq(preferenceValueVersions.definitionId, definitionId),
        eq(preferenceValueVersions.instanceType, instanceType), eq(preferenceValueVersions.locale, locale),
      ))
      .orderBy(desc(preferenceValueVersions.version));
    return rows.map(({ v, author, secret }) => ({
      versionId: v.id, version: v.version, value: secret ? null : v.valuePlain, secret,
      author, reason: v.reason, changesetId: v.changesetId, createdAt: v.createdAt,
    }));
  }

  /** Requires `reveal_secret` on the scope. Every reveal is audited. */
  async revealSecret(actorId: string, versionId: string, ip?: string): Promise<string> {
    const [row] = await this.db
      .select({ v: preferenceValueVersions, d: preferenceDefinitions, b: secretBlobs })
      .from(preferenceValueVersions)
      .innerJoin(preferenceDefinitions, eq(preferenceDefinitions.id, preferenceValueVersions.definitionId))
      .innerJoin(secretBlobs, eq(secretBlobs.id, preferenceValueVersions.valueSecretId))
      .where(eq(preferenceValueVersions.id, versionId));
    if (!row) throw new NotFoundException("Secret not found");
    const { v, d, b } = row;
    if (!(await this.perms.can(actorId, "reveal_secret", { siteId: v.siteId, groupId: d.groupId, instanceType: v.instanceType }))) {
      await this.audit.record({ actorId, action: "secret.reveal_denied", target: versionId, ip });
      throw new ForbiddenException("No permission to reveal this secret");
    }
    const plain = decryptSecret(b as SecretBlob, this.keyring, secretAad(v.siteId, v.definitionId, v.instanceType, v.locale));
    await this.audit.record({ actorId, action: "secret.revealed", target: versionId, ip });
    return plain;
  }
}
