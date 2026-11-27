import { Body, Controller, Delete, ForbiddenException, Get, Param, Post, Put, Res, UseGuards } from "@nestjs/common";
import type { FastifyReply } from "fastify";
import { z } from "zod";
import { BackupService } from "./backup.service";
import { CurrentUser, parse, SessionGuard } from "../common/http";
import type { SessionUser } from "../auth/auth.service";
import { PermissionsService } from "../permissions/permissions.service";
import { RestoreService } from "../restore/restore.service";

const RestoreBody = z.object({ siteId: z.string().uuid().optional(), dryRun: z.boolean().default(true), title: z.string().min(1).max(200).optional() });

@Controller("backups")
@UseGuards(SessionGuard)
export class BackupController {
  constructor(private readonly svc: BackupService, private readonly perms: PermissionsService, private readonly restore: RestoreService) {}

  private async check(userId: string, action: "backup" | "admin" = "backup") {
    if (!(await this.perms.can(userId, action))) throw new ForbiddenException();
  }

  @Get()
  async list(@CurrentUser() u: SessionUser) {
    await this.check(u.id);
    return this.svc.list();
  }

  @Post()
  async create(@CurrentUser() u: SessionUser) {
    await this.check(u.id);
    return this.svc.create("manual", u.id);
  }

  @Get("schedule")
  async schedule(@CurrentUser() u: SessionUser) {
    await this.check(u.id);
    return { ...(await this.svc.schedule()), next: (await this.svc.next())?.toISOString() ?? null };
  }

  @Put("schedule")
  async setSchedule(@CurrentUser() u: SessionUser, @Body() body: unknown) {
    await this.check(u.id, "admin");
    const b = parse(z.object({ everyHours: z.number(), keep: z.number(), at: z.string().nullable().optional() }), body);
    await this.svc.setSchedule(u.id, b);
    return this.schedule(u);
  }

  @Delete(":id")
  async remove(@CurrentUser() u: SessionUser, @Param("id") id: string) {
    await this.check(u.id, "admin");
    await this.svc.remove(parse(z.string().uuid(), id), u.id);
    return { ok: true };
  }

  /** Builds a changeset that brings the values back to what this backup holds. Nothing is written until it is approved and published. */
  @Post(":id/restore")
  async restoreValues(@CurrentUser() u: SessionUser, @Param("id") id: string, @Body() body: unknown) {
    const b = parse(RestoreBody, body ?? {});
    return this.restore.fromBackup(u.id, parse(z.string().uuid(), id), { siteId: b.siteId, dryRun: b.dryRun, title: b.title ?? "Restore from backup" });
  }

  @Get(":id/download")
  async download(@CurrentUser() u: SessionUser, @Param("id") id: string, @Res() res: FastifyReply) {
    await this.check(u.id);
    const { name, data } = await this.svc.read(id);
    res.header("Content-Type", "application/octet-stream").header("Content-Disposition", `attachment; filename="${name}"`).send(data);
  }
}
