import { ForbiddenException, Inject, Injectable } from "@nestjs/common";
import { desc, eq, inArray } from "drizzle-orm";
import { DB } from "../db/tokens";
import type { Database, InstanceType } from "../db/types";
import { preferenceDefinitions, preferenceValueVersions, secretBlobs, sites } from "../db/schema";
import { KEYRING } from "../crypto/tokens";
import { decryptSecret, type Keyring, type SecretBlob } from "../crypto/secrets";
import { PermissionsService } from "../permissions/permissions.service";
import { AuditService } from "../audit/audit.service";
import { ChangesetsService, secretAad } from "../changesets/changesets.service";
import { coerce, parseUpload, type ParsedDefinition } from "./parse";

export interface ImportChange {
  site: string; attributeId: string; groupId: string; instanceType: InstanceType; locale: string;
  from: unknown; to: unknown; secret: boolean; allowed: boolean;
}
export interface ImportReport {
  dryRun: boolean;
  changesetId: string | null;
  sitesNew: string[]; sitesExisting: string[];
  definitionsNew: string[];
  changes: ImportChange[];
  unchanged: number;
  unknown: { site: string; attributeId: string }[];
  invalid: { site: string; attributeId: string; instanceType: string; error: string }[];
  denied: number;
  skippedFiles: string[];
  warnings: string[];
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * Imports an SFCC site export. Sites and definitions missing here are created (admin only); values
 * never become current directly: they go into one draft changeset, through the usual approvals.
 */
@Injectable()
export class ImportService {
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(KEYRING) private readonly keyring: Keyring,
    private readonly perms: PermissionsService,
    private readonly audit: AuditService,
    private readonly changesets: ChangesetsService,
  ) {}

