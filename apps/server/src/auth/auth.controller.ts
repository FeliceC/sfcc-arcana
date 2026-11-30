import { Body, Controller, Get, HttpCode, Post, Req, Res, UseGuards } from "@nestjs/common";
import type { FastifyReply, FastifyRequest } from "fastify";
import "@fastify/cookie";
import { z } from "zod";
import { AuthService, type SessionUser } from "./auth.service";
import { CurrentUser, parse, SESSION_COOKIE, SessionGuard, tokenFrom } from "../common/http";
import { PermissionsService } from "../permissions/permissions.service";
import { LiveService } from "../live/live.service";
import { OidcLoginError, OidcService, type OidcPending } from "./oidc.service";

const OIDC_COOKIE = "arcana_oidc";
/** Lax, not Strict: the browser must send it back on the top-level redirect from the provider. */
const oidcCookieOpts = { path: "/api/auth/oidc", httpOnly: true, sameSite: "lax" as const, secure: process.env.ARCANA_SECURE_COOKIES === "true", maxAge: 600 };

const Credentials = z.object({ email: z.string().email(), password: z.string().min(1) });
const SecondStep = z.object({ challenge: z.string().min(1).max(200), code: z.string().min(1).max(40) });
const Setup = z.object({ email: z.string().email(), displayName: z.string().min(1), password: z.string().min(12) });

const cookieOpts = {
  path: "/", httpOnly: true, sameSite: "strict" as const,
  secure: process.env.ARCANA_SECURE_COOKIES === "true",
};

@Controller("auth")
export class AuthController {
  constructor(private readonly auth: AuthService, private readonly perms: PermissionsService, private readonly live: LiveService, private readonly oidc: OidcService) {}

  @Get("status")
  async status() {
    return {
      needsSetup: await this.auth.needsSetup(), demo: process.env.ARCANA_DEMO === "true",
      oidc: await this.oidc.publicInfo(),
    };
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
    const result = await this.auth.signIn(b.email, b.password, req.ip);
    if ("challenge" in result) return { challenge: result.challenge };
    res.setCookie(SESSION_COOKIE, result.token, cookieOpts);
    return { user: result.user };
  }

  /** Second step for accounts with two-factor on: the challenge from /login and a TOTP or recovery code. */
  @Post("login/two-factor")
  @HttpCode(200)
  async loginTwoFactor(@Body() body: unknown, @Req() req: FastifyRequest, @Res({ passthrough: true }) res: FastifyReply) {
    const b = parse(SecondStep, body);
    const { token, user } = await this.auth.completeSignIn({ challenge: b.challenge, code: b.code, ip: req.ip });
    res.setCookie(SESSION_COOKIE, token, cookieOpts);
    return { user };
  }

  /** Sends the browser to the provider. */
  @Get("oidc/start")
  async oidcStart(@Res() res: FastifyReply) {
    if (!(await this.oidc.publicInfo())) return res.code(404).send({ statusCode: 404, message: "OpenID Connect is not configured" });
    try {
      const { url, pending } = await this.oidc.start();
      res.setCookie(OIDC_COOKIE, JSON.stringify(pending), oidcCookieOpts);
      return res.redirect(url, 302);
    } catch {
      return res.redirect("/?oidc_error=provider", 302);
    }
  }

  /** The provider sends the browser back here with a code; on success we set the session and go to the app. */
  @Get("oidc/callback")
  async oidcCallback(@Req() req: FastifyRequest, @Res() res: FastifyReply) {
    const raw = (req as FastifyRequest & { cookies?: Record<string, string | undefined> }).cookies?.[OIDC_COOKIE];
    res.clearCookie(OIDC_COOKIE, { path: oidcCookieOpts.path });
    const query = req.query as Record<string, string>;
    if (!raw || !(await this.oidc.publicInfo())) return res.redirect("/?oidc_error=failed", 302);
    if (query.error) return res.redirect(`/?oidc_error=${query.error === "access_denied" ? "denied" : "failed"}`, 302);
    let pending: OidcPending;
    try { pending = JSON.parse(raw) as OidcPending; } catch { return res.redirect("/?oidc_error=failed", 302); }
    try {
      const { token } = await this.oidc.finish(query, pending, req.ip);
      res.setCookie(SESSION_COOKIE, token, cookieOpts);
      return res.redirect("/", 302);
    } catch (e) {
      const code = e instanceof OidcLoginError ? e.code : "failed";
      return res.redirect(`/?oidc_error=${code}`, 302);
    }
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