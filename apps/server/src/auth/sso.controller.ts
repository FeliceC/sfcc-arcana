import { Body, Controller, ForbiddenException, Get, Post, Put, UseGuards } from "@nestjs/common";
import { z } from "zod";
import { CurrentUser, parse, SessionGuard } from "../common/http";
import type { SessionUser } from "./auth.service";
import { PermissionsService } from "../permissions/permissions.service";
import { OidcService } from "./oidc.service";

const Settings = z.object({
  enabled: z.boolean(),
  issuer: z.string().max(500),
  clientId: z.string().max(300),
  clientSecret: z.string().max(2000).optional(),
  scopes: z.string().max(300),
  label: z.string().max(60),
  publicUrl: z.string().max(500),
  linkByEmail: z.boolean(),
});

/** Single sign-on settings, for admins. The client secret can be replaced but is never sent back. */
@Controller("admin/sso")
@UseGuards(SessionGuard)
export class SsoController {
  constructor(private readonly oidc: OidcService, private readonly perms: PermissionsService) {}

  private async admin(u: SessionUser) {
    if (!(await this.perms.can(u.id, "admin"))) throw new ForbiddenException("Admin permission required");
  }

  @Get()
  async get(@CurrentUser() u: SessionUser) { await this.admin(u); return this.oidc.settingsView(); }

  @Put()
  async save(@CurrentUser() u: SessionUser, @Body() body: unknown) { await this.admin(u); return this.oidc.saveSettings(u.id, parse(Settings, body)); }

  @Get("roles")
  async roles(@CurrentUser() u: SessionUser) { await this.admin(u); return this.oidc.roleMapping(); }

  @Put("roles")
  async saveRoles(@CurrentUser() u: SessionUser, @Body() body: unknown) {
    await this.admin(u);
    return this.oidc.saveRoleMapping(u.id, parse(z.object({
      claim: z.string().max(100),
      mappings: z.array(z.object({ group: z.string().max(300), roleId: z.string().uuid() })).max(500),
    }), body));
  }

  @Post("test")
  async test(@CurrentUser() u: SessionUser, @Body() body: unknown) {
    await this.admin(u);
    return this.oidc.testIssuer(parse(z.object({ issuer: z.string().min(1).max(500) }), body).issuer);
  }
}
