import { Body, Controller, Delete, Param, Post, UseGuards } from "@nestjs/common";
import { z } from "zod";
import { SitesService } from "./sites.service";
import { CurrentUser, parse, SessionGuard } from "../common/http";
import type { SessionUser } from "../auth/auth.service";

@Controller("sites")
@UseGuards(SessionGuard)
export class SitesController {
  constructor(private readonly svc: SitesService) {}

  @Post()
  create(@CurrentUser() u: SessionUser, @Body() body: unknown) {
    return this.svc.create(u.id, parse(z.object({ sfccSiteId: z.string().trim(), name: z.string().max(120).optional() }), body));
  }

  /** DELETE /api/sites/:id with { confirm: "<site id>" } */
  @Delete(":id")
  remove(@CurrentUser() u: SessionUser, @Param("id") id: string, @Body() body: unknown) {
    return this.svc.delete(u.id, id, parse(z.object({ confirm: z.string() }), body ?? {}).confirm);
  }
}
