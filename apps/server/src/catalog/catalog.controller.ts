import { Controller, ForbiddenException, Get, Inject, Param, Query, Req, UseGuards, Post } from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import { asc } from "drizzle-orm";
import { z } from "zod";
import { DB } from "../db/tokens";
import type { Database } from "../db/types";
import { approvalPolicies, preferenceDefinitions, sites } from "../db/schema";
import { CurrentUser, parse, SessionGuard } from "../common/http";
import type { SessionUser } from "../auth/auth.service";
import { ValuesService } from "../values/values.service";
import { PermissionsService } from "../permissions/permissions.service";

const Instance = z.enum(["sandbox", "development", "staging", "production"]);

@Controller()
@UseGuards(SessionGuard)
export class CatalogController {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly values: ValuesService,
    private readonly perms: PermissionsService,
  ) {}

  /** Only the sites the person may see: a grant on the site, or a grant without a site (that covers all of them). */
  @Get("sites")
  async sites(@CurrentUser() u: SessionUser) {
    const all = await this.db.select().from(sites).orderBy(asc(sites.name));
    const gs = await this.perms.grantsFor(u.id);
    if (gs.some((g) => g.action === "admin" || !g.siteId)) return all;
    const ids = new Set(gs.map((g) => g.siteId));
    return all.filter((s) => ids.has(s.id));
  }

  @Get("definitions")
  definitions() {
    return this.db.select().from(preferenceDefinitions).orderBy(asc(preferenceDefinitions.groupId), asc(preferenceDefinitions.attributeId));
  }

  @Get("policies")
  policies() {
    return this.db.select().from(approvalPolicies);
  }

  @Get("sites/:siteId/values")
  async current(@CurrentUser() u: SessionUser, @Param("siteId") siteId: string) {
    if (!(await this.perms.canSeeSite(u.id, siteId))) throw new ForbiddenException();
    return this.values.current(siteId);
  }

  @Get("sites/:siteId/history")
  async history(@CurrentUser() u: SessionUser, @Param("siteId") siteId: string, @Query() q: unknown) {
    if (!(await this.perms.canSeeSite(u.id, siteId))) throw new ForbiddenException();
    const p = parse(z.object({ definitionId: z.string().uuid(), instanceType: Instance, locale: z.string().optional() }), q);
    return this.values.history(siteId, p.definitionId, p.instanceType, p.locale ?? "");
  }

  @Post("secrets/:versionId/reveal")
  async reveal(@CurrentUser() u: SessionUser, @Param("versionId") versionId: string, @Req() req: FastifyRequest) {
    return { value: await this.values.revealSecret(u.id, versionId, req.ip) };
  }
}
