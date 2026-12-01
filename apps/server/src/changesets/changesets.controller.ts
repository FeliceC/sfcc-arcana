import { Body, Controller, Delete, ForbiddenException, Get, Param, Post, Put, UseGuards } from "@nestjs/common";
import { PermissionsService } from "../permissions/permissions.service";
import { z } from "zod";
import { ChangesetsService, ReleaseTag } from "./changesets.service";
import { parseSuggestion, SuggestionsService, ValueKeyBody } from "./suggestions.service";
import { CurrentUser, parse, SessionGuard } from "../common/http";
import type { SessionUser } from "../auth/auth.service";
import { BackupService } from "../backup/backup.service";
import { CopyInstanceService } from "./copy-instance.service";
import { ChangesetRecordService } from "./changeset-record.service";
import { instanceType } from "../db/schema";

const Item = ValueKeyBody.extend({ value: z.unknown() });

@Controller("changesets")
@UseGuards(SessionGuard)
export class ChangesetsController {
  constructor(
    private readonly svc: ChangesetsService, private readonly backups: BackupService, private readonly perms: PermissionsService,
    private readonly suggestions: SuggestionsService, private readonly copyInstances: CopyInstanceService, private readonly record: ChangesetRecordService,
  ) {}

  /** Values of a site you can't see stay hidden, as everywhere else. */
  private async requireVisibleSites(userId: string, siteIds: Iterable<string>) {
    for (const siteId of new Set(siteIds)) {
      if (!(await this.perms.canSeeSite(userId, siteId))) throw new ForbiddenException("This changeset touches a site you can't see");
    }
  }

  @Get()
  list() {
    return this.svc.list();
  }

  @Post()
  create(@CurrentUser() u: SessionUser, @Body() body: unknown) {
    return this.svc.create(u.id, parse(z.object({ title: z.string().min(1).max(200) }), body).title);
  }

  /** A draft changeset that brings the current values of one instance type onto another; dryRun only counts. */
  @Post("copy-instance")
  copyInstance(@CurrentUser() user: SessionUser, @Body() body: unknown) {
    const instance = z.enum(instanceType.enumValues);
    return this.copyInstances.copy(user.id, parse(z.object({
      siteIds: z.array(z.string().uuid()).min(1).max(500), from: instance, to: instance,
      groupIds: z.array(z.string().min(1).max(200)).max(1000).optional(), title: z.string().min(1).max(200).optional(),
      clearMissing: z.boolean().default(false), dryRun: z.boolean().default(false),
    }), body));
  }

  @Get(":id")
  async get(@CurrentUser() u: SessionUser, @Param("id") id: string) {
    const items = await this.svc.items(id);
    await this.requireVisibleSites(u.id, items.map((i) => i.siteId));
    // Secret values never leave the server here: only whether one was set.
    return {
      changeset: await this.svc.getWithAuthor(id),
      items: items.map((i) => ({ ...i, valuePlain: i.valueSecretId ? null : i.valuePlain, secret: !!i.valueSecretId, valueSecretId: undefined })),
    };
  }

  @Put(":id/details")
  setDetails(@CurrentUser() u: SessionUser, @Param("id") id: string, @Body() body: unknown) {
    const b = parse(z.object({ title: z.string().trim().min(1).max(200), description: z.string().trim().max(2000).nullable() }), body);
    return this.record.setDetails(u.id, id, { title: b.title, description: b.description || null });
  }

  @Get(":id/activity")
  async activity(@CurrentUser() u: SessionUser, @Param("id") id: string) {
    await this.requireVisibleSites(u.id, (await this.svc.items(id)).map((i) => i.siteId));
    return this.record.activity(id);
  }

  @Get(":id/suggestions")
  async listSuggestions(@CurrentUser() user: SessionUser, @Param("id") id: string) {
    await this.svc.get(id);
    const suggestions = await this.suggestions.list(id);
    await this.requireVisibleSites(user.id, [...(await this.svc.items(id)), ...suggestions].map((row) => row.siteId));
    return suggestions;
  }

  @Post(":id/suggestions")
  suggest(@CurrentUser() user: SessionUser, @Param("id") id: string, @Body() body: unknown) {
    return this.suggestions.suggest(user.id, id, parseSuggestion(body));
  }

  @Post("suggestions/:suggestionId/apply")
  async applySuggestion(@CurrentUser() user: SessionUser, @Param("suggestionId") suggestionId: string) {
    await this.suggestions.apply(user.id, suggestionId);
    return { ok: true };
  }

  @Post("suggestions/:suggestionId/dismiss")
  async dismissSuggestion(@CurrentUser() user: SessionUser, @Param("suggestionId") suggestionId: string) {
    await this.suggestions.dismiss(user.id, suggestionId);
    return { ok: true };
  }

  @Put(":id/items")
  async setItem(@CurrentUser() u: SessionUser, @Param("id") id: string, @Body() body: unknown) {
    await this.svc.setItem(u.id, id, parse(Item, body));
    return { ok: true };
  }

  @Post(":id/items/remove")
  async removeItems(@CurrentUser() u: SessionUser, @Param("id") id: string, @Body() body: unknown) {
    const b = parse(z.object({ ids: z.array(z.string().uuid()).max(20000) }), body);
    return { removed: await this.svc.removeItems(u.id, id, b.ids) };
  }

  @Delete(":id")
  async discard(@CurrentUser() u: SessionUser, @Param("id") id: string) {
    await this.svc.discard(u.id, id);
    return { ok: true };
  }

  @Post(":id/submit")
  submit(@CurrentUser() u: SessionUser, @Param("id") id: string) {
    return this.svc.submit(u.id, id);
  }

  @Post(":id/review")
  review(@CurrentUser() u: SessionUser, @Param("id") id: string, @Body() body: unknown) {
    const b = parse(z.object({ decision: z.enum(["approved", "rejected"]), comment: z.string().max(2000).optional() }), body);
    return this.svc.review(u.id, id, b.decision, b.comment);
  }

  @Post(":id/schedule")
  schedule(@CurrentUser() u: SessionUser, @Param("id") id: string, @Body() body: unknown) {
    const b = parse(z.object({ at: z.string().datetime({ offset: true }), environmentIds: z.array(z.string().uuid()).max(20).default([]) }), body);
    return this.svc.schedule(u.id, id, new Date(b.at), b.environmentIds);
  }

  @Put(":id/expiry")
  setExpiry(@CurrentUser() u: SessionUser, @Param("id") id: string, @Body() body: unknown) {
    const b = parse(z.object({ expiresAt: z.string().datetime({ offset: true }).nullable() }), body);
    return this.svc.setExpiry(u.id, id, b.expiresAt ? new Date(b.expiresAt) : null);
  }

  @Post(":id/wait-for-release")
  waitForRelease(@CurrentUser() u: SessionUser, @Param("id") id: string, @Body() body: unknown) {
    const b = parse(z.object({ tag: ReleaseTag, environmentId: z.string().uuid() }), body);
    return this.svc.waitForRelease(u.id, id, b.tag, b.environmentId);
  }

  @Post(":id/unschedule")
  unschedule(@CurrentUser() u: SessionUser, @Param("id") id: string) {
    return this.svc.unschedule(u.id, id);
  }

  @Post(":id/publish")
  async publish(@CurrentUser() u: SessionUser, @Param("id") id: string) {
    // Same as a scheduled publication: a backup first, so the values before it can always be recovered.
    const cs = await this.svc.get(id);
    if (cs.status === "approved") await this.backups.create("pre_publish", u.id);
    return this.svc.publish(u.id, id);
  }
}
