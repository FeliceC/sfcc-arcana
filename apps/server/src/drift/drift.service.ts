import { BadRequestException, ForbiddenException, HttpException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { desc, eq, isNotNull } from "drizzle-orm";
import { DB } from "../db/tokens";
import type { Database, InstanceType } from "../db/types";
import { driftReports, environments, preferenceDefinitions, settings, sites } from "../db/schema";
import { KEYRING } from "../crypto/tokens";
import type { Keyring } from "../crypto/secrets";
import { EnvironmentsService } from "../environments/environments.service";
import { grantAllows, PermissionsService } from "../permissions/permissions.service";
import { AuditService } from "../audit/audit.service";
import { ChangesetsService } from "../changesets/changesets.service";
import { currentValuesWithSecrets } from "../values/current-values";
import { isMaskedPassword, SfccError } from "../sfcc/client";
import { compareValues, type DriftKind } from "./compare";
import { nextRun } from "../backup/backup.service";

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

export enum DriftTrigger { Manual = "manual", Scheduled = "scheduled" }

/** A daily check at `at`, UTC "HH:MM". Off until an admin turns it on. */
export interface DriftSchedule { enabled: boolean; at: string; updatedAt?: string | null }
/** Counts only, never values: what the last scheduled run found on one connection. `error` is a status code or "error". */
export interface ScheduledDriftResult {
  environmentId: string; runAt: string; reportId: string | null; differences: number | null; failedReads: number | null; error: string | null;
}
export interface ScheduledDriftState { lastRunAt: string; results: ScheduledDriftResult[] }

const SCHEDULE_KEY = "drift.schedule";
const STATE_KEY = "drift.scheduled_runs";
const DEFAULT_SCHEDULE = { enabled: false, at: "06:00" };
const TIME_OF_DAY = /^([01]\d|2[0-3]):[0-5]\d$/;

/** How many differences of each kind, unreadable groups left out. */
export function countsByKind(items: DriftReportItem[]): Partial<Record<DriftKind, number>> {
  const counts: Partial<Record<DriftKind, number>> = {};
  for (const item of items) {
    if (item.kind !== "read_failed") counts[item.kind] = (counts[item.kind] ?? 0) + 1;
  }
  return counts;
}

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
    const { report } = await this.check(environmentId, actorId, DriftTrigger.Manual);
    return this.view(actorId, report);
  }

  /** Reads SFCC with no permission check: callers check first, or are the scheduler acting as the system. */
  private async check(environmentId: string, actorId: string | null, trigger: DriftTrigger) {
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
    const counts = countsByKind(body.items);
    const differences = body.items.length - body.failedReads;
    await this.audit.record({ actorId, action: "drift.checked", target: environmentId, details: { reportId: report!.id, instanceType, reads: body.reads, failedReads: body.failedReads, differences, trigger } });
    if (differences > 0) {
      await this.audit.record({ actorId, action: "drift.detected", target: environmentId, details: { environmentId, environment: env.name, reportId: report!.id, trigger, differences, counts } });
    }
    return { report: report!, environment: env, differences, failedReads: body.failedReads };
  }

  async schedule(): Promise<DriftSchedule> {
    const [row] = await this.db.select().from(settings).where(eq(settings.key, SCHEDULE_KEY));
    if (!row) return { ...DEFAULT_SCHEDULE, updatedAt: null };
    return { ...(row.value as DriftSchedule), updatedAt: row.updatedAt.toISOString() };
  }

  async setSchedule(actorId: string, input: { enabled: boolean; at: string }): Promise<DriftSchedule> {
    if (!TIME_OF_DAY.test(input.at)) throw new BadRequestException("at must be HH:MM (UTC)");
    const value = { enabled: input.enabled, at: input.at };
    await this.db.insert(settings).values({ key: SCHEDULE_KEY, value, updatedBy: actorId })
      .onConflictDoUpdate({ target: settings.key, set: { value, updatedBy: actorId, updatedAt: new Date() } });
    // Results of a schedule that is off would keep the sidebar badge on for good.
    if (!value.enabled) await this.db.delete(settings).where(eq(settings.key, STATE_KEY));
    await this.audit.record({ actorId, action: "drift.schedule_changed", details: value });
    return this.schedule();
  }

  /** What the last scheduled run found, per connection; null before the first one. */
  async scheduledState(): Promise<ScheduledDriftState | null> {
    const [row] = await this.db.select().from(settings).where(eq(settings.key, STATE_KEY));
    return row ? row.value as ScheduledDriftState : null;
  }

  /** The next scheduled check, or null when they are off. */
  async next(): Promise<Date | null> {
    const schedule = await this.schedule();
    if (!schedule.enabled || !schedule.updatedAt) return null;
    const lastRunAt = (await this.scheduledState())?.lastRunAt;
    const changedAt = new Date(schedule.updatedAt);
    // A schedule changed after the last run counts from the change, as for backups.
    const from = lastRunAt && new Date(lastRunAt) > changedAt ? new Date(lastRunAt) : changedAt;
    return nextRun({ everyHours: 24, at: schedule.at, keep: 1 }, from);
  }

  /**
   * Checks every connection that has credentials, one at a time, when the daily check is due. The run is claimed before
   * SFCC is read, so a restart in the middle doesn't check twice in the same day. Returns null when nothing was due.
   */
  async runScheduled(now = new Date()): Promise<ScheduledDriftResult[] | null> {
    const due = await this.next();
    if (!due || due > now) return null;
    const previous = await this.scheduledState();
    await this.saveState({ lastRunAt: now.toISOString(), results: previous?.results ?? [] });
    const connected = await this.db.select().from(environments).where(isNotNull(environments.credentialsSecretId));
    const results: ScheduledDriftResult[] = [];
    for (const env of connected) {
      let result: ScheduledDriftResult;
      try {
        const checked = await this.check(env.id, null, DriftTrigger.Scheduled);
        result = { environmentId: env.id, runAt: checked.report.runAt.toISOString(), reportId: checked.report.id, differences: checked.differences, failedReads: checked.failedReads, error: null };
      } catch (e) {
        const error = e instanceof SfccError || e instanceof HttpException ? String(e instanceof SfccError ? e.status : e.getStatus()) : "error";
        result = { environmentId: env.id, runAt: new Date().toISOString(), reportId: null, differences: null, failedReads: null, error };
        await this.audit.record({ action: "drift.check_failed", target: env.id, details: { trigger: DriftTrigger.Scheduled, error } });
      }
      results.push(result);
    }
    await this.saveState({ lastRunAt: now.toISOString(), results });
    return results;
  }

  private async saveState(value: ScheduledDriftState) {
    await this.db.insert(settings).values({ key: STATE_KEY, value })
      .onConflictDoUpdate({ target: settings.key, set: { value, updatedAt: new Date() } });
  }

  /** The last report of each connection, with counts only; for people who can read preferences. */
  async overview(actorId: string) {
    if (!(await this.perms.can(actorId, "read"))) throw new ForbiddenException("Drift needs a role that can read preferences");
    const envs = await this.db.select().from(environments);
    const scheduled = (await this.scheduledState())?.results ?? [];
    return Promise.all(envs.map(async (env) => {
      const [last] = await this.db.select().from(driftReports).where(eq(driftReports.environmentId, env.id)).orderBy(desc(driftReports.runAt)).limit(1);
      const body = last?.items as DriftReportBody | undefined;
      return {
        environmentId: env.id, name: env.name, kind: env.kind, hasSecret: !!env.credentialsSecretId,
        lastRunAt: last?.runAt ?? null,
        differences: body ? body.items.filter((i) => i.kind !== "read_failed").length : null,
        failedReads: body?.failedReads ?? null,
        scheduled: scheduled.find((result) => result.environmentId === env.id) ?? null,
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
