import { randomUUID } from "node:crypto";
import { ForbiddenException, Inject, Injectable } from "@nestjs/common";
import { batches } from "../db/batch";
import { eq, inArray } from "drizzle-orm";
import { DB } from "../db/tokens";
import type { Database, InstanceType } from "../db/types";
import { preferenceDefinitions, preferenceValueVersions, secretBlobs, sites } from "../db/schema";
import { KEYRING } from "../crypto/tokens";
import { encryptSecret, type Keyring } from "../crypto/secrets";
import { grantAllows, PermissionsService } from "../permissions/permissions.service";
import { AuditService } from "../audit/audit.service";
import { ChangesetsService, secretAad } from "../changesets/changesets.service";
import { currentValuesWithSecrets } from "../values/current-values";
import { coerce, notLoadedCollector, NotLoadedReason, parseUpload, type ImportInstance, type NotLoaded, type ParsedDefinition } from "./parse";

export interface ImportChange {
  site: string; attributeId: string; groupId: string; instanceType: InstanceType; locale: string;
  from: unknown; to: unknown; secret: boolean; allowed: boolean;
  /** No value here yet: with a baseline import it becomes current at once (what SFCC already holds), otherwise it goes in the changeset. */
  baseline: boolean;
}

/** Attribute ids that look like credentials but are not typed password in SFCC (they'd be stored and shown in clear). */
/** Only text-like values can be stored as secrets (a boolean called "...TokenEnabled" is not a credential). */
export const SECRET_TYPES = new Set(["string", "text", "password", "html"]);
export const SECRET_NAME = /(pass(word)?|secret|api[_-]?key|apikey|private[_-]?key|token|client[_-]?key|credential|signature[_-]?key|hmac)/i;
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
  /** Values became current directly (baseline import). */
  baselined: number;
  /** Values in the file reference preferences that are defined neither here nor in the file: the metadata is missing. */
  needsMeta: boolean;
  /** New definitions whose name looks like a credential although SFCC types them as plain text. */
  suggestedSecrets: string[];
  definitionsOnly: boolean;
  perSite: ImportSiteSummary[];
  definitions: ImportDefinitionsSummary;
  /** What the file holds and is not loaded, grouped by reason. */
  notLoaded: NotLoaded[];
}

/** One site of the file. `values` always equals baselined + toChangeset + notAllowed + unchanged + unknown + invalid. */
export interface ImportSiteSummary {
  site: string; isNew: boolean;
  /** Values read for each instance type; an all-instances value counts once per instance type. */
  values: number; byInstance: Record<ImportInstance, number>;
  baselined: number; toChangeset: number; notAllowed: number; unchanged: number; unknown: number; invalid: number;
}

export interface ImportDefinitionsSummary {
  inFile: number; new: number; existing: number;
  /** Defined in the file but with no value in any of its sites. */
  withoutValues: number;
  typeConflicts: number;
}

export interface ImportOptions {
  site?: string; dryRun: boolean; fileName?: string; ip?: string;
  /** Values with no current value here become current directly (admin only): the file is what SFCC already holds. */
  baseline?: boolean;
  /** New definitions to store as secrets (encrypted, hidden), on top of SFCC password types. */
  secrets?: string[];
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
/** What an analysis found, in numbers: the webhook event carries no values. */
export const analyzedDetails = (r: ImportReport, file?: string) => ({
  file: file ?? null, sites: r.perSite.map((s) => s.site), values: r.perSite.reduce((n, s) => n + s.values, 0),
  changes: r.changes.length, unchanged: r.unchanged, unknown: r.unknown.length, invalid: r.invalid.length,
});

const PREVIEW_CHARS = 2000;
/** The preview shows the start of a long value: a 50 MB value would otherwise travel to the browser twice. */
function clip(value: unknown): unknown {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  if (text === undefined || text.length <= PREVIEW_CHARS) return value;
  return `${text.slice(0, PREVIEW_CHARS)}… [+${Math.round((text.length - PREVIEW_CHARS) / 1024)} KB]`;
}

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

