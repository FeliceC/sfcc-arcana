import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createServer, type Server } from "node:http";
import { createHmac } from "node:crypto";
import type { AddressInfo } from "node:net";
import { eq } from "drizzle-orm";
import { makeApp } from "./helpers";
import { WebhooksService, retryDelayMs } from "../src/webhooks/webhooks.service";
import { EgressAllowList, assertReachable, EgressBlockedError } from "../src/webhooks/egress";
import { webhookDeliveries, webhookEndpoints } from "../src/db/schema";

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
