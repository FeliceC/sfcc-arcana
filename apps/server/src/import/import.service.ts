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
import { valueProblem } from "../values/validate-value";
import {
  coerce, notLoadedCollector, NotLoadedReason, parseUpload,
  type ImportInstance, type NotLoaded, type ParsedDefinition, type ParsedSite, type ParsedUpload, type ParsedValue,
} from "./parse";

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

type NotLoadedCollector = ReturnType<typeof notLoadedCollector>;
type KnownDefinition = ParsedDefinition & { id?: string };
type Relabel = { id: string; displayName: string | null; description: string | null };
type ValueWrite = { siteId: string; definitionId: string; instanceType: InstanceType; locale: string; value: unknown; secret: boolean };

interface ValueDiff {
  report: ImportReport; notLoaded: NotLoadedCollector; definitionByAttribute: Map<string, KnownDefinition>;
  grants: Awaited<ReturnType<PermissionsService["grantsFor"]>>; suggested: Set<string>; baseline: boolean;
  toWrite: ValueWrite[]; toBaseline: ValueWrite[];
}

interface SiteScope { sfccSiteId: string; site: typeof sites.$inferSelect | undefined; current: Map<string, unknown>; summary: ImportSiteSummary }

function initialReport(input: {
  parsed: ParsedUpload; dryRun: boolean; sitesExisting: string[]; sitesNew: ParsedSite[]; definitionsNew: ParsedDefinition[]; typeConflicts: number; markSecret: Set<string>;
}): ImportReport {
  const { parsed, definitionsNew, markSecret } = input;
  return {
    dryRun: input.dryRun, changesetId: null,
    sitesNew: input.sitesNew.map((s) => s.sfccSiteId), sitesExisting: input.sitesExisting,
    definitionsNew: definitionsNew.map((d) => d.attributeId),
    changes: [], unchanged: 0, unknown: [], invalid: [], denied: 0,
    baselined: 0, needsMeta: false, definitionsOnly: parsed.sites.length === 0,
    perSite: [], notLoaded: [],
    definitions: {
      inFile: parsed.definitions.length, new: definitionsNew.length, existing: parsed.definitions.length - definitionsNew.length,
      withoutValues: parsed.definitions.filter((d) => !parsed.sites.some((s) => s.values.some((v) => v.attributeId === d.attributeId))).length,
      typeConflicts: input.typeConflicts,
    },
    suggestedSecrets: definitionsNew.filter((d) => !d.isSecret && SECRET_TYPES.has(d.valueType) && SECRET_NAME.test(d.attributeId)).map((d) => d.attributeId)
      .concat(parsed.definitions.filter((d) => !d.isSecret && SECRET_TYPES.has(d.valueType) && markSecret.has(d.attributeId)).map((d) => d.attributeId))
      .filter((v, i, a) => a.indexOf(v) === i),
  };
}

function coerceForDefinition(raw: ParsedValue["raw"], definition: KnownDefinition): { value: unknown } | { error: string } {
  const coerced = coerce(raw, definition.valueType, definition.enumValues);
  if ("error" in coerced) return coerced;
  if (definition.isSecret && typeof coerced.value !== "string") return { error: "a secret must hold text" };
  const problem = valueProblem(definition, coerced.value);
  return problem ? { error: problem } : coerced;
}

function diffValue(diff: ValueDiff, scope: SiteScope, parsedValue: ParsedValue) {
  const { report, notLoaded } = diff;
  const { summary, sfccSiteId } = scope;
  const { attributeId, instanceType } = parsedValue;
  summary.byInstance[instanceType]++;
  const definition = diff.definitionByAttribute.get(attributeId);
  if (!definition) {
    summary.unknown++; notLoaded.add(NotLoadedReason.UnknownPreference, attributeId);
    report.unknown.push({ site: sfccSiteId, attributeId }); return;
  }
  const locale = definition.localizable && parsedValue.locale !== "x-default" ? parsedValue.locale : "";
  const coerced = coerceForDefinition(parsedValue.raw, definition);
  if ("error" in coerced) {
    summary.invalid++; notLoaded.add(NotLoadedReason.InvalidValue, `${sfccSiteId} · ${attributeId} · ${instanceType}: ${coerced.error}`);
    report.invalid.push({ site: sfccSiteId, attributeId, instanceType, error: coerced.error }); return;
  }
  const from = definition.id ? scope.current.get(`${definition.id}|${instanceType}|${locale}`) : undefined;
  if (from !== undefined && same(from, coerced.value)) { report.unchanged++; summary.unchanged++; return; }
  recordChange(diff, scope, { definition, instanceType, locale, from, to: coerced.value });
}

