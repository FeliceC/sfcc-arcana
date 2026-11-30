import { Body, Controller, Delete, ForbiddenException, Get, Param, Patch, Post, Put, UseGuards } from "@nestjs/common";
import { z } from "zod";
import { AdminService } from "./admin.service";
import { CurrentUser, parse, SessionGuard } from "../common/http";
import type { SessionUser } from "../auth/auth.service";
import { PermissionsService } from "../permissions/permissions.service";
import { TwoFactorService } from "../auth/two-factor.service";
import { permissionAction, instanceType } from "../db/schema";

const Instance = z.enum(instanceType.enumValues).nullable().optional();
const Grant = z.object({
  action: z.enum(permissionAction.enumValues),
  siteId: z.string().uuid().nullable().optional(),
  groupId: z.string().min(1).nullable().optional(),
  instanceType: Instance,
});
const Policy = z.object({
  siteId: z.string().uuid().nullable().optional(),
  groupId: z.string().min(1).nullable().optional(),
  instanceType: Instance,
  requiredApprovals: z.number().int().min(0).max(10),
  allowSelfApproval: z.boolean(),
});

/** Everything here requires the `admin` permission. */
@Controller("admin")
@UseGuards(SessionGuard)
export class AdminController {
  constructor(private readonly svc: AdminService, private readonly perms: PermissionsService, private readonly twoFactor: TwoFactorService) {}

  private async admin(u: SessionUser) {
    if (!(await this.perms.can(u.id, "admin"))) throw new ForbiddenException("Admin permission required");
  }

  @Get("users")
  async users(@CurrentUser() u: SessionUser) { await this.admin(u); return this.svc.listUsers(); }

  @Post("users")
  async createUser(@CurrentUser() u: SessionUser, @Body() body: unknown) {
    await this.admin(u);
    const b = parse(z.object({
      email: z.string().email(), displayName: z.string().min(1).max(120), password: z.string().min(12),
      roleIds: z.array(z.string().uuid()).default([]),
    }), body);
    await this.svc.rolesExist(b.roleIds);
    return this.svc.createUser(u.id, b.email, b.displayName, b.password, b.roleIds);
  }

  @Patch("users/:id")
  async updateUser(@CurrentUser() u: SessionUser, @Param("id") id: string, @Body() body: unknown) {
    await this.admin(u);
    const b = parse(z.object({
      displayName: z.string().min(1).max(120).optional(), disabled: z.boolean().optional(),
      roleIds: z.array(z.string().uuid()).optional(), password: z.string().min(12).optional(),
    }), body);
    if (b.roleIds) await this.svc.rolesExist(b.roleIds);
    await this.svc.updateUser(u.id, id, b);
    return { ok: true };
  }

  /** For someone who lost their authenticator: they sign in with the password alone, then set two-factor up again. */
  @Delete("users/:id/two-factor")
  async resetTwoFactor(@CurrentUser() u: SessionUser, @Param("id") id: string) {
    await this.admin(u);
    await this.twoFactor.reset(u.id, id);
    return { ok: true };
  }

  @Get("roles")
  async roles(@CurrentUser() u: SessionUser) { await this.admin(u); return this.svc.listRoles(); }

  @Post("roles")
  async createRole(@CurrentUser() u: SessionUser, @Body() body: unknown) {
    await this.admin(u);
    const b = parse(z.object({ name: z.string().min(1).max(80), description: z.string().max(300).optional(), grants: z.array(Grant).default([]) }), body);
    return this.svc.createRole(u.id, b.name, b.description, b.grants);
  }

  @Put("roles/:id")
  async updateRole(@CurrentUser() u: SessionUser, @Param("id") id: string, @Body() body: unknown) {
    await this.admin(u);
    const b = parse(z.object({ name: z.string().min(1).max(80).optional(), description: z.string().max(300).optional(), grants: z.array(Grant).optional() }), body);
    await this.svc.updateRole(u.id, id, b);
    return { ok: true };
  }

  @Delete("roles/:id")
  async deleteRole(@CurrentUser() u: SessionUser, @Param("id") id: string) {
    await this.admin(u);
    await this.svc.deleteRole(u.id, id);
    return { ok: true };
  }

  @Put("policies")
  async policies(@CurrentUser() u: SessionUser, @Body() body: unknown) {
    await this.admin(u);
    await this.svc.replacePolicies(u.id, parse(z.object({ policies: z.array(Policy) }), body).policies);
    return { ok: true };
  }

  @Get("audit")
  async audit(@CurrentUser() u: SessionUser) { await this.admin(u); return this.svc.auditLog(); }
}