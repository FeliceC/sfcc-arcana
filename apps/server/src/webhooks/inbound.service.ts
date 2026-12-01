import { BadRequestException, ConflictException, ForbiddenException, HttpException, HttpStatus, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { randomBytes } from "node:crypto";
import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import { DB } from "../db/tokens";
import type { Database } from "../db/types";
import { environments, inboundWebhooks, users } from "../db/schema";
import { sha256 } from "../auth/auth.service";
import { AuditService } from "../audit/audit.service";
import { PermissionsService } from "../permissions/permissions.service";
import { ArcanaTools, type ToolCaller } from "../mcp/tools";
import { analyzedDetails, ImportService } from "../import/import.service";
import { BackupService } from "../backup/backup.service";
import { DriftService } from "../drift/drift.service";
import { LiveService } from "../live/live.service";
import { ChangesetsService, ReleaseTag } from "../changesets/changesets.service";
import { SfccPublishService } from "../publish/sfcc-publish.service";
import { parse } from "../common/http";

const TOKEN_PREFIX = "arh_";
const CALLS_PER_MINUTE = 30;

/**
 * Actions besides the assistant's tools; none of them approves or creates sites and definitions. The release signal
 * publishes only what someone with publish permission set to wait for that release, as them.
 */
export enum InboundJob {
  ImportAnalyze = "import.analyze",
  ImportToChangeset = "import.to_changeset",
  DriftCheck = "drift.check",
  BackupCreate = "backup.create",
  ReleaseDeployed = "release.deployed",
}

/** Seconds between two runs of the heavy actions, per webhook: they read SFCC or write to disk. */
const COOL_DOWN_SECONDS: Partial<Record<string, number>> = { [InboundJob.DriftCheck]: 300, [InboundJob.BackupCreate]: 600, [InboundJob.ImportToChangeset]: 60 };

export interface InboundCall { body: unknown; query: Record<string, string | undefined>; ip?: string }

/**
 * Incoming webhooks: a secret URL bound to one action, run as the person who created it with their permissions
 * at call time, never beyond proposing. The one exception, release.deployed, is only a signal: the authorization to
 * publish was given in advance by whoever set a changeset to wait for the release. Only a hash of the URL's token is kept.
 */
@Injectable()
export class InboundWebhooksService {
  private readonly calls = new Map<string, number[]>();
  private readonly lastHeavyRun = new Map<string, number>();

  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly audit: AuditService,
    private readonly perms: PermissionsService,
    private readonly tools: ArcanaTools,
    private readonly imports: ImportService,
    private readonly backups: BackupService,
    private readonly drift: DriftService,
    private readonly live: LiveService,
    private readonly changesets: ChangesetsService,
    private readonly sfccPublish: SfccPublishService,
  ) {}

  actions() {
    const tools = { ...this.tools.read, ...this.tools.propose } as Record<string, { description: string }>;
    return [
      ...Object.entries(tools).map(([action, tool]) => ({ action, description: tool.description, kind: action in this.tools.read ? "read" : "propose" })),
      { action: InboundJob.ImportAnalyze, description: "Analyse a site export (zip or XML as the body, ?site= for one XML) and answer with the report; nothing is written.", kind: "read" },
      { action: InboundJob.ImportToChangeset, description: "Import a site export into a draft changeset, after a backup. Refused if it would create sites or preference definitions.", kind: "propose" },
      { action: InboundJob.DriftCheck, description: "Compare an SFCC connection with sfcc-arcana. Body: { \"environmentId\": \"…\" }. At most every 5 minutes.", kind: "read" },
      { action: InboundJob.BackupCreate, description: "Take an encrypted backup now. At most every 10 minutes.", kind: "propose" },
      { action: InboundJob.ReleaseDeployed, description: "A release was deployed. Body: { \"tag\": \"v24.3.0\", \"environment\": \"<SFCC connection name>\" }. Publishes and sends the changesets waiting for that tag on that connection, as who set each wait.", kind: "signal" },
    ];
  }

  async list() {
    const rows = await this.db.select({ h: inboundWebhooks, by: users.displayName }).from(inboundWebhooks)
      .leftJoin(users, eq(users.id, inboundWebhooks.createdBy)).orderBy(desc(inboundWebhooks.createdAt));
    return rows.map(({ h, by }) => ({ id: h.id, name: h.name, action: h.action, enabled: h.enabled, createdBy: by, lastUsedAt: h.lastUsedAt, createdAt: h.createdAt }));
  }

  /** The token is returned once: it is the secret part of the URL. */
  async create(actorId: string, input: { name: string; action: string }) {
    const name = input.name.trim();
    if (!name || name.length > 100) throw new BadRequestException("Give the webhook a name of up to 100 characters");
    if (!this.actions().some((a) => a.action === input.action)) throw new BadRequestException(`Unknown action: ${input.action}`);
    const token = TOKEN_PREFIX + randomBytes(32).toString("base64url");
    const [row] = await this.db.insert(inboundWebhooks).values({ name, action: input.action, tokenHash: sha256(token), createdBy: actorId }).returning();
    await this.audit.record({ actorId, action: "webhook.inbound_created", target: row!.id, details: { name, action: input.action } });
    return { id: row!.id, token };
  }

  async setEnabled(actorId: string, id: string, enabled: boolean) {
    const [row] = await this.db.update(inboundWebhooks).set({ enabled }).where(eq(inboundWebhooks.id, id)).returning();
    if (!row) throw new NotFoundException();
    await this.audit.record({ actorId, action: "webhook.inbound_updated", target: id, details: { name: row.name, enabled } });
  }

  async remove(actorId: string, id: string) {
    const [row] = await this.db.delete(inboundWebhooks).where(eq(inboundWebhooks.id, id)).returning();
    if (!row) throw new NotFoundException();
    await this.audit.record({ actorId, action: "webhook.inbound_deleted", target: id, details: { name: row.name } });
  }

  async call(token: string, input: InboundCall) {
    const [found] = token.startsWith(TOKEN_PREFIX)
      ? await this.db.select({ h: inboundWebhooks, u: users }).from(inboundWebhooks).innerJoin(users, eq(users.id, inboundWebhooks.createdBy)).where(eq(inboundWebhooks.tokenHash, sha256(token)))
      : [];
    // Same answer for a wrong, disabled or orphaned token: the URL is the secret.
    if (!found || !found.h.enabled || found.u.disabled) throw new NotFoundException();
    const { h, u } = found;
    this.limit(h.id, h.action);
    const caller: ToolCaller = { user: { id: u.id, email: u.email, displayName: u.displayName }, level: "propose", via: `webhook:${h.name}` };
    await this.db.update(inboundWebhooks).set({ lastUsedAt: new Date() }).where(eq(inboundWebhooks.id, h.id));
    let ok = false;
    try {
      const result = await this.run(h.action, caller, input);
      ok = true;
      return result;
    } finally {
      await this.audit.record({ actorId: u.id, action: "webhook.inbound_called", target: h.id, ip: input.ip, details: { name: h.name, action: h.action, ok } });
    }
  }

  private async run(action: string, caller: ToolCaller, input: InboundCall): Promise<unknown> {
    const tools = { ...this.tools.read, ...this.tools.propose } as Record<string, { input: z.ZodRawShape; run: (c: ToolCaller, a: unknown) => Promise<unknown> }>;
    const tool = tools[action];
    if (tool) {
      const parsed = z.object(tool.input).safeParse(input.body ?? {});
      if (!parsed.success) throw new BadRequestException(`Invalid body: ${parsed.error.message}`);
      return tool.run(caller, parsed.data);
    }
    const actorId = caller.user.id;
    const file = () => {
      if (!(input.body instanceof Buffer) || !input.body.length) throw new BadRequestException("Send the zip or the XML file as the request body (content-type application/zip or application/xml)");
      return input.body;
    };
    const site = input.query.site && /^[A-Za-z0-9_-]{1,64}$/.test(input.query.site) ? input.query.site : undefined;
    const fileName = input.query.name?.slice(0, 200);
    switch (action) {
      case InboundJob.ImportAnalyze: {
        const report = await this.imports.run(actorId, file(), { site, dryRun: true, fileName });
        await this.audit.record({ actorId, action: "import.analyzed", ip: input.ip, details: { ...analyzedDetails(report, fileName), via: caller.via } });
        return report;
      }
      case InboundJob.ImportToChangeset:
        return this.importToChangeset(caller, file(), { site, fileName, ip: input.ip });
      case InboundJob.DriftCheck: {
        const { environmentId } = z.object({ environmentId: z.string().uuid() }).parse(input.body ?? {});
        return this.drift.run(actorId, environmentId);
      }
      case InboundJob.BackupCreate: {
        if (!(await this.perms.can(actorId, "backup"))) throw new ForbiddenException("Taking a backup needs the backup permission");
        return this.backups.create("manual", actorId);
      }
      case InboundJob.ReleaseDeployed:
        return this.publishReleased(parse(z.object({ tag: ReleaseTag, environment: z.string().min(1).max(200) }), input.body ?? {}));
      default:
        throw new NotFoundException();
    }
  }

  private async publishReleased(signal: { tag: string; environment: string }) {
    const [connection] = await this.db.select().from(environments).where(eq(environments.name, signal.environment));
    if (!connection) throw new BadRequestException(`No SFCC connection is named ${signal.environment}`);
    const changesets = await this.changesets.publishReleased(signal.tag, connection.id,
      async (changesetId, actorId) => { await this.backups.create("pre_publish", actorId); },
      (changesetId, actorId, environmentIds) => this.sfccPublish.pushToEach(actorId, changesetId, environmentIds));
    if (changesets.length) this.live.changed(["changesets", "values"]);
    return { tag: signal.tag, environment: connection.name, changesets };
  }

  private async importToChangeset(caller: ToolCaller, body: Buffer, options: { site?: string; fileName?: string; ip?: string }) {
    const actorId = caller.user.id;
    if (!this.live.startBulkOperation("import", caller.via)) throw new ConflictException("An import or a reset is running: try again later");
    let ok = false;
    try {
      const preview = await this.imports.run(actorId, body, { site: options.site, dryRun: true });
      if (preview.sitesNew.length || preview.definitionsNew.length) throw new ForbiddenException("The file would create sites or preference definitions: import it from the app");
      await this.backups.create("import", actorId);
      const report = await this.imports.run(actorId, body, { site: options.site, dryRun: false, fileName: options.fileName, ip: options.ip });
      ok = true;
      return report;
    } finally {
      this.live.finishBulkOperation(ok);
    }
  }

  // ponytail: in-memory limits, per process; move to the database if sfcc-arcana ever runs on several instances.
  private limit(id: string, action: string) {
    const now = Date.now();
    const recent = (this.calls.get(id) ?? []).filter((t) => now - t < 60_000);
    if (recent.length >= CALLS_PER_MINUTE) throw new HttpException(`At most ${CALLS_PER_MINUTE} calls a minute`, HttpStatus.TOO_MANY_REQUESTS);
    this.calls.set(id, [...recent, now]);
    const coolDown = COOL_DOWN_SECONDS[action];
    if (!coolDown) return;
    const last = this.lastHeavyRun.get(id) ?? 0;
    if (now - last < coolDown * 1000) throw new HttpException(`This action runs at most every ${coolDown / 60} minutes`, HttpStatus.TOO_MANY_REQUESTS);
    this.lastHeavyRun.set(id, now);
  }
}
