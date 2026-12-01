import { ForbiddenException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { asc, eq, or } from "drizzle-orm";
import { z } from "zod";
import { DB } from "../db/tokens";
import type { Database } from "../db/types";
import { preferenceDefinitions, sites } from "../db/schema";
import { PermissionsService } from "../permissions/permissions.service";
import { ValuesService } from "../values/values.service";
import { ChangesetsService } from "../changesets/changesets.service";
import { DriftService } from "../drift/drift.service";
import type { SessionUser } from "../auth/auth.service";
import type { TokenLevel } from "../tokens/api-tokens.service";
import { LiveService } from "../live/live.service";
import { AuditService } from "../audit/audit.service";

/** Who is calling and how far they may go. Approving, publishing, sending to SFCC and revealing secrets are not tools at all. */
export interface ToolCaller { user: SessionUser; level: TokenLevel; via: string }

const Instance = z.enum(["development", "staging", "production"]);

/**
 * The tools an assistant can use, the same for MCP clients and the built-in assistant.
 * Each one runs as the caller, through the same permission checks as the web app.
 */
@Injectable()
export class ArcanaTools {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly perms: PermissionsService,
    private readonly values: ValuesService,
    private readonly changesets: ChangesetsService,
    private readonly drift: DriftService,
    private readonly live: LiveService,
    private readonly audit: AuditService,
  ) {}

  /** A site by SFCC id or internal id, only if the caller may see it. */
  private async site(caller: ToolCaller, siteRef: string) {
    const [site] = await this.db.select().from(sites).where(z.string().uuid().safeParse(siteRef).success ? or(eq(sites.id, siteRef), eq(sites.sfccSiteId, siteRef)) : eq(sites.sfccSiteId, siteRef));
    if (!site || !(await this.perms.canSeeSite(caller.user.id, site.id))) throw new NotFoundException(`No site ${siteRef} you can see`);
    return site;
  }

  private async definition(attributeId: string) {
    const [def] = await this.db.select().from(preferenceDefinitions).where(eq(preferenceDefinitions.attributeId, attributeId));
    if (!def) throw new NotFoundException(`No preference ${attributeId}`);
    return def;
  }

  readonly read = {
    list_sites: {
      description: "The SFCC sites you can see, with their SFCC id and display name.",
      input: {},
      run: async (caller: ToolCaller) => {
        const all = await this.db.select().from(sites).orderBy(asc(sites.sfccSiteId));
        const visible = [];
        for (const s of all) if (await this.perms.canSeeSite(caller.user.id, s.id)) visible.push({ siteId: s.sfccSiteId, name: s.name });
        return visible;
      },
    },
    search_preferences: {
      description: "Find site preference definitions. Every word of the query must appear in the attribute id, group, display name or description (case-insensitive). Without a query it lists every preference compactly (id, group, type, display name), so you can pick by meaning.",
      input: { query: z.string().max(200).optional().describe("Words to look for, e.g. 'adyen key' or 'basket limit'"), limit: z.number().int().min(1).max(500).optional() },
      run: async (_caller: ToolCaller, a: { query?: string; limit?: number }) => {
        const words = (a.query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
        const defs = await this.db.select().from(preferenceDefinitions).orderBy(asc(preferenceDefinitions.groupId), asc(preferenceDefinitions.attributeId));
        if (!words.length) return defs.slice(0, a.limit ?? 500).map((d) => ({ attributeId: d.attributeId, groupId: d.groupId, type: d.valueType, displayName: d.displayName ?? undefined }));
        return defs.filter((d) => {
          const haystack = `${d.attributeId} ${d.groupId} ${d.displayName ?? ""} ${d.description ?? ""}`.toLowerCase();
          return words.every((w) => haystack.includes(w));
        }).slice(0, a.limit ?? 50).map((d) => ({
          attributeId: d.attributeId, groupId: d.groupId, type: d.valueType, displayName: d.displayName ?? undefined, description: d.description ?? undefined,
          localizable: d.localizable, enumValues: d.enumValues, secret: d.isSecret,
        }));
      },
    },
    get_values: {
      description: "Current values of a site, optionally for some preferences and one instance type. Secret values are never returned, only that one is set.",
      input: { site: z.string().describe("SFCC site id, e.g. RefArch"), attributeIds: z.array(z.string()).max(200).optional(), instanceType: Instance.optional() },
      run: async (caller: ToolCaller, a: { site: string; attributeIds?: string[]; instanceType?: z.infer<typeof Instance> }) => {
        const site = await this.site(caller, a.site);
        const rows = await this.values.current(site.id, a.instanceType);
        return rows.filter((r) => !a.attributeIds?.length || a.attributeIds.includes(r.attributeId))
          .map((r) => ({ attributeId: r.attributeId, groupId: r.groupId, instanceType: r.instanceType, locale: r.locale || undefined, value: r.secret ? "(secret)" : r.value, version: r.version }));
      },
    },
    value_history: {
      description: "Every version of one value, newest first, with author, reason and changeset.",
      input: { site: z.string(), attributeId: z.string(), instanceType: Instance, locale: z.string().optional() },
      run: async (caller: ToolCaller, a: { site: string; attributeId: string; instanceType: z.infer<typeof Instance>; locale?: string }) => {
        const site = await this.site(caller, a.site);
        const def = await this.definition(a.attributeId);
        return (await this.values.history(site.id, def.id, a.instanceType, a.locale ?? ""))
          .map((h) => ({ version: h.version, value: h.secret ? "(secret)" : h.value, author: h.author, reason: h.reason, changesetId: h.changesetId, at: h.createdAt }));
      },
    },
    list_changesets: {
      description: "Recent changesets with their status (draft, in_review, approved, published, rejected).",
      input: { status: z.enum(["draft", "in_review", "approved", "published", "rejected", "rolled_back"]).optional() },
      run: async (_caller: ToolCaller, a: { status?: string }) =>
        (await this.changesets.list()).filter((c) => !a.status || c.status === a.status)
          .map((c) => ({ id: c.id, title: c.title, status: c.status, author: (c as { author?: string }).author, createdAt: c.createdAt })),
    },
    get_changeset: {
      description: "One changeset with its values. Secret values are never returned.",
      input: { id: z.string().uuid() },
      run: async (caller: ToolCaller, a: { id: string }) => {
        const cs = await this.changesets.get(a.id);
        const items = await this.changesets.items(a.id);
        for (const siteId of new Set(items.map((i) => i.siteId))) {
          if (!(await this.perms.canSeeSite(caller.user.id, siteId))) throw new ForbiddenException("This changeset touches a site you can't see");
        }
        const defs = new Map((await this.db.select().from(preferenceDefinitions)).map((d) => [d.id, d]));
        const siteIds = new Map((await this.db.select().from(sites)).map((s) => [s.id, s.sfccSiteId]));
        return {
          id: cs.id, title: cs.title, status: cs.status,
          values: items.map((i) => ({ site: siteIds.get(i.siteId), attributeId: defs.get(i.definitionId)?.attributeId, instanceType: i.instanceType, locale: i.locale || undefined, value: i.valueSecretId ? "(secret)" : i.valuePlain })),
        };
      },
    },
    get_drift: {
      description: "SFCC connections with their last drift check, or the differences found on one connection.",
      input: { connectionId: z.string().uuid().optional() },
      run: async (caller: ToolCaller, a: { connectionId?: string }) => a.connectionId ? this.drift.latest(caller.user.id, a.connectionId) : this.drift.overview(caller.user.id),
    },
  };

  /** Only for tokens with the "propose" level. A proposal still needs people to approve and publish it. */
  readonly propose = {
    create_changeset: {
      description: "Start a draft changeset. Give a title that says what changes and why; it is shown to the reviewers.",
      input: { title: z.string().min(3).max(200) },
      run: async (caller: ToolCaller, a: { title: string }) => {
        const cs = await this.changesets.create(caller.user.id, a.title, caller.via);
        this.live.changed(["changesets"]);
        return { id: cs.id, title: cs.title, status: cs.status };
      },
    },
    set_values: {
      description: "Put new values into one of your draft changesets, for sites, groups and instance types you may edit. Secret preferences can't be set here: do that in the app.",
      input: {
        changesetId: z.string().uuid(),
        values: z.array(z.object({ site: z.string(), attributeId: z.string(), instanceType: Instance, locale: z.string().optional(), value: z.unknown() })).min(1).max(500),
      },
      run: async (caller: ToolCaller, a: { changesetId: string; values: { site: string; attributeId: string; instanceType: z.infer<typeof Instance>; locale?: string; value: unknown }[] }) => {
        const inputs = [];
        for (const v of a.values) {
          let site = await this.site(caller, v.site);
          let def = await this.definition(v.attributeId);
          if (def.isSecret) throw new ForbiddenException(`${def.attributeId} is a secret: set it in the app, not through an assistant`);
          inputs.push({ siteId: site.id, definitionId: def.id, instanceType: v.instanceType, locale: v.locale ?? "", value: v.value });
        }
        await this.changesets.setItems(caller.user.id, a.changesetId, inputs, "changeset.items_set");
        await this.audit.record({ actorId: caller.user.id, action: "assistant.values_proposed", target: a.changesetId, details: { via: caller.via, values: inputs.length } });
        this.live.changed(["changesets"]);
        return { changesetId: a.changesetId, values: inputs.length };
      },
    },
    submit_changeset: {
      description: "Send one of your draft changesets for review. People approve and publish it; an assistant never can.",
      input: { id: z.string().uuid() },
      run: async (caller: ToolCaller, a: { id: string }) => {
        const cs = await this.changesets.submit(caller.user.id, a.id);
        await this.audit.record({ actorId: caller.user.id, action: "assistant.submitted", target: a.id, details: { via: caller.via } });
        this.live.changed(["changesets"]);
        return { id: cs.id, status: cs.status };
      },
    },
  };
}
