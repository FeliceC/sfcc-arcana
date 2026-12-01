import { BadRequestException, Inject, Injectable, Logger, NotFoundException, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { and, desc, eq, inArray, lt, lte, sql } from "drizzle-orm";
import { DB } from "../db/tokens";
import type { Database } from "../db/types";
import { secretBlobs, settings, webhookDeliveries, webhookEndpoints } from "../db/schema";
import { KEYRING } from "../crypto/tokens";
import type { Keyring } from "../crypto/secrets";
import { readStoredSecret, replaceStoredSecret } from "../crypto/stored-secret";
import { AuditService } from "../audit/audit.service";
import { EgressAllowList, postOnce } from "./egress";
import { changesetUrl, isWebhookEvent, WEBHOOK_EVENTS, type WebhookPayload } from "./events";
import { eventSentence, webhookBody, WebhookFormat } from "./chat-messages";

const ALLOWED_NETWORKS_KEY = "webhooks.allowedNetworks";
const MAX_ATTEMPTS = 10;
const DISABLE_AFTER_FAILURES = 20;
const KEEP_DAYS = 30;
const RESERVED_HEADER = /^(host|content-length|content-type|user-agent|x-arcana-.*)$/i;
const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,100}$/;

export enum DeliveryStatus { Pending = "pending", Delivered = "delivered", Failed = "failed" }

export interface EndpointInput { name: string; url: string; format?: WebhookFormat; events: string[]; enabled?: boolean; headers?: Record<string, string> | null }

/** 30 s, 1 min, 2 min… capped at 6 hours: the ten attempts span a little over four hours. */
export const retryDelayMs = (attempt: number) => Math.min(30_000 * 2 ** (attempt - 1), 6 * 3_600_000);

const signingAad = (id: string) => `webhook:${id}:signing`;
const headersAad = (id: string) => `webhook:${id}:headers`;

function validEndpointUrl(value: string): URL {
  let url: URL;
  try { url = new URL(value); } catch { throw new BadRequestException("The URL is not valid"); }
  if (!["http:", "https:"].includes(url.protocol) || value.length > 2000) throw new BadRequestException("Only http and https URLs, up to 2000 characters");
  if (url.username || url.password) throw new BadRequestException("Put credentials in a header, not in the URL");
  return url;
}

function validHeaders(headers: Record<string, string>): Record<string, string> | null {
  const entries = Object.entries(headers);
  if (entries.length > 10) throw new BadRequestException("At most 10 extra headers");
  for (let [name, value] of entries) {
    if (!HEADER_NAME.test(name) || RESERVED_HEADER.test(name)) throw new BadRequestException(`Header not allowed: ${name}`);
    if (typeof value !== "string" || value.length > 4000 || /[\r\n]/.test(value)) throw new BadRequestException(`Invalid value for header ${name}`);
  }
  return entries.length ? Object.fromEntries(entries) : null;
}

