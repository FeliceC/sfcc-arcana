import { Controller, Get, Query, Req, Res, UseGuards } from "@nestjs/common";
import type { FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { ExportService } from "./export.service";
import { CurrentUser, parse, SessionGuard } from "../common/http";
import type { SessionUser } from "../auth/auth.service";

@Controller("export")
@UseGuards(SessionGuard)
export class ExportController {
  constructor(private readonly svc: ExportService) {}

  /** GET /api/export/xml?sites=all or ?sites=<id>,<id> */
  @Get("xml")
  async xml(@CurrentUser() u: SessionUser, @Query() q: unknown, @Req() req: FastifyRequest, @Res() res: FastifyReply) {
    const { sites } = parse(z.object({ sites: z.string().default("all") }), q);
    const ids = sites === "all" ? "all" : sites.split(",").filter(Boolean);
    const r = await this.svc.exportSites(u.id, ids, req.ip);
    res
      .header("Content-Type", r.contentType)
      .header("Content-Disposition", `attachment; filename="${r.filename}"`)
      .header("X-Arcana-Omitted-Secrets", String(r.omittedSecrets))
      .header("Cache-Control", "no-store")
      .send(r.data);
  }
}
