import { Body, Controller, Get, Post, UseGuards } from "@nestjs/common";
import { z } from "zod";
import { CurrentUser, parse, SessionGuard } from "../common/http";
import type { SessionUser } from "../auth/auth.service";
import { AssistantService } from "./assistant.service";

@Controller("assistant")
@UseGuards(SessionGuard)
export class AssistantController {
  constructor(private readonly assistant: AssistantService) {}

  @Get()
  status() { return this.assistant.status(); }

  @Post("chat")
  chat(@CurrentUser() u: SessionUser, @Body() body: unknown) {
    return this.assistant.chat(u, parse(z.object({ conversationId: z.string().uuid().optional(), message: z.string().max(4000), site: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).optional() }), body));
  }
}