/** Outgoing webhooks: the admin side, and the worker that sends what the audit log queued. */
@Injectable()
export class WebhooksService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger("Webhooks");
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(@Inject(DB) private readonly db: Database, @Inject(KEYRING) private readonly keyring: Keyring, private readonly audit: AuditService) {}

  onModuleInit() {
    if (process.env.NODE_ENV === "test") return;
    this.timer = setInterval(() => void this.tick(), Number(process.env.ARCANA_WEBHOOK_MS ?? "5000"));
    this.timer.unref();
  }

  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  catalog() {
    return Object.entries(WEBHOOK_EVENTS).filter(([event]) => event !== "webhook.test").map(([event, e]) => ({ event, group: e.group }));
  }

  async list() {
    const rows = await this.db.select().from(webhookEndpoints).orderBy(webhookEndpoints.createdAt);
    const counts = rows.length ? await this.db.select({ endpointId: webhookDeliveries.endpointId, status: webhookDeliveries.status, n: sql<number>`count(*)::int` })
      .from(webhookDeliveries).where(inArray(webhookDeliveries.endpointId, rows.map((r) => r.id))).groupBy(webhookDeliveries.endpointId, webhookDeliveries.status) : [];
    return rows.map((r) => ({
      id: r.id, name: r.name, url: r.url, format: r.format, events: r.events, enabled: r.enabled, hasHeaders: !!r.headersSecretId,
      consecutiveFailures: r.consecutiveFailures, disabledReason: r.disabledReason, createdAt: r.createdAt,
      deliveries: Object.fromEntries(counts.filter((c) => c.endpointId === r.id).map((c) => [c.status, c.n])),
    }));
  }

  /** The signing secret is shown once, here; afterwards only rotating gives a new one. */
  async create(actorId: string, input: EndpointInput) {
    const clean = this.validate(input);
    const id = randomUUID();
    const secret = `whsec_${randomBytes(24).toString("base64url")}`;
    await this.db.transaction(async (tx) => {
      const signingSecretId = await replaceStoredSecret(tx, this.keyring, signingAad(id), secret, null);
      const headersSecretId = clean.headers ? await replaceStoredSecret(tx, this.keyring, headersAad(id), JSON.stringify(clean.headers), null) : null;
      await tx.insert(webhookEndpoints).values({ id, name: clean.name, url: clean.url, format: input.format ?? WebhookFormat.Generic, events: clean.events, enabled: input.enabled ?? true, signingSecretId, headersSecretId, createdBy: actorId });
      await this.audit.record({ actorId, action: "webhook.created", target: id, details: { name: clean.name, events: clean.events.length } }, tx);
    });
    return { id, secret };
  }

  /** `headers` left out keeps the stored ones, null removes them. Turning an endpoint back on clears its failures. */
  async update(actorId: string, id: string, input: EndpointInput) {
    const clean = this.validate(input);
    const row = await this.get(id);
    await this.db.transaction(async (tx) => {
      let headersSecretId = row.headersSecretId;
      if (input.headers === null && headersSecretId) { await tx.update(webhookEndpoints).set({ headersSecretId: null }).where(eq(webhookEndpoints.id, id)); await tx.delete(secretBlobs).where(eq(secretBlobs.id, headersSecretId)); headersSecretId = null; }
      else if (clean.headers) headersSecretId = await replaceStoredSecret(tx, this.keyring, headersAad(id), JSON.stringify(clean.headers), null);
      const enabled = input.enabled ?? row.enabled;
      await tx.update(webhookEndpoints).set({
        name: clean.name, url: clean.url, format: input.format ?? row.format, events: clean.events, enabled, headersSecretId,
        ...(enabled && !row.enabled ? { consecutiveFailures: 0, disabledReason: null } : {}),
      }).where(eq(webhookEndpoints.id, id));
      if (clean.headers && row.headersSecretId) await tx.delete(secretBlobs).where(eq(secretBlobs.id, row.headersSecretId));
      await this.audit.record({ actorId, action: "webhook.updated", target: id, details: { name: clean.name, events: clean.events.length, enabled } }, tx);
    });
  }

  async rotateSecret(actorId: string, id: string) {
    const row = await this.get(id);
    const secret = `whsec_${randomBytes(24).toString("base64url")}`;
    await this.db.transaction(async (tx) => {
      const signingSecretId = await replaceStoredSecret(tx, this.keyring, signingAad(id), secret, null);
      await tx.update(webhookEndpoints).set({ signingSecretId }).where(eq(webhookEndpoints.id, id));
      await tx.delete(secretBlobs).where(eq(secretBlobs.id, row.signingSecretId));
      await this.audit.record({ actorId, action: "webhook.secret_rotated", target: id, details: { name: row.name } }, tx);
    });
    return { secret };
  }

  async remove(actorId: string, id: string) {
    const row = await this.get(id);
    await this.db.transaction(async (tx) => {
      await tx.delete(webhookEndpoints).where(eq(webhookEndpoints.id, id));
      await tx.delete(secretBlobs).where(inArray(secretBlobs.id, [row.signingSecretId, ...(row.headersSecretId ? [row.headersSecretId] : [])]));
      await this.audit.record({ actorId, action: "webhook.deleted", target: id, details: { name: row.name } }, tx);
    });
  }

  async deliveries(id: string) {
    await this.get(id);
    return this.db.select().from(webhookDeliveries).where(eq(webhookDeliveries.endpointId, id)).orderBy(desc(webhookDeliveries.createdAt)).limit(100);
  }

  async redeliver(actorId: string, deliveryId: string) {
    const [row] = await this.db.update(webhookDeliveries).set({ status: DeliveryStatus.Pending, nextAttemptAt: new Date() })
      .where(eq(webhookDeliveries.id, deliveryId)).returning();
    if (!row) throw new NotFoundException();
    await this.audit.record({ actorId, action: "webhook.redelivered", target: row.endpointId, details: { deliveryId, event: row.event } });
    void this.tick();
  }

  /** Sends a "webhook.test" event to this endpoint only and waits for the answer. */
  async sendTest(actorId: string, id: string) {
    const row = await this.get(id);
    const payload: WebhookPayload = { id: randomUUID(), event: "webhook.test", occurredAt: new Date().toISOString(), actor: null, target: id, data: { endpoint: row.name } };
    const [delivery] = await this.db.insert(webhookDeliveries).values({ endpointId: id, eventId: payload.id, event: payload.event, payload }).returning();
    await this.deliver(delivery!, row);
    const [after] = await this.db.select().from(webhookDeliveries).where(eq(webhookDeliveries.id, delivery!.id));
    await this.audit.record({ actorId, action: "webhook.tested", target: id, details: { status: after?.status, code: after?.lastStatusCode } });
    return after;
  }

  /** What an endpoint of this format would receive when Ada submits "Promo winter" for review. */
  preview(format: WebhookFormat) {
    const changesetId = "00000000-0000-4000-8000-000000000000";
    const payload: WebhookPayload = {
      id: randomUUID(), event: "changeset.submitted", occurredAt: new Date().toISOString(), actor: { id: randomUUID(), name: "Ada" }, target: changesetId,
      data: { status: "in_review", changeset: { title: "Promo winter", values: 12, url: changesetUrl(changesetId) ?? `https://arcana.example.com/#/changesets/${changesetId}` } },
    };
    return { sentence: eventSentence(payload), body: JSON.parse(webhookBody(format, payload)) as unknown };
  }

  async allowedNetworks(): Promise<string[]> {
    const [row] = await this.db.select().from(settings).where(eq(settings.key, ALLOWED_NETWORKS_KEY));
    return (row?.value as string[] | undefined) ?? [];
  }

  async saveAllowedNetworks(actorId: string, entries: string[]) {
    const value = [...new Set(entries.map((e) => e.trim()).filter(Boolean))];
    for (const e of value) if (!/^[A-Za-z0-9.:\-/]{1,253}$/.test(e)) throw new BadRequestException(`Not a host name, address or network: ${e}`);
    new EgressAllowList(value);
    await this.db.insert(settings).values({ key: ALLOWED_NETWORKS_KEY, value, updatedBy: actorId })
      .onConflictDoUpdate({ target: settings.key, set: { value, updatedBy: actorId, updatedAt: new Date() } });
    await this.audit.record({ actorId, action: "webhook.networks_changed", details: { entries: value } });
    return value;
  }

  /** Sends what is due. Deliveries are at least once: receivers should ignore an event id they have already seen. */
  async tick() {
    if (this.running) return;
    this.running = true;
    try {
      const due = await this.db.select({ d: webhookDeliveries, e: webhookEndpoints }).from(webhookDeliveries)
        .innerJoin(webhookEndpoints, eq(webhookEndpoints.id, webhookDeliveries.endpointId))
        .where(and(eq(webhookDeliveries.status, DeliveryStatus.Pending), lte(webhookDeliveries.nextAttemptAt, new Date()), eq(webhookEndpoints.enabled, true)))
        .orderBy(webhookDeliveries.nextAttemptAt).limit(20);
      for (const { d, e } of due) await this.deliver(d, e);
      await this.db.delete(webhookDeliveries).where(and(inArray(webhookDeliveries.status, [DeliveryStatus.Delivered, DeliveryStatus.Failed]), lt(webhookDeliveries.createdAt, new Date(Date.now() - KEEP_DAYS * 86_400_000))));
    } catch (err) {
      this.log.error(`Webhook run failed: ${err}`);
    } finally {
      this.running = false;
    }
  }

  private async deliver(d: typeof webhookDeliveries.$inferSelect, e: typeof webhookEndpoints.$inferSelect) {
    const attempt = d.attempts + 1;
    const body = webhookBody(e.format, d.payload as WebhookPayload);
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const outcome = await this.post(d, e, { body, timestamp });
    const failedForGood = !outcome.ok && attempt >= MAX_ATTEMPTS;
    await this.db.update(webhookDeliveries).set({
      attempts: attempt, lastStatusCode: outcome.status ?? null, lastError: outcome.error ?? null, responseSnippet: outcome.snippet ?? null, durationMs: outcome.durationMs ?? null,
      status: outcome.ok ? DeliveryStatus.Delivered : failedForGood ? DeliveryStatus.Failed : DeliveryStatus.Pending,
      deliveredAt: outcome.ok ? new Date() : null,
      nextAttemptAt: new Date(Date.now() + (outcome.ok ? 0 : retryDelayMs(attempt))),
    }).where(eq(webhookDeliveries.id, d.id));
    const failures = outcome.ok ? 0 : e.consecutiveFailures + 1;
    const disable = failures >= DISABLE_AFTER_FAILURES;
    await this.db.update(webhookEndpoints).set({
      consecutiveFailures: failures,
      ...(disable ? { enabled: false, disabledReason: `Turned off after ${failures} failed attempts in a row: ${outcome.error ?? "no answer"}` } : {}),
    }).where(eq(webhookEndpoints.id, e.id));
    e.consecutiveFailures = failures;
  }

  private async post(delivery: typeof webhookDeliveries.$inferSelect, endpoint: typeof webhookEndpoints.$inferSelect, request: { body: string; timestamp: string }): Promise<{ ok: boolean; status?: number; error?: string; snippet?: string; durationMs?: number }> {
    const { body, timestamp } = request;
    try {
      const secret = await readStoredSecret(this.db, this.keyring, signingAad(endpoint.id), endpoint.signingSecretId);
      const extra = JSON.parse((await readStoredSecret(this.db, this.keyring, headersAad(endpoint.id), endpoint.headersSecretId)) ?? "{}") as Record<string, string>;
      const signature = createHmac("sha256", secret ?? "").update(`${timestamp}.${body}`).digest("hex");
      const result = await postOnce(endpoint.url, body, {
        ...extra, "content-type": "application/json", "user-agent": "sfcc-arcana-webhooks",
        "x-arcana-event": delivery.event, "x-arcana-event-id": delivery.eventId, "x-arcana-delivery": delivery.id,
        "x-arcana-timestamp": timestamp, "x-arcana-signature": `v1=${signature}`,
      }, new EgressAllowList(await this.allowedNetworks()));
      return { ok: result.status >= 200 && result.status < 300, status: result.status, snippet: result.snippet, durationMs: result.durationMs, error: result.status >= 300 ? `HTTP ${result.status}` : undefined };
    } catch (err) {
      return { ok: false, error: (err as Error).message.slice(0, 500) };
    }
  }

  private async get(id: string) {
    const [row] = await this.db.select().from(webhookEndpoints).where(eq(webhookEndpoints.id, id));
    if (!row) throw new NotFoundException();
    return row;
  }

  private validate(input: EndpointInput) {
    const name = input.name?.trim();
    if (!name || name.length > 100) throw new BadRequestException("Give the webhook a name of up to 100 characters");
    const url = validEndpointUrl(input.url);
    const events = [...new Set(input.events ?? [])];
    if (!events.length) throw new BadRequestException("Pick at least one event");
    for (let event of events) if (!isWebhookEvent(event) || event === "webhook.test") throw new BadRequestException(`Unknown event: ${event}`);
    const headers = input.headers ? validHeaders(input.headers) : null;
    return { name, url: url.toString(), events, headers };
  }
}
