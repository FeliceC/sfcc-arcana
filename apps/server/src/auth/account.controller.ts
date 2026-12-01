import { Body, Controller, Get, HttpCode, Post, Req, UseGuards } from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import { z } from "zod";
import { AuthService, type SessionUser } from "./auth.service";
import { TwoFactorService } from "./two-factor.service";
import { CurrentUser, parse, SessionGuard, tokenFrom } from "../common/http";
import { LiveService } from "../live/live.service";

const PasswordChange = z.object({ currentPassword: z.string().min(1), newPassword: z.string().min(12) });
const Code = z.object({ code: z.string().min(1).max(40) });
const Password = z.object({ password: z.string().min(1) });
const Disable = z.object({ password: z.string().min(1), code: z.string().min(1).max(40) });

/** The signed-in person's own account: password and two-factor. */
@Controller("account")
@UseGuards(SessionGuard)
export class AccountController {
  constructor(private readonly auth: AuthService, private readonly twoFactor: TwoFactorService, private readonly live: LiveService) {}

  @Get()
  security(@CurrentUser() user: SessionUser) {
    return this.twoFactor.accountSecurity(user.id);
  }

  @Post("password")
  @HttpCode(200)
  async changePassword(@CurrentUser() user: SessionUser, @Body() body: unknown, @Req() req: FastifyRequest) {
    const b = parse(PasswordChange, body);
    const currentToken = tokenFrom(req)!;
    await this.auth.changePassword({ userId: user.id, currentToken, currentPassword: b.currentPassword, newPassword: b.newPassword, ip: req.ip });
    this.live.endOtherSessions(user.id, currentToken);
    return { ok: true };
  }

  @Post("two-factor/setup")
  @HttpCode(200)
  beginTwoFactor(@CurrentUser() user: SessionUser, @Body() body: unknown) {
    return this.twoFactor.beginSetup(user.id, parse(Password, body).password);
  }

  @Post("two-factor/confirm")
  @HttpCode(200)
  async confirmTwoFactor(@CurrentUser() user: SessionUser, @Body() body: unknown) {
    return { recoveryCodes: await this.twoFactor.confirmSetup(user.id, parse(Code, body).code) };
  }

  @Post("two-factor/disable")
  @HttpCode(200)
  async disableTwoFactor(@CurrentUser() user: SessionUser, @Body() body: unknown) {
    await this.twoFactor.disable(user.id, parse(Disable, body));
    return { ok: true };
  }
}
