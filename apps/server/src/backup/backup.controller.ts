import { Controller, ForbiddenException, Get, Param, Post, Res, UseGuards } from "@nestjs/common";
import type { FastifyReply } from "fastify";
import { BackupService } from "./backup.service";
import { CurrentUser, SessionGuard } from "../common/http";
import type { SessionUser } from "../auth/auth.service";
import { PermissionsService } from "../permissions/permissions.service";

@Controller("backups")
@UseGuards(SessionGuard)
export class BackupController {
  constructor(private readonly svc: BackupService, private readonly perms: PermissionsService) {}

  private async check(userId: string) {
    if (!(await this.perms.can(userId, "backup"))) throw new ForbiddenException();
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

  @Get(":id/download")
  async download(@CurrentUser() u: SessionUser, @Param("id") id: string, @Res() res: FastifyReply) {
    await this.check(u.id);
    const { name, data } = await this.svc.read(id);
    res.header("Content-Type", "application/gzip").header("Content-Disposition", `attachment; filename="${name}"`).send(data);
  }
}