function recordChange(diff: ValueDiff, scope: SiteScope, change: { definition: KnownDefinition; instanceType: ImportInstance; locale: string; from: unknown; to: unknown }) {
  const { report } = diff;
  const { summary, sfccSiteId, site } = scope;
  const { definition, instanceType, locale, from, to } = change;
  const baseline = diff.baseline && from === undefined;
  const allowed = baseline || diff.grants.some((g) => grantAllows(g, "edit", { siteId: site?.id, groupId: definition.groupId, instanceType }));
  // A suggested secret is masked too: the dry run shows it before the user has decided.
  const masked = definition.isSecret || diff.suggested.has(definition.attributeId);
  if (!allowed) { report.denied++; summary.notAllowed++; diff.notLoaded.add(NotLoadedReason.NotAllowed, `${sfccSiteId} · ${definition.groupId}`); }
  else if (baseline) summary.baselined++;
  else summary.toChangeset++;
  report.changes.push({
    site: sfccSiteId, attributeId: definition.attributeId, groupId: definition.groupId, instanceType, locale,
    ...previewValues(from, to, masked), secret: definition.isSecret, allowed, baseline,
  });
  if (allowed && site && definition.id) {
    (baseline ? diff.toBaseline : diff.toWrite).push({ siteId: site.id, definitionId: definition.id, instanceType, locale, value: to, secret: definition.isSecret });
  }
  if (baseline) report.baselined++;
}

