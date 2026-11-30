import { BadRequestException, ForbiddenException, Inject, Injectable } from "@nestjs/common";
import { inArray } from "drizzle-orm";
import { DB } from "../db/tokens";
import type { Database, InstanceType } from "../db/types";
import { preferenceDefinitions, sites } from "../db/schema";
import { grantAllows, PermissionsService } from "../permissions/permissions.service";
import { ValuesService, type CurrentValue } from "../values/values.service";
import { ChangesetsService, type ItemInput } from "./changesets.service";

export interface CopyInstanceRequest {
  siteIds: string[];
  from: InstanceType;
  to: InstanceType;
  groupIds?: string[];
  title?: string;
  clearMissing?: boolean;
  dryRun?: boolean;
}

/** One secret left out of the copy: a person decides whether to set it on the target by hand. */
export interface SkippedSecret { siteId: string; definitionId: string; attributeId: string; locale: string }

export interface CopyInstancePlan {
  /** Values written on the target, cleared ones included. */
  values: number;
  /** Values set on the target and empty on the source, cleared because clearMissing was asked. */
  cleared: number;
  bySite: { siteId: string; values: number }[];
  byGroup: { groupId: string; values: number }[];
  skippedSecrets: { count: number; items: SkippedSecret[] };
  changesetId: string | null;
}

const isEmpty = (value: unknown) => value === null || value === undefined || value === "";
const sameValue = (first: unknown, second: unknown) => JSON.stringify(first ?? null) === JSON.stringify(second ?? null);
const valueKey = (value: { definitionId: string; locale: string }) => `${value.definitionId}|${value.locale}`;

/** What the target must receive for one key, or undefined when nothing changes. Secrets are handled by the caller. */
export function copiedValue(source: unknown, target: unknown, clearMissing: boolean): { value: unknown } | undefined {
  if (isEmpty(source)) return clearMissing && !isEmpty(target) ? { value: null } : undefined;
  return sameValue(source, target) ? undefined : { value: source };
}

/**
 * Brings the current values of one instance type onto another (staging to production, say) as a draft changeset, so
 * the copy goes through the usual approvals. Secrets are never copied: they are listed for a person to decide.
 */
@Injectable()
export class CopyInstanceService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly values: ValuesService,
    private readonly changesets: ChangesetsService,
    private readonly perms: PermissionsService,
  ) {}

  /** Checked on the whole requested scope, before reading anything, so a dry run reveals nothing a refusal would hide. */
  private async requireScope(actorId: string, request: CopyInstanceRequest): Promise<string[]> {
    if (request.from === request.to) throw new BadRequestException("Source and target must be different instance types");
    const knownSites = await this.db.select({ id: sites.id }).from(sites).where(inArray(sites.id, request.siteIds));
    if (knownSites.length !== new Set(request.siteIds).size) throw new BadRequestException("Unknown site");
    const definitionGroups = await this.db.selectDistinct({ groupId: preferenceDefinitions.groupId }).from(preferenceDefinitions);
    const allGroups = definitionGroups.map((row) => row.groupId);
    const groupIds = request.groupIds?.length ? [...new Set(request.groupIds)] : allGroups;
    const unknownGroup = groupIds.find((groupId) => !allGroups.includes(groupId));
    if (unknownGroup) throw new BadRequestException(`Unknown preference group ${unknownGroup}`);
    const grants = await this.perms.grantsFor(actorId);
    for (let siteId of request.siteIds) {
      for (let groupId of groupIds) {
        if (!grants.some((grant) => grantAllows(grant, "read", { siteId, groupId, instanceType: request.from }))) {
          throw new ForbiddenException(`No read permission on ${groupId} · ${request.from}`);
        }
        if (!grants.some((grant) => grantAllows(grant, "edit", { siteId, groupId, instanceType: request.to }))) {
          throw new ForbiddenException(`No edit permission on ${groupId} · ${request.to}`);
        }
      }
    }
    return groupIds;
  }

  async copy(actorId: string, request: CopyInstanceRequest): Promise<CopyInstancePlan> {
    const groupIds = new Set(await this.requireScope(actorId, request));
    const changes: { item: ItemInput; groupId: string }[] = [];
    const skipped: SkippedSecret[] = [];
    for (let siteId of new Set(request.siteIds)) await this.differences({ siteId, groupIds, request, changes, skipped });
    const countBy = (keyOf: (change: (typeof changes)[number]) => string) =>
      [...changes.reduce((counts, change) => counts.set(keyOf(change), (counts.get(keyOf(change)) ?? 0) + 1), new Map<string, number>())];
    const items = changes.map((change) => change.item);
    const plan: CopyInstancePlan = {
      values: items.length,
      cleared: items.filter((item) => item.value === null).length,
      bySite: countBy((change) => change.item.siteId).map(([siteId, values]) => ({ siteId, values })),
      byGroup: countBy((change) => change.groupId).map(([groupId, values]) => ({ groupId, values })).sort((first, second) => first.groupId.localeCompare(second.groupId)),
      skippedSecrets: { count: skipped.length, items: skipped },
      changesetId: null,
    };
    if (!request.dryRun && items.length) plan.changesetId = await this.createChangeset(actorId, request, items);
    return plan;
  }

  /** Adds what one site's target needs to changes, and the secrets its source holds to skipped. */
  private async differences(scope: {
    siteId: string; groupIds: Set<string>; request: CopyInstanceRequest; changes: { item: ItemInput; groupId: string }[]; skipped: SkippedSecret[];
  }) {
    const { siteId, groupIds, request, changes, skipped } = scope;
    const inScope = (value: CurrentValue) => groupIds.has(value.groupId);
    const source = new Map((await this.values.current(siteId, request.from)).filter(inScope).map((value) => [valueKey(value), value]));
    const target = new Map((await this.values.current(siteId, request.to)).filter(inScope).map((value) => [valueKey(value), value]));
    for (let key of new Set([...source.keys(), ...target.keys()])) {
      let reference = (source.get(key) ?? target.get(key))!;
      if (reference.secret) {
        if (source.has(key)) skipped.push({ siteId, definitionId: reference.definitionId, attributeId: reference.attributeId, locale: reference.locale });
        continue;
      }
      let change = copiedValue(source.get(key)?.value, target.get(key)?.value, !!request.clearMissing);
      if (!change) continue;
      changes.push({ groupId: reference.groupId, item: { siteId, definitionId: reference.definitionId, instanceType: request.to, locale: reference.locale, value: change.value } });
    }
  }

  private async createChangeset(actorId: string, request: CopyInstanceRequest, items: ItemInput[]): Promise<string> {
    const title = request.title ?? `Copy ${request.from} → ${request.to}`;
    const changeset = await this.changesets.create(actorId, title, undefined, `copy:${request.from}->${request.to}`);
    try { await this.changesets.setItems(actorId, changeset.id, items); }
    catch (error) { await this.changesets.discard(actorId, changeset.id).catch(() => undefined); throw error; }
    return changeset.id;
  }
}
