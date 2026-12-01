import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createServer, type Server } from "node:http";
import { createHmac } from "node:crypto";
import type { AddressInfo } from "node:net";
import { eq } from "drizzle-orm";
import { makeApp } from "./helpers";
import { WebhooksService, retryDelayMs } from "../src/webhooks/webhooks.service";
import { EgressAllowList, assertReachable, EgressBlockedError } from "../src/webhooks/egress";
import { preferenceDefinitions, sites, webhookDeliveries, webhookEndpoints } from "../src/db/schema";
import { WebhookFormat } from "../src/webhooks/chat-messages";

describe("outgoing webhooks", () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let svc: WebhooksService;
  let admin: string;
  let server: Server;
  let url = "";
  let answer = 200;
  const received: { headers: Record<string, string | string[] | undefined>; body: string }[] = [];

  beforeAll(async () => {
    app = await makeApp();
    admin = (await app.auth.setup("admin@example.com", "Admin", "correct horse battery")).id;
    svc = new WebhooksService(app.db, app.keyring, app.audit);
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => { received.push({ headers: req.headers, body }); res.writeHead(answer).end("thanks"); });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`;
  });
  afterAll(() => { server.close(); });

  it("queues subscribed activity with the audit entry, refuses internal addresses until allowed, then delivers signed", async () => {
    const { id, secret } = await svc.create(admin, { name: "n8n", url, events: ["changeset.created"], headers: { Authorization: "Bearer n8n-key" } });
    expect(secret).toMatch(/^whsec_/);
    const cs = await app.changesets.create(admin, "Holiday prices");
    await app.audit.record({ actorId: admin, action: "auth.login", details: { email: "admin@example.com" } });
    const queued = await app.db.select().from(webhookDeliveries).where(eq(webhookDeliveries.endpointId, id));
    expect(queued.map((d) => d.event)).toEqual(["changeset.created"]);

    await svc.tick();
    let [d] = await app.db.select().from(webhookDeliveries).where(eq(webhookDeliveries.endpointId, id));
    expect(d!.status).toBe("pending");
    expect(d!.lastError).toMatch(/internal address/);
    expect(received).toHaveLength(0);

    await svc.saveAllowedNetworks(admin, ["127.0.0.1"]);
    await app.db.update(webhookDeliveries).set({ nextAttemptAt: new Date() });
    await svc.tick();
    [d] = await app.db.select().from(webhookDeliveries).where(eq(webhookDeliveries.endpointId, id));
    expect(d!.status).toBe("delivered");
    const got = received[0]!;
    const payload = JSON.parse(got.body);
    expect(payload).toMatchObject({ event: "changeset.created", target: cs.id, actor: { id: admin, name: "Admin" }, data: { title: "Holiday prices" } });
    expect(got.headers.authorization).toBe("Bearer n8n-key");
    const expected = createHmac("sha256", secret).update(`${got.headers["x-arcana-timestamp"]}.${got.body}`).digest("hex");
    expect(got.headers["x-arcana-signature"]).toBe(`v1=${expected}`);
    expect(got.headers["x-arcana-event-id"]).toBe(payload.id);
  });

  it("retries with growing pauses and turns the endpoint off after 20 failures in a row", async () => {
    expect([1, 2, 3, 20].map(retryDelayMs)).toEqual([30_000, 60_000, 120_000, 6 * 3_600_000]);
    const { id } = await svc.create(admin, { name: "flaky", url, events: ["changeset.discarded"] });
    await app.db.update(webhookEndpoints).set({ consecutiveFailures: 19 }).where(eq(webhookEndpoints.id, id));
    answer = 500;
    const test = await svc.sendTest(admin, id);
    expect(test).toMatchObject({ status: "pending", lastStatusCode: 500, attempts: 1 });
    const [e] = await app.db.select().from(webhookEndpoints).where(eq(webhookEndpoints.id, id));
    expect(e).toMatchObject({ enabled: false, consecutiveFailures: 20 });
    expect(e!.disabledReason).toMatch(/20 failed/);
    answer = 200;
    await svc.update(admin, id, { name: "flaky", url, events: ["changeset.discarded"], enabled: true });
    const [back] = await app.db.select().from(webhookEndpoints).where(eq(webhookEndpoints.id, id));
    expect(back).toMatchObject({ enabled: true, consecutiveFailures: 0, disabledReason: null });
  });

  it("adds the changeset's title, size and link to changeset events, also once it is discarded", async () => {
    process.env.ARCANA_PUBLIC_URL = "https://arcana.example.com/";
    const { id } = await svc.create(admin, { name: "titles", url, events: ["changeset.created", "changeset.discarded"] });
    const cs = await app.changesets.create(admin, "Promo winter");
    await app.changesets.discard(admin, cs.id);
    delete process.env.ARCANA_PUBLIC_URL;
    const queued = await app.db.select().from(webhookDeliveries).where(eq(webhookDeliveries.endpointId, id)).orderBy(webhookDeliveries.createdAt);
    const link = `https://arcana.example.com/#/changesets/${cs.id}`;
    expect(queued.map((d) => (d.payload as { data: unknown }).data)).toEqual([
      { title: "Promo winter", changeset: { title: "Promo winter", values: 0, url: link } },
      { changeset: { title: "Promo winter", values: null, url: link } },
    ]);
  });

  it("validates endpoints", async () => {
    await expect(svc.create(admin, { name: "x", url: "ftp://a", events: ["changeset.created"] })).rejects.toThrow(/http/);
    await expect(svc.create(admin, { name: "x", url: "https://u:p@a.example", events: ["changeset.created"] })).rejects.toThrow(/credentials/);
    await expect(svc.create(admin, { name: "x", url: "https://a.example", events: ["auth.login"] })).rejects.toThrow(/Unknown event/);
    await expect(svc.create(admin, { name: "x", url: "https://a.example", events: ["changeset.created"], headers: { "X-Arcana-Signature": "x" } })).rejects.toThrow(/not allowed/);
    expect(JSON.stringify(await svc.list())).not.toMatch(/n8n-key|whsec_/);
  });
});

