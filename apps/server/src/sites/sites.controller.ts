import { Body, ConflictException, Controller, Delete, Param, Post, UseGuards } from "@nestjs/common";
import { z } from "zod";
import { SitesService } from "./sites.service";
import { CurrentUser, parse, SessionGuard } from "../common/http";
import type { SessionUser } from "../auth/auth.service";
import { LiveService } from "../live/live.service";

@Controller("sites")
@UseGuards(SessionGuard)
export class SitesController {
  constructor(private readonly svc: SitesService, private readonly live: LiveService) {}

  @Post()
  create(@CurrentUser() u: SessionUser, @Body() body: unknown) {
    return this.svc.create(u.id, parse(z.object({ sfccSiteId: z.string().trim(), name: z.string().max(120).optional() }), body));
  }

  /** POST /api/sites/reset with { confirm: "delete all data" }: empties sfcc-arcana, keeping people, roles and connections. */
  @Post("reset")
  async reset(@CurrentUser() u: SessionUser, @Body() body: unknown) {
    const { confirm } = parse(z.object({ confirm: z.string() }), body ?? {});
    if (!this.live.startBulkOperation("reset", u.displayName)) throw new ConflictException("An import or a reset is running: wait for it to finish");
    let ok = false;
    try {
      const result = await this.svc.reset(u.id, confirm);
      ok = true;
      return result;
    } finally {
      this.live.finishBulkOperation(ok);
    }
  }

  /** DELETE /api/sites/:id with { confirm: "<site id>" } */
  @Delete(":id")
  remove(@CurrentUser() u: SessionUser, @Param("id") id: string, @Body() body: unknown) {
    return this.svc.delete(u.id, id, parse(z.object({ confirm: z.string() }), body ?? {}).confirm);
  }
}
