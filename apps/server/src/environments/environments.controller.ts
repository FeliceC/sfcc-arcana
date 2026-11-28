import { Body, Controller, Delete, ForbiddenException, Get, Param, Post, Put, UseGuards } from "@nestjs/common";
import { z } from "zod";
import { EnvironmentsService } from "./environments.service";
import { CurrentUser, parse, SessionGuard } from "../common/http";
import type { SessionUser } from "../auth/auth.service";
import { PermissionsService } from "../permissions/permissions.service";

const Env = z.object({
  name: z.string().min(1).max(80),
  shortCode: z.string().max(20),
  organizationId: z.string().max(40),
  clientId: z.string().max(200).nullable().optional(),
  clientSecret: z.string().max(500).nullable().optional(),
});

@Controller("admin/environments")
@UseGuards(SessionGuard)
export class EnvironmentsController {
  constructor(private readonly svc: EnvironmentsService, private readonly perms: PermissionsService) {}

  private async admin(u: SessionUser) {
    if (!(await this.perms.can(u.id, "admin"))) throw new ForbiddenException("Admin permission required");
  }

  @Get()
  async list(@CurrentUser() u: SessionUser) { await this.admin(u); return this.svc.list(); }

  @Post()
  async create(@CurrentUser() u: SessionUser, @Body() body: unknown) { await this.admin(u); return this.svc.create(u.id, parse(Env, body)); }

  @Put(":id")
  async update(@CurrentUser() u: SessionUser, @Param("id") id: string, @Body() body: unknown) {
    await this.admin(u); await this.svc.update(u.id, id, parse(Env, body)); return { ok: true };
  }

  @Delete(":id")
  async remove(@CurrentUser() u: SessionUser, @Param("id") id: string) { await this.admin(u); await this.svc.remove(u.id, id); return { ok: true }; }

  @Post(":id/test")
  async test(@CurrentUser() u: SessionUser, @Param("id") id: string) { await this.admin(u); return this.svc.test(u.id, id); }
}
