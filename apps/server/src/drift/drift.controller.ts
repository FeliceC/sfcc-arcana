import { Body, Controller, Get, Param, Post, UseGuards } from "@nestjs/common";
import { z } from "zod";
import { CurrentUser, parse, SessionGuard } from "../common/http";
import type { SessionUser } from "../auth/auth.service";
import { DriftService } from "./drift.service";

@Controller("drift")
@UseGuards(SessionGuard)
export class DriftController {
  constructor(private readonly drift: DriftService) {}

  @Get()
  overview(@CurrentUser() u: SessionUser) { return this.drift.overview(u.id); }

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
