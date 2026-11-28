import { ForbiddenException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { desc, eq } from "drizzle-orm";
import { DB } from "../db/tokens";
import type { Database, InstanceType } from "../db/types";
import { driftReports, environments, preferenceDefinitions, sites } from "../db/schema";
import { KEYRING } from "../crypto/tokens";
import type { Keyring } from "../crypto/secrets";
import { EnvironmentsService } from "../environments/environments.service";
import { grantAllows, PermissionsService } from "../permissions/permissions.service";
import { AuditService } from "../audit/audit.service";
import { ChangesetsService } from "../changesets/changesets.service";
import { currentValuesWithSecrets } from "../values/current-values";
import { isMaskedPassword, SfccError } from "../sfcc/client";
import { compareValues, type DriftKind } from "./compare";

/** One difference, or a group SFCC could not read. Secret values are never stored, only the kind. */
export interface DriftReportItem {
  siteId: string; site: string; groupId: string; attributeId: string | null;
  /** Null when SFCC holds an attribute sfcc-arcana has no definition for. */
  definitionId: string | null;
  kind: DriftKind | "read_failed";
  app?: unknown; sfcc?: unknown; error?: string;
}
export interface DriftReportBody { instanceType: InstanceType; reads: number; failedReads: number; skippedLocalized: number; items: DriftReportItem[] }

const READ_CONCURRENCY = 4;

/**
 * Reads the values SFCC holds for one connection and compares them with the current ones. Differences are reported,
 * never resolved: a person decides, for example by taking SFCC's value into a changeset.
 */
@Injectable()
export class DriftService {
  constructor(
    @Inject(DB) private readonly db: Database,
    @Inject(KEYRING) private readonly keyring: Keyring,
    private readonly environments: EnvironmentsService,
    private readonly perms: PermissionsService,
    private readonly audit: AuditService,
    private readonly changesets: ChangesetsService,
  ) {}

  async run(actorId: string, environmentId: string) {
    if (!(await this.perms.can(actorId, "publish"))) throw new ForbiddenException("Checking drift reads SFCC: it needs the publish permission");
    const [env] = await this.db.select().from(environments).where(eq(environments.id, environmentId));
    if (!env) throw new NotFoundException();
    const client = await this.environments.clientFor(environmentId);
    // A sandbox holds development values (SFCC falls back to them).
    const instanceType: InstanceType = env.kind === "sandbox" ? "development" : env.kind;
    const allSites = await this.db.select().from(sites);
    const defs = await this.db.select().from(preferenceDefinitions);
    const groups = [...new Set(defs.map((d) => d.groupId))].sort();
    const body: DriftReportBody = { instanceType, reads: 0, failedReads: 0, skippedLocalized: defs.filter((d) => d.localizable).length * allSites.length, items: [] };

    const tasks = allSites.flatMap((site) => groups.map((groupId) => ({ site, groupId })));
    const currentBySite = new Map<string, Promise<Map<string, unknown>>>();
    const defByAttr = new Map(defs.map((d) => [d.attributeId, d]));
    const check = async ({ site, groupId }: (typeof tasks)[number]) => {
      let fromSfcc: Record<string, unknown>;
      try {
        fromSfcc = await client.getPreferences(site.sfccSiteId, groupId, instanceType);
        body.reads++;
      } catch (e) {
        body.failedReads++;
        body.items.push({ siteId: site.id, site: site.sfccSiteId, groupId, attributeId: null, definitionId: null, kind: "read_failed", error: e instanceof SfccError ? String(e.status) : "network" });
        return;
      }
      if (!currentBySite.has(site.id)) currentBySite.set(site.id, currentValuesWithSecrets(this.db, this.keyring, site.id));
      const current = await currentBySite.get(site.id)!;
      // ponytail: localized values are left out until SFCC's shape for them is checked on a real instance.
      const groupDefs = defs.filter((d) => d.groupId === groupId && !d.localizable);
      const fromApp = Object.fromEntries(groupDefs.map((d) => [d.attributeId, current.get(`${d.id}|${instanceType}|`)]));
      const secretKeys = new Set(groupDefs.filter((d) => d.isSecret).map((d) => d.attributeId));
      for (const item of compareValues(fromApp, fromSfcc, { secretKeys, isMasked: isMaskedPassword })) {
        body.items.push({ siteId: site.id, site: site.sfccSiteId, groupId, attributeId: item.key, definitionId: defByAttr.get(item.key)?.id ?? null, kind: item.kind, app: item.app, sfcc: item.sfcc });
      }
    };
    for (let i = 0; i < tasks.length; i += READ_CONCURRENCY) await Promise.all(tasks.slice(i, i + READ_CONCURRENCY).map(check));

    body.items.sort((a, b) => a.site.localeCompare(b.site) || a.groupId.localeCompare(b.groupId) || (a.attributeId ?? "").localeCompare(b.attributeId ?? ""));
    const [report] = await this.db.insert(driftReports).values({ environmentId, items: body }).returning();
    const differences = body.items.filter((i) => i.kind !== "read_failed").length;
    await this.audit.record({ actorId, action: "drift.checked", target: environmentId, details: { reportId: report!.id, instanceType, reads: body.reads, failedReads: body.failedReads, differences } });
    return this.view(actorId, report!);
  }

  /** The last report of each connection, with counts only; for people who can read preferences. */
  async overview(actorId: string) {
    if (!(await this.perms.can(actorId, "read"))) throw new ForbiddenException("Drift needs a role that can read preferences");
    const envs = await this.db.select().from(environments);
    return Promise.all(envs.map(async (env) => {
      const [last] = await this.db.select().from(driftReports).where(eq(driftReports.environmentId, env.id)).orderBy(desc(driftReports.runAt)).limit(1);
      const body = last?.items as DriftReportBody | undefined;
      return {
        environmentId: env.id, name: env.name, kind: env.kind, hasSecret: !!env.credentialsSecretId,
        lastRunAt: last?.runAt ?? null,
        differences: body ? body.items.filter((i) => i.kind !== "read_failed").length : null,
        failedReads: body?.failedReads ?? null,
      };
    }));
  }

  async latest(actorId: string, environmentId: string) {
    if (!(await this.perms.can(actorId, "read"))) throw new ForbiddenException("Drift needs a role that can read preferences");
    const [last] = await this.db.select().from(driftReports).where(eq(driftReports.environmentId, environmentId)).orderBy(desc(driftReports.runAt)).limit(1);
    return last ? this.view(actorId, last) : null;
  }

  /** Only the sites, groups and instance types the person may read. */
  private async view(actorId: string, report: typeof driftReports.$inferSelect) {
    const body = report.items as DriftReportBody;
    const grants = await this.perms.grantsFor(actorId);
    const items = body.items.filter((i) => grants.some((g) => grantAllows(g, "read", { siteId: i.siteId, groupId: i.groupId, instanceType: body.instanceType })));
    return { id: report.id, environmentId: report.environmentId, runAt: report.runAt, ...body, items };
  }

  /** Puts SFCC's values of the chosen differences into a new draft changeset, through the usual approvals. */
  async adoptSfccValues(actorId: string, reportId: string, picks: { siteId: string; definitionId: string }[]) {
    const [report] = await this.db.select().from(driftReports).where(eq(driftReports.id, reportId));
    if (!report) throw new NotFoundException();
    const body = report.items as DriftReportBody;
    const chosen = body.items.filter((i) => i.definitionId && i.sfcc !== undefined && (i.kind === "changed" || i.kind === "only_in_sfcc")
      && picks.some((p) => p.siteId === i.siteId && p.definitionId === i.definitionId));
    if (!chosen.length) throw new NotFoundException("None of these differences can be taken over: secrets and values SFCC doesn't hold are left out");
    const [env] = await this.db.select().from(environments).where(eq(environments.id, report.environmentId));
    const cs = await this.changesets.create(actorId, `SFCC values from ${env?.name ?? "drift check"} · ${report.runAt.toISOString().slice(0, 16).replace("T", " ")}`);
    await this.changesets.setItems(actorId, cs.id, chosen.map((i) => ({ siteId: i.siteId, definitionId: i.definitionId!, instanceType: body.instanceType, value: i.sfcc })), "changeset.items_from_drift");
    return { changesetId: cs.id, items: chosen.length };
  }
}
