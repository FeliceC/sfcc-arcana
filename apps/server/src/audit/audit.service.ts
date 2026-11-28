import { Inject, Injectable } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { and, arrayContains, eq } from "drizzle-orm";
import { DB } from "../db/tokens";
import type { Database } from "../db/types";
import { auditLog, users, webhookDeliveries, webhookEndpoints } from "../db/schema";
import { isWebhookEvent, payloadData, type WebhookPayload } from "../webhooks/events";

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
    const payload: WebhookPayload = {
      id: randomUUID(), event: e.action, occurredAt: (row?.createdAt ?? new Date()).toISOString(),
      actor: actor ?? null, target: e.target ?? null, data: payloadData(e.action, e.details),
    };
    await tx.insert(webhookDeliveries).values(endpoints.map((x) => ({ endpointId: x.id, eventId: payload.id, event: e.action, payload })));
  }
}
