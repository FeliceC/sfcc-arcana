import { Inject, Injectable } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { and, arrayContains, count, eq } from "drizzle-orm";
import { DB } from "../db/tokens";
import type { Database } from "../db/types";
import { auditLog, changesetItems, changesets, users, webhookDeliveries, webhookEndpoints } from "../db/schema";
import { changesetUrl, isChangesetEvent, isWebhookEvent, payloadData, type WebhookPayload } from "../webhooks/events";

export interface AuditEntry {
  actorId?: string | null;
  action: string;
  target?: string;
  ip?: string;
  details?: Record<string, unknown>;
}

/** Append-only. Never put secret values in `details`. */
@Injectable()
export class AuditService {
  constructor(@Inject(DB) private readonly db: Database) {}

  /** Also queues the outgoing webhooks subscribed to this action, in the same transaction as the activity. */
  async record(e: AuditEntry, tx: Database = this.db): Promise<void> {
    const [row] = await tx.insert(auditLog).values({
      actorId: e.actorId ?? null,
      action: e.action,
      target: e.target,
      ip: e.ip,
      details: e.details,
    }).returning({ createdAt: auditLog.createdAt });
    if (!isWebhookEvent(e.action)) return;
    const endpoints = await tx.select({ id: webhookEndpoints.id }).from(webhookEndpoints)
      .where(and(eq(webhookEndpoints.enabled, true), arrayContains(webhookEndpoints.events, [e.action])));
    if (!endpoints.length) return;
    const [actor] = e.actorId ? await tx.select({ id: users.id, name: users.displayName }).from(users).where(eq(users.id, e.actorId)) : [];
    const data = payloadData(e.action, e.details);
    if (isChangesetEvent(e.action) && e.target) data.changeset = await this.changesetSummary(tx, e.target, e.details);
    const payload: WebhookPayload = {
      id: randomUUID(), event: e.action, occurredAt: (row?.createdAt ?? new Date()).toISOString(),
      actor: actor ?? null, target: e.target ?? null, data,
    };
    await tx.insert(webhookDeliveries).values(endpoints.map((x) => ({ endpointId: x.id, eventId: payload.id, event: e.action, payload })));
  }

  /** Title, number of values and link: never the values themselves. */
  private async changesetSummary(tx: Database, changesetId: string, details: Record<string, unknown> | undefined) {
    const [changeset] = await tx.select({ title: changesets.title, values: count(changesetItems.id) }).from(changesets)
      .leftJoin(changesetItems, eq(changesetItems.changesetId, changesets.id)).where(eq(changesets.id, changesetId)).groupBy(changesets.id);
    // A discarded changeset is already gone: its title survives only in the audit details.
    return { title: changeset?.title ?? details?.title ?? null, values: changeset?.values ?? null, url: changesetUrl(changesetId) };
  }
}