  async run(actorId: string, buf: Uint8Array, opts: { site?: string; dryRun: boolean; fileName?: string; ip?: string }): Promise<ImportReport> {
    const parsed = parseUpload(buf, opts.site);
    const isAdmin = await this.perms.can(actorId, "admin");

    const siteIds = parsed.sites.map((s) => s.sfccSiteId);
    const existingSites = siteIds.length ? await this.db.select().from(sites).where(inArray(sites.sfccSiteId, siteIds)) : [];
    const siteBySfcc = new Map(existingSites.map((s) => [s.sfccSiteId, s]));
    const sitesNew = parsed.sites.filter((s) => !siteBySfcc.has(s.sfccSiteId));

    const attrIds = [...new Set([...parsed.definitions.map((d) => d.attributeId), ...parsed.sites.flatMap((s) => s.values.map((v) => v.attributeId))])];
    const existingDefs = attrIds.length ? await this.db.select().from(preferenceDefinitions).where(inArray(preferenceDefinitions.attributeId, attrIds)) : [];
    const defByAttr = new Map<string, ParsedDefinition & { id?: string }>(existingDefs.map((d) => [d.attributeId, {
      id: d.id, attributeId: d.attributeId, groupId: d.groupId, valueType: d.valueType, localizable: d.localizable,
      enumValues: (d.enumValues as string[] | null) ?? null, isSecret: d.isSecret,
    }]));
    const warnings = [...parsed.warnings];
    const definitionsNew: ParsedDefinition[] = [];
    for (const d of parsed.definitions) {
      const ex = defByAttr.get(d.attributeId);
      if (!ex) { definitionsNew.push(d); defByAttr.set(d.attributeId, d); continue; }
      if (ex.valueType !== d.valueType) warnings.push(`${d.attributeId}: type ${d.valueType} in the file, ${ex.valueType} here. The definition here was kept.`);
    }
    if (sitesNew.length && !(await this.perms.can(actorId, "manage_sites"))) {
      throw new ForbiddenException(`The file holds sites that don't exist here (${sitesNew.map((s) => s.sfccSiteId).join(", ")}): creating them needs the manage sites permission`);
    }
    if (definitionsNew.length && !isAdmin) {
      throw new ForbiddenException("The file defines preferences that don't exist here: adding them needs the admin permission");
    }

    const report: ImportReport = {
      dryRun: opts.dryRun, changesetId: null,
      sitesNew: sitesNew.map((s) => s.sfccSiteId), sitesExisting: existingSites.map((s) => s.sfccSiteId),
      definitionsNew: definitionsNew.map((d) => d.attributeId),
      changes: [], unchanged: 0, unknown: [], invalid: [], denied: 0,
      skippedFiles: parsed.skipped, warnings,
    };

    // Create what's missing (not on a dry run), so values can point at it.
    if (!opts.dryRun) {
      for (const s of sitesNew) {
        const [row] = await this.db.insert(sites).values({ sfccSiteId: s.sfccSiteId, name: s.name ?? s.sfccSiteId }).returning();
        siteBySfcc.set(s.sfccSiteId, row!);
        await this.audit.record({ actorId, action: "site.created", target: row!.id, details: { sfccSiteId: s.sfccSiteId, via: "import" } });
      }
      if (definitionsNew.length) {
        const rows = await this.db.insert(preferenceDefinitions).values(definitionsNew.map((d) => ({ ...d, sourceHash: "import" }))).returning();
        for (const r of rows) defByAttr.set(r.attributeId, { ...defByAttr.get(r.attributeId)!, id: r.id });
      }
    }

    const toWrite: { siteId: string; definitionId: string; instanceType: InstanceType; locale: string; value: unknown }[] = [];
    for (const ps of parsed.sites) {
      const site = siteBySfcc.get(ps.sfccSiteId);
      const current = site ? await this.currentValues(site.id) : new Map<string, unknown>();
      for (const v of ps.values) {
        const def = defByAttr.get(v.attributeId);
        if (!def) { report.unknown.push({ site: ps.sfccSiteId, attributeId: v.attributeId }); continue; }
        const locale = def.localizable && v.locale !== "x-default" ? v.locale : "";
        const c = coerce(v.raw, def.valueType, def.enumValues);
        if ("error" in c) { report.invalid.push({ site: ps.sfccSiteId, attributeId: v.attributeId, instanceType: v.instanceType, error: c.error }); continue; }
        const key = `${def.id}|${v.instanceType}|${locale}`;
        const from = def.id ? current.get(key) : undefined;
        if (from !== undefined && same(from, c.value)) { report.unchanged++; continue; }
        const allowed = await this.perms.can(actorId, "edit", { siteId: site?.id, groupId: def.groupId, instanceType: v.instanceType });
        if (!allowed) report.denied++;
        report.changes.push({
          site: ps.sfccSiteId, attributeId: def.attributeId, groupId: def.groupId, instanceType: v.instanceType, locale,
          from: def.isSecret ? (from === undefined ? null : "••••••••") : from ?? null,
          to: def.isSecret ? "••••••••" : c.value, secret: def.isSecret, allowed,
        });
        if (allowed && site && def.id) toWrite.push({ siteId: site.id, definitionId: def.id, instanceType: v.instanceType, locale, value: c.value });
      }
    }

    if (!opts.dryRun && toWrite.length) {
      const stamp = new Date().toISOString().slice(0, 16).replace("T", " ");
      const cs = await this.changesets.create(actorId, `Import ${opts.fileName ?? "XML"} · ${stamp}`);
      for (const w of toWrite) await this.changesets.setItem(actorId, cs.id, w);
      report.changesetId = cs.id;
    }
    if (!opts.dryRun) {
      await this.audit.record({
        actorId, action: "import.xml", target: report.changesetId ?? undefined, ip: opts.ip,
        details: {
          file: opts.fileName ?? null, sitesNew: report.sitesNew, definitionsNew: report.definitionsNew.length,
          changes: toWrite.length, unchanged: report.unchanged, unknown: report.unknown.length, invalid: report.invalid.length,
        },
      });
    }
    return report;
  }

  /** Current value per key, secrets decrypted only to compare them (never returned). */
  private async currentValues(siteId: string): Promise<Map<string, unknown>> {
    const rows = await this.db.select({ v: preferenceValueVersions, b: secretBlobs })
      .from(preferenceValueVersions)
      .leftJoin(secretBlobs, eq(secretBlobs.id, preferenceValueVersions.valueSecretId))
      .where(eq(preferenceValueVersions.siteId, siteId))
      .orderBy(desc(preferenceValueVersions.version));
    const out = new Map<string, unknown>();
    for (const { v, b } of rows) {
      const key = `${v.definitionId}|${v.instanceType}|${v.locale}`;
      if (out.has(key)) continue;
      out.set(key, b ? decryptSecret(b as SecretBlob, this.keyring, secretAad(v.siteId, v.definitionId, v.instanceType, v.locale)) : v.valuePlain);
    }
    return out;
  }
}