function previewValues(from: unknown, to: unknown, masked: boolean) {
  if (masked) return { from: from === undefined ? null : "••••••••", to: "••••••••" };
  return { from: clip(from ?? null), to: clip(to) };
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
    const grants = await this.perms.grantsFor(actorId);
    const { existingSites, siteBySfcc, sitesNew } = await this.loadSites(parsed);
    const notLoaded = notLoadedCollector();
    for (let dropped of parsed.notLoaded) for (let item of dropped.items) notLoaded.add(dropped.reason, item.name, item.count);
    const { definitionByAttribute, definitionsNew, typeConflicts, relabelled } = await this.classifyDefinitions(parsed, markSecret, notLoaded);
    await this.assertMayCreate(actorId, { sitesNew, definitionsNew, isAdmin });
    const report = initialReport({ parsed, dryRun: opts.dryRun, sitesExisting: existingSites.map((site) => site.sfccSiteId), sitesNew, definitionsNew, typeConflicts, markSecret });

    // Create what's missing (not on a dry run), so values can point at it; names and descriptions follow the metadata.
    if (!opts.dryRun) await this.createMissing(actorId, { relabelled, sitesNew, definitionsNew, siteBySfcc, definitionByAttribute });

    const diff: ValueDiff = {
      report, notLoaded, definitionByAttribute, grants, suggested: new Set(report.suggestedSecrets), baseline: !!opts.baseline, toWrite: [], toBaseline: [],
    };
    for (let parsedSite of parsed.sites) await this.diffSite(parsedSite, siteBySfcc.get(parsedSite.sfccSiteId), diff);

    if (!opts.dryRun) report.changesetId = await this.writeValues(actorId, diff, opts.fileName);
    report.needsMeta = report.unknown.length > 0;
    report.notLoaded = notLoaded.list();
    if (!opts.dryRun) {
      await this.audit.record({
        actorId, action: "import.xml", target: report.changesetId ?? undefined, ip: opts.ip,
        details: {
          file: opts.fileName ?? null, sitesNew: report.sitesNew, definitionsNew: report.definitionsNew.length,
          changes: diff.toWrite.length, baselined: diff.toBaseline.length, unchanged: report.unchanged, unknown: report.unknown.length, invalid: report.invalid.length,
        },
      });
    }
    return report;
  }

  private async assertMayCreate(actorId: string, missing: { sitesNew: ParsedSite[]; definitionsNew: ParsedDefinition[]; isAdmin: boolean }) {
    if (missing.sitesNew.length && !(await this.perms.can(actorId, "manage_sites"))) {
      throw new ForbiddenException(`The file holds sites that don't exist here (${missing.sitesNew.map((site) => site.sfccSiteId).join(", ")}): creating them needs the manage sites permission`);
    }
    if (missing.definitionsNew.length && !missing.isAdmin) {
      throw new ForbiddenException("The file defines preferences that don't exist here: adding them needs the admin permission");
    }
  }

  private async loadSites(parsed: ParsedUpload) {
    const siteIds = parsed.sites.map((site) => site.sfccSiteId);
    const existingSites = siteIds.length ? await this.db.select().from(sites).where(inArray(sites.sfccSiteId, siteIds)) : [];
    const siteBySfcc = new Map(existingSites.map((site) => [site.sfccSiteId, site]));
    const sitesNew = parsed.sites.filter((site) => !siteBySfcc.has(site.sfccSiteId));
    return { existingSites, siteBySfcc, sitesNew };
  }

  private async classifyDefinitions(parsed: ParsedUpload, markSecret: Set<string>, notLoaded: NotLoadedCollector) {
    const attributeIds = [...new Set([...parsed.definitions.map((definition) => definition.attributeId), ...parsed.sites.flatMap((site) => site.values.map((value) => value.attributeId))])];
    const existingDefinitions = attributeIds.length ? await this.db.select().from(preferenceDefinitions).where(inArray(preferenceDefinitions.attributeId, attributeIds)) : [];
    const definitionByAttribute = new Map<string, KnownDefinition>(existingDefinitions.map((row) => [row.attributeId, {
      id: row.id, attributeId: row.attributeId, groupId: row.groupId, valueType: row.valueType, localizable: row.localizable,
      enumValues: (row.enumValues as string[] | null) ?? null, isSecret: row.isSecret, displayName: row.displayName, description: row.description,
    }]));
    const definitionsNew: ParsedDefinition[] = [];
    let typeConflicts = 0;
    const relabelled: Relabel[] = [];
    for (let definition of parsed.definitions) {
      let existing = definitionByAttribute.get(definition.attributeId);
      if (existing?.id && (existing.displayName !== definition.displayName || existing.description !== definition.description)) {
        relabelled.push({ id: existing.id, displayName: definition.displayName, description: definition.description });
      }
      if (!existing) {
        let added = { ...definition, isSecret: definition.isSecret || (markSecret.has(definition.attributeId) && SECRET_TYPES.has(definition.valueType)) };
        definitionsNew.push(added); definitionByAttribute.set(definition.attributeId, added); continue;
      }
      if (existing.valueType !== definition.valueType) {
        typeConflicts++;
        notLoaded.add(NotLoadedReason.TypeConflict, `${definition.attributeId}: ${definition.valueType} → ${existing.valueType}`);
      }
    }
    return { definitionByAttribute, definitionsNew, typeConflicts, relabelled };
  }

  private async createMissing(actorId: string, missing: {
    relabelled: Relabel[]; sitesNew: ParsedSite[]; definitionsNew: ParsedDefinition[];
    siteBySfcc: Map<string, typeof sites.$inferSelect>; definitionByAttribute: Map<string, KnownDefinition>;
  }) {
    for (let relabel of missing.relabelled) await this.db.update(preferenceDefinitions).set({ displayName: relabel.displayName, description: relabel.description }).where(eq(preferenceDefinitions.id, relabel.id));
    for (let newSite of missing.sitesNew) {
      let [row] = await this.db.insert(sites).values({ sfccSiteId: newSite.sfccSiteId, name: newSite.name ?? newSite.sfccSiteId }).returning();
      missing.siteBySfcc.set(newSite.sfccSiteId, row!);
      await this.audit.record({ actorId, action: "site.created", target: row!.id, details: { sfccSiteId: newSite.sfccSiteId, via: "import" } });
    }
    if (!missing.definitionsNew.length) return;
    const rows = await this.db.insert(preferenceDefinitions).values(missing.definitionsNew.map((definition) => ({ ...definition, sourceHash: "import" }))).returning();
    for (let row of rows) missing.definitionByAttribute.set(row.attributeId, { ...missing.definitionByAttribute.get(row.attributeId)!, id: row.id });
  }

  private async diffSite(parsedSite: ParsedSite, site: typeof sites.$inferSelect | undefined, diff: ValueDiff) {
    const current = site ? await currentValuesWithSecrets(this.db, this.keyring, site.id) : new Map<string, unknown>();
    const summary: ImportSiteSummary = {
      site: parsedSite.sfccSiteId, isNew: diff.report.sitesNew.includes(parsedSite.sfccSiteId),
      values: parsedSite.values.length, byInstance: { development: 0, staging: 0, production: 0 },
      baselined: 0, toChangeset: 0, notAllowed: 0, unchanged: 0, unknown: 0, invalid: 0,
    };
    diff.report.perSite.push(summary);
    const scope: SiteScope = { sfccSiteId: parsedSite.sfccSiteId, site, current, summary };
    for (let value of parsedSite.values) diffValue(diff, scope, value);
  }

  private async writeValues(actorId: string, diff: ValueDiff, fileName?: string): Promise<string | null> {
    if (diff.toBaseline.length) await this.writeBaseline(actorId, diff.toBaseline, fileName);
    if (!diff.toWrite.length) return null;
    const stamp = new Date().toISOString().slice(0, 16).replace("T", " ");
    const changeset = await this.changesets.create(actorId, `Import ${fileName ?? "XML"} · ${stamp}`);
    try { await this.changesets.setItems(actorId, changeset.id, diff.toWrite, "changeset.items_imported"); }
    catch (error) { await this.changesets.discard(actorId, changeset.id).catch(() => undefined); throw error; }
    return changeset.id;
  }

  /**
   * Values SFCC already holds and sfcc-arcana has never seen: stored as version 1, current at once, with no changeset.
   * Only for keys with no value here, so it can never overwrite anything; recorded in the history and the audit log.
   */
  private async writeBaseline(actorId: string, rows: ValueWrite[], fileName?: string) {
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
