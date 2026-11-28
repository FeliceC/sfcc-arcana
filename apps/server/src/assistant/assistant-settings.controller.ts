import { Body, Controller, ForbiddenException, Get, Put, UseGuards } from "@nestjs/common";
import { z } from "zod";
import { CurrentUser, parse, SessionGuard } from "../common/http";
import type { SessionUser } from "../auth/auth.service";
import { PermissionsService } from "../permissions/permissions.service";
import { ASSISTANT_EFFORTS, AssistantSettingsService } from "./assistant-settings.service";

@Controller("admin/assistant")
@UseGuards(SessionGuard)
export class AssistantSettingsController {
  constructor(private readonly settings: AssistantSettingsService, private readonly perms: PermissionsService) {}

  private async admin(u: SessionUser) {
    if (!(await this.perms.can(u.id, "admin"))) throw new ForbiddenException("Admin permission required");
  }

  @Get()
  async get(@CurrentUser() u: SessionUser) { await this.admin(u); return this.settings.view(); }

  @Put()
  async save(@CurrentUser() u: SessionUser, @Body() body: unknown) {
    await this.admin(u);
    return this.settings.save(u.id, parse(z.object({
      enabled: z.boolean(), effort: z.enum(ASSISTANT_EFFORTS), maxLevel: z.enum(["read", "propose"]), apiKey: z.string().max(400).optional(),
    }), body));
  }
}
