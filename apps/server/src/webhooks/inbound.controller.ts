import { Body, Controller, Delete, ForbiddenException, Get, Param, ParseUUIDPipe, Post, Put, Query, Req, UseGuards } from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import { z } from "zod";
import { CurrentUser, parse, SessionGuard } from "../common/http";
import type { SessionUser } from "../auth/auth.service";
import { PermissionsService } from "../permissions/permissions.service";
import { InboundWebhooksService } from "./inbound.service";

/** Managing incoming webhooks, for admins. */
@Controller("admin/inbound-webhooks")
@UseGuards(SessionGuard)
export class InboundWebhooksAdminController {
  constructor(private readonly inbound: InboundWebhooksService, private readonly perms: PermissionsService) {}

  private async admin(u: SessionUser) {
    if (!(await this.perms.can(u.id, "admin"))) throw new ForbiddenException("Admin permission required");
  }

  @Get()
  async list(@CurrentUser() u: SessionUser) { await this.admin(u); return { hooks: await this.inbound.list(), actions: this.inbound.actions() }; }

  @Post()
  async create(@CurrentUser() u: SessionUser, @Body() body: unknown) {
    await this.admin(u); return this.inbound.create(u.id, parse(z.object({ name: z.string().max(100), action: z.string().max(100) }), body));
  }

  @Put(":id")
  async update(@CurrentUser() u: SessionUser, @Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    await this.admin(u); await this.inbound.setEnabled(u.id, id, parse(z.object({ enabled: z.boolean() }), body).enabled); return { ok: true };
  }

  @Delete(":id")
  async remove(@CurrentUser() u: SessionUser, @Param("id", ParseUUIDPipe) id: string) { await this.admin(u); await this.inbound.remove(u.id, id); return { ok: true }; }
}

/** POST /api/hooks/<token>: the URL is the credential, so it carries no session. */
@Controller("hooks")
export class InboundWebhooksController {
  constructor(private readonly inbound: InboundWebhooksService) {}

  @Post(":token")
  call(@Param("token") token: string, @Query() query: Record<string, string | undefined>, @Req() req: FastifyRequest) {
    return this.inbound.call(token.slice(0, 200), { body: req.body, query, ip: req.ip });
  }
}
