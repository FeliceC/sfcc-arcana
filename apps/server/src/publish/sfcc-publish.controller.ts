import { Body, Controller, Get, Param, Post, UseGuards } from "@nestjs/common";
import { z } from "zod";
import { CurrentUser, parse, SessionGuard } from "../common/http";
import type { SessionUser } from "../auth/auth.service";
import { SfccPublishService } from "./sfcc-publish.service";

@Controller("changesets/:id/sfcc")
@UseGuards(SessionGuard)
export class SfccPublishController {
  constructor(private readonly publish: SfccPublishService) {}

  @Get()
  list(@CurrentUser() u: SessionUser, @Param("id") id: string) { return this.publish.list(u.id, parse(z.string().uuid(), id)); }

  @Post()
  push(@CurrentUser() u: SessionUser, @Param("id") id: string, @Body() body: unknown) {
    return this.publish.push(u.id, parse(z.string().uuid(), id), parse(z.object({ environmentId: z.string().uuid() }), body).environmentId);
  }
}
