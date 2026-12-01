import { Body, Controller, Get, Param, Post, UseGuards } from "@nestjs/common";
import { z } from "zod";
import { CurrentUser, parse, SessionGuard } from "../common/http";
import type { SessionUser } from "../auth/auth.service";
import { RestoreService } from "./restore.service";

@Controller("restore")
@UseGuards(SessionGuard)
export class RestoreController {
  constructor(private readonly svc: RestoreService) {}

  /** Time machine: a changeset that brings values back to how they were at `at`. */
  @Post("point-in-time")
  pointInTime(@CurrentUser() u: SessionUser, @Body() body: unknown) {
    const b = parse(z.object({
      at: z.string().datetime({ offset: true }), siteId: z.string().uuid().optional(),
      dryRun: z.boolean().default(true), title: z.string().min(1).max(200).optional(),
    }), body);
    return this.svc.pointInTime(u.id, new Date(b.at), { siteId: b.siteId, dryRun: b.dryRun, title: b.title ?? `Back to ${b.at}` });
  }

  /** A draft changeset that undoes a published one. */
  @Post("changeset/:id")
  revert(@CurrentUser() u: SessionUser, @Param("id") id: string, @Body() body: unknown) {
    const b = parse(z.object({ dryRun: z.boolean().default(true) }), body ?? {});
    return this.svc.revert(u.id, parse(z.string().uuid(), id), { dryRun: b.dryRun });
  }

  /** The values a published changeset replaced. */
  @Get("changeset/:id/before")
  valuesBefore(@CurrentUser() u: SessionUser, @Param("id") id: string) {
    return this.svc.valuesBefore(u.id, parse(z.string().uuid(), id));
  }

  /** Later values that reverting the changeset would replace. */
  @Get("changeset/:id/overwrites")
  overwrites(@CurrentUser() u: SessionUser, @Param("id") id: string) {
    return this.svc.revertOverwrites(u.id, parse(z.string().uuid(), id));
  }
}
