import { BadRequestException, ConflictException, Controller, Post, Query, Req, UseGuards } from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import { z } from "zod";
import { ImportService } from "./import.service";
import { ImportFormatError } from "./parse";
import { BackupService } from "../backup/backup.service";
import { LiveService } from "../live/live.service";
import { CurrentUser, parse, SessionGuard } from "../common/http";
import type { SessionUser } from "../auth/auth.service";
import { AuditService } from "../audit/audit.service";
import type { ImportReport } from "./import.service";

/** What an analysis found, in numbers: the webhook event carries no values. */
export const analyzedDetails = (r: ImportReport, file?: string) => ({
  file: file ?? null, sites: r.perSite.map((s) => s.site), values: r.perSite.reduce((n, s) => n + s.values, 0),
  changes: r.changes.length, unchanged: r.unchanged, unknown: r.unknown.length, invalid: r.invalid.length,
});

/**
 * POST /api/import?dryRun=true&name=<file name>[&site=<sfcc site id>]
 * Body: the zip of a site export, or one preferences.xml (then `site` is required), sent as is.
 * A dry run only reports; a real run takes a backup first and returns the draft changeset.
 */
@Controller("import")
@UseGuards(SessionGuard)
export class ImportController {
  constructor(private readonly svc: ImportService, private readonly backups: BackupService, private readonly live: LiveService, private readonly audit: AuditService) {}

  @Post()
  async run(@CurrentUser() u: SessionUser, @Query() q: unknown, @Req() req: FastifyRequest) {
    const o = parse(z.object({
      dryRun: z.enum(["true", "false"]).default("true"),
      name: z.string().max(200).optional(),
      site: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).optional(),
      baseline: z.enum(["true", "false"]).default("false"),
      secrets: z.string().max(8000).regex(/^[A-Za-z0-9_.,-]*$/).optional(),
    }), q);
    const extra = { baseline: o.baseline === "true", secrets: o.secrets ? o.secrets.split(",").filter(Boolean) : [] };
    const body = req.body;
    if (!(body instanceof Buffer) || body.length === 0) throw new BadRequestException("Send the zip or the XML file as the request body");
    const dryRun = o.dryRun === "true";
    // Two imports at once could interleave their writes; everyone connected sees the one running.
    if (!dryRun && !this.live.startBulkOperation("import", u.displayName)) throw new ConflictException("An import or a reset is running: wait for it to finish");
    let ok = false;
    try {
      if (!dryRun) {
        // Parse once before the backup, so a broken file doesn't leave a pointless backup behind.
        await this.svc.run(u.id, body, { site: o.site, dryRun: true, ...extra });
        await this.backups.create("import", u.id);
      }
      const report = await this.svc.run(u.id, body, { site: o.site, dryRun, fileName: o.name, ip: req.ip, ...extra });
      if (dryRun) await this.audit.record({ actorId: u.id, action: "import.analyzed", ip: req.ip, details: analyzedDetails(report, o.name) });
      ok = true;
      return report;
    } catch (e) {
      if (e instanceof ImportFormatError) throw new BadRequestException(e.message);
      throw e;
    } finally {
      if (!dryRun) this.live.finishBulkOperation(ok);
    }
  }
}
