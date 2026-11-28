import { Body, Controller, Delete, Get, Param, Post, UseGuards } from "@nestjs/common";
import { z } from "zod";
import { CurrentUser, parse, SessionGuard } from "../common/http";
import type { SessionUser } from "../auth/auth.service";
import { ApiTokensService, TOKEN_MAX_DAYS } from "./api-tokens.service";

/** Each person manages their own tokens, from a signed-in session only: a token can't create tokens. */
@Controller("tokens")
@UseGuards(SessionGuard)
export class ApiTokensController {
  constructor(private readonly tokens: ApiTokensService) {}

  @Get()
  list(@CurrentUser() u: SessionUser) { return this.tokens.list(u.id); }

  @Post()
  create(@CurrentUser() u: SessionUser, @Body() body: unknown) {
    return this.tokens.create(u.id, parse(z.object({
      name: z.string().trim().min(1).max(80), level: z.enum(["read", "propose"]), days: z.number().int().min(1).max(TOKEN_MAX_DAYS),
    }), body));
  }

  @Delete(":id")
  async revoke(@CurrentUser() u: SessionUser, @Param("id") id: string) { await this.tokens.revoke(u.id, parse(z.string().uuid(), id)); return { ok: true }; }
}
