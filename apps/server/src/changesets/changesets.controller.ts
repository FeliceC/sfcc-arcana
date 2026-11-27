import { Body, Controller, Delete, ForbiddenException, Get, Param, Post, Put, UseGuards } from "@nestjs/common";
import { PermissionsService } from "../permissions/permissions.service";
import { z } from "zod";
import { ChangesetsService } from "./changesets.service";
import { CurrentUser, parse, SessionGuard } from "../common/http";
import type { SessionUser } from "../auth/auth.service";
import { BackupService } from "../backup/backup.service";

const Item = z.object({
  siteId: z.string().uuid(),
  definitionId: z.string().uuid(),
  instanceType: z.enum(["sandbox", "development", "staging", "production"]),
  locale: z.string().optional(),
  value: z.unknown(),
});

@Controller("changesets")
@UseGuards(SessionGuard)
export class ChangesetsController {
  constructor(private readonly svc: ChangesetsService, private readonly backups: BackupService, private readonly perms: PermissionsService) {}

  @Get()
  list() {
    return this.svc.list();
  }

  @Post()
  create(@CurrentUser() u: SessionUser, @Body() body: unknown) {
    return this.svc.create(u.id, parse(z.object({ title: z.string().min(1).max(200) }), body).title);
  }

  @Get(":id")
  async get(@CurrentUser() u: SessionUser, @Param("id") id: string) {
    const items = await this.svc.items(id);
    // Values of a site you can't see stay hidden, as everywhere else.
    for (const siteId of new Set(items.map((i) => i.siteId))) {
      if (!(await this.perms.canSeeSite(u.id, siteId))) throw new ForbiddenException("This changeset touches a site you can't see");
    }
    // Secret values never leave the server here: only whether one was set.
    return {
      changeset: await this.svc.get(id),
      items: items.map((i) => ({ ...i, valuePlain: i.valueSecretId ? null : i.valuePlain, secret: !!i.valueSecretId, valueSecretId: undefined })),
    };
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
    const b = parse(z.object({ at: z.string().datetime({ offset: true }) }), body);
    return this.svc.schedule(u.id, id, new Date(b.at));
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
