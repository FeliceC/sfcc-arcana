import { Body, Controller, ForbiddenException, Get, Param, Post, Put, UseGuards } from "@nestjs/common";
import { z } from "zod";
import { CurrentUser, parse, SessionGuard } from "../common/http";
import type { SessionUser } from "../auth/auth.service";
import { DriftService } from "./drift.service";
import { PermissionsService } from "../permissions/permissions.service";

@Controller("drift")
@UseGuards(SessionGuard)
export class DriftController {
  constructor(private readonly drift: DriftService, private readonly perms: PermissionsService) {}

  @Get()
  overview(@CurrentUser() u: SessionUser) { return this.drift.overview(u.id); }

  @Get("schedule")
  async schedule(@CurrentUser() u: SessionUser) {
    if (!(await this.perms.can(u.id, "read"))) throw new ForbiddenException();
    const [schedule, state, next] = await Promise.all([this.drift.schedule(), this.drift.scheduledState(), this.drift.next()]);
    return { ...schedule, lastRunAt: state?.lastRunAt ?? null, next: next?.toISOString() ?? null };
  }

  @Put("schedule")
  async setSchedule(@CurrentUser() u: SessionUser, @Body() body: unknown) {
    if (!(await this.perms.can(u.id, "admin"))) throw new ForbiddenException();
    await this.drift.setSchedule(u.id, parse(z.object({ enabled: z.boolean(), at: z.string() }), body));
    return this.schedule(u);
  }

  @Get(":environmentId")
  latest(@CurrentUser() u: SessionUser, @Param("environmentId") id: string) { return this.drift.latest(u.id, parse(z.string().uuid(), id)); }

  @Post(":environmentId/run")
  run(@CurrentUser() u: SessionUser, @Param("environmentId") id: string) { return this.drift.run(u.id, parse(z.string().uuid(), id)); }

  @Post("reports/:reportId/adopt")
  adopt(@CurrentUser() u: SessionUser, @Param("reportId") id: string, @Body() body: unknown) {
    const picks = parse(z.object({ picks: z.array(z.object({ siteId: z.string().uuid(), definitionId: z.string().uuid() })).min(1).max(2000) }), body).picks;
    return this.drift.adoptSfccValues(u.id, parse(z.string().uuid(), id), picks);
  }
}