describe("chat formats", () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let svc: WebhooksService;
  let server: Server;
  let base = "";
  const received = new Map<string, { headers: Record<string, string | string[] | undefined>; body: string }>();
  const secrets = new Map<string, string>();
  let ada = "";
  let link = "";

  beforeAll(async () => {
    app = await makeApp();
    await app.demo.seed();
    ada = (await app.auth.setup("ada@example.com", "Ada", "correct horse battery")).id;
    svc = new WebhooksService(app.db, app.keyring, app.audit);
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => { received.set(req.url!.slice(1), { headers: req.headers, body }); res.writeHead(200).end("ok"); });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await svc.saveAllowedNetworks(ada, ["127.0.0.1"]);
    for (const format of Object.values(WebhookFormat)) {
      secrets.set(format, (await svc.create(ada, { name: format, url: `${base}/${format}`, format, events: ["changeset.submitted"] })).secret);
    }
    const [site] = await app.db.select().from(sites).where(eq(sites.sfccSiteId, "RefArch"));
    const [threshold] = await app.db.select().from(preferenceDefinitions).where(eq(preferenceDefinitions.attributeId, "freeShippingThreshold"));
    process.env.ARCANA_PUBLIC_URL = "https://arcana.example.com";
    const cs = await app.changesets.create(ada, "Promo winter & <!channel>");
    await app.changesets.setItem(ada, cs.id, { siteId: site!.id, definitionId: threshold!.id, instanceType: "production", value: 10 });
    await app.changesets.submit(ada, cs.id);
    delete process.env.ARCANA_PUBLIC_URL;
    link = `https://arcana.example.com/#/changesets/${cs.id}`;
    await svc.tick();
  });
  afterAll(() => { server.close(); });

  const bodyOf = (format: WebhookFormat) => {
    const got = received.get(format)!;
    const expected = createHmac("sha256", secrets.get(format)!).update(`${got.headers["x-arcana-timestamp"]}.${got.body}`).digest("hex");
    expect(got.headers["x-arcana-signature"]).toBe(`v1=${expected}`);
    return JSON.parse(got.body);
  };

  it("generic: the signed payload, with the changeset's title, size and link", () => {
    expect(bodyOf(WebhookFormat.Generic)).toMatchObject({
      event: "changeset.submitted", actor: { name: "Ada" },
      data: { status: "in_review", changeset: { title: "Promo winter & <!channel>", values: 1, url: link } },
    });
  });

  it("slack: text and blocks, with the title escaped so it can't mention a channel", () => {
    const sentence = "Ada submitted *Promo winter &amp; &lt;!channel&gt;* for review (1 value)";
    expect(bodyOf(WebhookFormat.Slack)).toEqual({
      text: sentence,
      blocks: [
        { type: "section", text: { type: "mrkdwn", text: sentence } },
        { type: "context", elements: [{ type: "mrkdwn", text: `<${link}|Open the changeset>` }] },
      ],
    });
  });

  it("google chat: text with the link", () => {
    expect(bodyOf(WebhookFormat.GoogleChat)).toEqual({ text: `Ada submitted *Promo winter & ‹!channel›* for review (1 value)\n<${link}|Open the changeset>` });
  });

  it("teams: an Adaptive Card for a Workflows webhook, the title as plain text", () => {
    expect(bodyOf(WebhookFormat.Teams)).toEqual({
      type: "message",
      attachments: [{
        contentType: "application/vnd.microsoft.card.adaptive", contentUrl: null,
        content: {
          $schema: "http://adaptivecards.io/schemas/adaptive-card.json", type: "AdaptiveCard", version: "1.2",
          body: [{ type: "RichTextBlock", inlines: [
            { type: "TextRun", text: "Ada submitted " },
            { type: "TextRun", text: "Promo winter & <!channel>", weight: "Bolder" },
            { type: "TextRun", text: " for review (1 value)" },
          ] }],
          actions: [{ type: "Action.OpenUrl", title: "Open the changeset", url: link }],
        },
      }],
    });
  });

  it("previews a sample message and keeps the format on edits that leave it out", async () => {
    expect(svc.preview(WebhookFormat.GoogleChat).sentence).toBe("Ada submitted Promo winter for review (12 values)");
    const slack = (await svc.list()).find((e) => e.format === WebhookFormat.Slack)!;
    await svc.update(ada, slack.id, { name: "slack", url: slack.url, events: slack.events });
    expect((await svc.list()).find((e) => e.id === slack.id)?.format).toBe(WebhookFormat.Slack);
  });
});

describe("egress guard", () => {
  const none = new EgressAllowList([]);
  it("blocks internal ranges, including IPv4 written as IPv6, and lets allowed networks through", () => {
    for (const [a, f] of [["127.0.0.1", 4], ["10.1.2.3", 4], ["169.254.169.254", 4], ["192.168.1.10", 4], ["::1", 6], ["fd00::1", 6], ["::ffff:10.0.0.1", 6]] as const) {
      expect(() => assertReachable(a, f, none)).toThrow(EgressBlockedError);
    }
    expect(() => assertReachable("8.8.8.8", 4, none)).not.toThrow();
    const office = new EgressAllowList(["10.0.4.0/24", "n8n.internal"]);
    expect(() => assertReachable("10.0.4.20", 4, office)).not.toThrow();
    expect(() => assertReachable("10.0.5.20", 4, office)).toThrow(EgressBlockedError);
    expect(office.allowsHost("N8N.internal")).toBe(true);
  });
});
