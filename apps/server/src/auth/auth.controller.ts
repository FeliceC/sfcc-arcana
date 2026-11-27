import { Body, Controller, Get, HttpCode, Post, Req, Res, UseGuards } from "@nestjs/common";
import type { FastifyReply, FastifyRequest } from "fastify";
import "@fastify/cookie";
import { z } from "zod";
import { AuthService, type SessionUser } from "./auth.service";
import { CurrentUser, parse, SESSION_COOKIE, SessionGuard, tokenFrom } from "../common/http";
import { PermissionsService } from "../permissions/permissions.service";
import { LiveService } from "../live/live.service";

const Credentials = z.object({ email: z.string().email(), password: z.string().min(1) });
const Setup = z.object({ email: z.string().email(), displayName: z.string().min(1), password: z.string().min(12) });

const cookieOpts = {
  path: "/", httpOnly: true, sameSite: "strict" as const,
  secure: process.env.ARCANA_SECURE_COOKIES === "true",
};

@Controller("auth")
export class AuthController {
  constructor(private readonly auth: AuthService, private readonly perms: PermissionsService, private readonly live: LiveService) {}

  @Get("status")
  async status() {
    return { needsSetup: await this.auth.needsSetup(), demo: process.env.ARCANA_DEMO === "true" };
  }

  @Post("setup")
  async setup(@Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const b = parse(Setup, body);
    await this.auth.setup(b.email, b.displayName, b.password);
    const { token, user } = await this.auth.login(b.email, b.password, req.ip);
    res.setCookie(SESSION_COOKIE, token, cookieOpts);
    return { user };
  }

  @Post("login")
  @HttpCode(200)
  async login(@Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const b = parse(Credentials, body);
    const { token, user } = await this.auth.login(b.email, b.password, req.ip);
    res.setCookie(SESSION_COOKIE, token, cookieOpts);
    return { user };
  }

  @Post("logout")
  @HttpCode(204)
  async logout(@Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const token = tokenFrom(req);
    if (token) { await this.auth.logout(token); this.live.endSession(token); }
    res.clearCookie(SESSION_COOKIE, { path: "/" });
  }

  @Get("me")
  @UseGuards(SessionGuard)
  async me(@CurrentUser() user: SessionUser) {
    const grants = await this.perms.grantsFor(user.id);
    return { user, grants: grants.map(({ action, siteId, groupId, instanceType }) => ({ action, siteId, groupId, instanceType })) };
  }
}
