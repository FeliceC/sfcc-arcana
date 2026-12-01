import { Body, Controller, Delete, ForbiddenException, Get, Param, ParseUUIDPipe, Post, Put, Query, UseGuards } from "@nestjs/common";
import { z } from "zod";
import { CurrentUser, parse, SessionGuard } from "../common/http";
import type { SessionUser } from "../auth/auth.service";
import { PermissionsService } from "../permissions/permissions.service";
import { WebhooksService } from "./webhooks.service";
import { WebhookFormat } from "./chat-messages";

const Endpoint = z.object({
  name: z.string().max(100),
  url: z.string().max(2000),
  format: z.enum(WebhookFormat).optional(),
  events: z.array(z.string().max(100)).max(100),
  enabled: z.boolean().optional(),
  headers: z.record(z.string().max(100), z.string().max(4000)).nullable().optional(),
});

/** Outgoing webhooks, for admins. Signing secrets are shown once; extra headers can be replaced, never read back. */
@Controller("admin/webhooks")
@UseGuards(SessionGuard)
export class WebhooksController {
  constructor(private readonly webhooks: WebhooksService, private readonly perms: PermissionsService) {}

  private async admin(u: SessionUser) {
    if (!(await this.perms.can(u.id, "admin"))) throw new ForbiddenException("Admin permission required");
  }

  @Get()
  async list(@CurrentUser() u: SessionUser) {
    await this.admin(u);
    const [endpoints, allowedNetworks] = await Promise.all([this.webhooks.list(), this.webhooks.allowedNetworks()]);
    return { endpoints, allowedNetworks, events: this.webhooks.catalog() };
  }

  @Post()
  async create(@CurrentUser() u: SessionUser, @Body() body: unknown) { await this.admin(u); return this.webhooks.create(u.id, parse(Endpoint, body)); }

  @Get("preview")
  async preview(@CurrentUser() u: SessionUser, @Query("format") format: unknown) {
    await this.admin(u);
    return this.webhooks.preview(parse(z.enum(WebhookFormat), format));
  }

  @Put("networks")
  async networks(@CurrentUser() u: SessionUser, @Body() body: unknown) {
    await this.admin(u);
    return this.webhooks.saveAllowedNetworks(u.id, parse(z.object({ entries: z.array(z.string().max(253)).max(100) }), body).entries);
  }

  @Put(":id")
  async update(@CurrentUser() u: SessionUser, @Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    await this.admin(u); await this.webhooks.update(u.id, id, parse(Endpoint, body)); return { ok: true };
  }

  @Delete(":id")
  async remove(@CurrentUser() u: SessionUser, @Param("id", ParseUUIDPipe) id: string) { await this.admin(u); await this.webhooks.remove(u.id, id); return { ok: true }; }

  @Post(":id/secret")
  async rotate(@CurrentUser() u: SessionUser, @Param("id", ParseUUIDPipe) id: string) { await this.admin(u); return this.webhooks.rotateSecret(u.id, id); }

  @Post(":id/test")
  async test(@CurrentUser() u: SessionUser, @Param("id", ParseUUIDPipe) id: string) { await this.admin(u); return this.webhooks.sendTest(u.id, id); }

  @Get(":id/deliveries")
  async deliveries(@CurrentUser() u: SessionUser, @Param("id", ParseUUIDPipe) id: string) { await this.admin(u); return this.webhooks.deliveries(id); }

  @Post("deliveries/:deliveryId/retry")
  async retry(@CurrentUser() u: SessionUser, @Param("deliveryId", ParseUUIDPipe) deliveryId: string) {
    await this.admin(u); await this.webhooks.redeliver(u.id, deliveryId); return { ok: true };
  }
}