  async run(actorId: string, buf: Uint8Array, opts: ImportOptions): Promise<ImportReport> {
    const parsed = parseUpload(buf, opts.site);
    const isAdmin = await this.perms.can(actorId, "admin");
    if (opts.baseline && !isAdmin) throw new ForbiddenException("Using the file as the current state skips approvals: it needs the admin permission");
    const markSecret = new Set(opts.secrets ?? []);
    const myGrants = await this.perms.grantsFor(actorId);

    const siteIds = parsed.sites.map((s) => s.sfccSiteId);
    const existingSites = siteIds.length ? await this.db.select().from(sites).where(inArray(sites.sfccSiteId, siteIds)) : [];
    const siteBySfcc = new Map(existingSites.map((s) => [s.sfccSiteId, s]));
    const sitesNew = parsed.sites.filter((s) => !siteBySfcc.has(s.sfccSiteId));

    const attrIds = [...new Set([...parsed.definitions.map((d) => d.attributeId), ...parsed.sites.flatMap((s) => s.values.map((v) => v.attributeId))])];
    const existingDefs = attrIds.length ? await this.db.select().from(preferenceDefinitions).where(inArray(preferenceDefinitions.attributeId, attrIds)) : [];
    const defByAttr = new Map<string, ParsedDefinition & { id?: string }>(existingDefs.map((d) => [d.attributeId, {
      id: d.id, attributeId: d.attributeId, groupId: d.groupId, valueType: d.valueType, localizable: d.localizable,
      enumValues: (d.enumValues as string[] | null) ?? null, isSecret: d.isSecret, displayName: d.displayName, description: d.description,
    }]));
    const notLoaded = notLoadedCollector();
    for (const n of parsed.notLoaded) for (const i of n.items) notLoaded.add(n.reason, i.name, i.count);
    const definitionsNew: ParsedDefinition[] = [];
    let typeConflicts = 0;
    const relabelled: { id: string; displayName: string | null; description: string | null }[] = [];
    for (const d of parsed.definitions) {
      const ex = defByAttr.get(d.attributeId);
      if (ex?.id && (ex.displayName !== d.displayName || ex.description !== d.description)) relabelled.push({ id: ex.id, displayName: d.displayName, description: d.description });
      if (!ex) {
        const nd = { ...d, isSecret: d.isSecret || (markSecret.has(d.attributeId) && SECRET_TYPES.has(d.valueType)) };
        definitionsNew.push(nd); defByAttr.set(d.attributeId, nd); continue;
      }
      if (ex.valueType !== d.valueType) {
        typeConflicts++;
        notLoaded.add(NotLoadedReason.TypeConflict, `${d.attributeId}: ${d.valueType} → ${ex.valueType}`);
      }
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
      baselined: 0, needsMeta: false, definitionsOnly: parsed.sites.length === 0,
      perSite: [], notLoaded: [],
      definitions: {
        inFile: parsed.definitions.length, new: definitionsNew.length, existing: parsed.definitions.length - definitionsNew.length,
        withoutValues: parsed.definitions.filter((d) => !parsed.sites.some((s) => s.values.some((v) => v.attributeId === d.attributeId))).length,
        typeConflicts,
      },
      suggestedSecrets: definitionsNew.filter((d) => !d.isSecret && SECRET_TYPES.has(d.valueType) && SECRET_NAME.test(d.attributeId)).map((d) => d.attributeId)
        .concat(parsed.definitions.filter((d) => !d.isSecret && SECRET_TYPES.has(d.valueType) && markSecret.has(d.attributeId)).map((d) => d.attributeId))
        .filter((v, i, a) => a.indexOf(v) === i),
    };

    const suggested = new Set(report.suggestedSecrets);

    // Create what's missing (not on a dry run), so values can point at it; names and descriptions follow the metadata.
    if (!opts.dryRun) {
      for (const r of relabelled) await this.db.update(preferenceDefinitions).set({ displayName: r.displayName, description: r.description }).where(eq(preferenceDefinitions.id, r.id));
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

    type W = { siteId: string; definitionId: string; instanceType: InstanceType; locale: string; value: unknown; secret: boolean };
    const toWrite: W[] = [];
    const toBaseline: W[] = [];
    for (const ps of parsed.sites) {
      const site = siteBySfcc.get(ps.sfccSiteId);
      const current = site ? await currentValuesWithSecrets(this.db, this.keyring, site.id) : new Map<string, unknown>();
      const summary: ImportSiteSummary = {
        site: ps.sfccSiteId, isNew: report.sitesNew.includes(ps.sfccSiteId),
        values: ps.values.length, byInstance: { development: 0, staging: 0, production: 0 },
        baselined: 0, toChangeset: 0, notAllowed: 0, unchanged: 0, unknown: 0, invalid: 0,
      };
      report.perSite.push(summary);
      for (const v of ps.values) {
        summary.byInstance[v.instanceType]++;
        const def = defByAttr.get(v.attributeId);
        if (!def) {
          summary.unknown++; notLoaded.add(NotLoadedReason.UnknownPreference, v.attributeId);
          report.unknown.push({ site: ps.sfccSiteId, attributeId: v.attributeId }); continue;
        }
        const locale = def.localizable && v.locale !== "x-default" ? v.locale : "";
        const c = coerce(v.raw, def.valueType, def.enumValues);
        const invalid = (error: string) => {
          summary.invalid++; notLoaded.add(NotLoadedReason.InvalidValue, `${ps.sfccSiteId} · ${v.attributeId} · ${v.instanceType}: ${error}`);
        };
        if ("error" in c) { invalid(c.error); report.invalid.push({ site: ps.sfccSiteId, attributeId: v.attributeId, instanceType: v.instanceType, error: c.error }); continue; }
        if (def.isSecret && typeof c.value !== "string") { invalid("a secret must hold text"); report.invalid.push({ site: ps.sfccSiteId, attributeId: v.attributeId, instanceType: v.instanceType, error: "a secret must hold text" }); continue; }
        const key = `${def.id}|${v.instanceType}|${locale}`;
        const from = def.id ? current.get(key) : undefined;
        if (from !== undefined && same(from, c.value)) { report.unchanged++; summary.unchanged++; continue; }
        const baseline = !!opts.baseline && from === undefined;
        const allowed = baseline || myGrants.some((g) => grantAllows(g, "edit", { siteId: site?.id, groupId: def.groupId, instanceType: v.instanceType }));
        // A suggested secret is masked too: the dry run shows it before the user has decided.
        const masked = def.isSecret || suggested.has(def.attributeId);
        if (!allowed) { report.denied++; summary.notAllowed++; notLoaded.add(NotLoadedReason.NotAllowed, `${ps.sfccSiteId} · ${def.groupId}`); }
        else if (baseline) summary.baselined++;
        else summary.toChangeset++;
        report.changes.push({
          site: ps.sfccSiteId, attributeId: def.attributeId, groupId: def.groupId, instanceType: v.instanceType, locale,
          from: masked ? (from === undefined ? null : "••••••••") : clip(from ?? null),
          to: masked ? "••••••••" : clip(c.value), secret: def.isSecret, allowed, baseline,
        });
        if (allowed && site && def.id) (baseline ? toBaseline : toWrite).push({ siteId: site.id, definitionId: def.id, instanceType: v.instanceType, locale, value: c.value, secret: def.isSecret });
        if (baseline) report.baselined++;
      }
    }

    if (!opts.dryRun && toBaseline.length) await this.writeBaseline(actorId, toBaseline, opts.fileName);
    if (!opts.dryRun && toWrite.length) {
      const stamp = new Date().toISOString().slice(0, 16).replace("T", " ");
      const cs = await this.changesets.create(actorId, `Import ${opts.fileName ?? "XML"} · ${stamp}`);
      try { await this.changesets.setItems(actorId, cs.id, toWrite, "changeset.items_imported"); }
      catch (e) { await this.changesets.discard(actorId, cs.id).catch(() => undefined); throw e; }
      report.changesetId = cs.id;
    }
    report.needsMeta = report.unknown.length > 0;
    report.notLoaded = notLoaded.list();
    if (!opts.dryRun) {
      await this.audit.record({
        actorId, action: "import.xml", target: report.changesetId ?? undefined, ip: opts.ip,
        details: {
          file: opts.fileName ?? null, sitesNew: report.sitesNew, definitionsNew: report.definitionsNew.length,
          changes: toWrite.length, baselined: toBaseline.length, unchanged: report.unchanged, unknown: report.unknown.length, invalid: report.invalid.length,
        },
      });
    }
    return report;
  }

  /**
   * Values SFCC already holds and sfcc-arcana has never seen: stored as version 1, current at once, with no changeset.
   * Only for keys with no value here, so it can never overwrite anything; recorded in the history and the audit log.
   */
  private async writeBaseline(actorId: string, rows: { siteId: string; definitionId: string; instanceType: InstanceType; locale: string; value: unknown; secret: boolean }[], fileName?: string) {
    const reason = `Baseline from SFCC export${fileName ? ` (${fileName})` : ""}`;
    await this.db.transaction(async (tx) => {
      for (const batch of batches(rows)) {
        let blobs: (typeof secretBlobs.$inferInsert)[] = [];
        let versions = batch.map((r) => {
          const base = { siteId: r.siteId, definitionId: r.definitionId, instanceType: r.instanceType, locale: r.locale, version: 1, changesetId: null, createdBy: actorId, reason };
          if (!r.secret) return { ...base, valuePlain: r.value, valueSecretId: null };
          const blob = { id: randomUUID(), ...encryptSecret(String(r.value ?? ""), this.keyring, secretAad(r.siteId, r.definitionId, r.instanceType, r.locale)) };
          blobs.push(blob);
          return { ...base, valuePlain: null, valueSecretId: blob.id };
        });
        if (blobs.length) await tx.insert(secretBlobs).values(blobs);
        await tx.insert(preferenceValueVersions).values(versions);
      }
    });
    await this.audit.record({ actorId, action: "import.baseline", details: { values: rows.length, sites: [...new Set(rows.map((r) => r.siteId))].length, file: fileName ?? null } });
  }

  /** Current value per key, secrets decrypted only to compare them (never returned). */

}
