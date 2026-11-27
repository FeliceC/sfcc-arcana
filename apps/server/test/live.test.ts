import { describe, it, expect, afterEach } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import WebSocket from "ws";
import { makeApp } from "./helpers";
import { AdminService } from "../src/admin/admin.service";
import { LiveService, LIVE_PATH } from "../src/live/live.service";

type Msg = { t: string; peers?: { userId: string; view: string; siteId?: string; cell?: string }[]; topics?: string[] };

function connect(port: number, headers: Record<string, string>) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}${LIVE_PATH}`, { headers });
  const msgs: Msg[] = [];
  ws.on("message", (d) => msgs.push(JSON.parse(d.toString())));
  const opened = new Promise<void>((res, rej) => { ws.on("open", () => res()); ws.on("unexpected-response", (_q, r) => rej(new Error(String(r.statusCode)))); ws.on("error", rej); });
  return { ws, msgs, opened };
}
const until = async (fn: () => boolean, ms = 2000) => {
  const end = Date.now() + ms;
  while (!fn()) { if (Date.now() > end) throw new Error("timeout"); await new Promise((r) => setTimeout(r, 20)); }
};

describe("live presence", () => {
  let server: Server | undefined;
  let live: LiveService | undefined;
  afterEach(() => { live?.onModuleDestroy(); server?.close(); });

  it("needs a session and a same-origin handshake, and hides sites a viewer cannot see", async () => {
    const app = await makeApp();
    await app.demo.seed();
    const admin = await app.auth.setup("root@example.com", "Root", "root password long");
    const svc = new AdminService(app.db, app.audit);
    const [siteA, siteB] = await app.db.query.sites.findMany();
    const { id: roleId } = await svc.createRole(admin.id, "Only A", "", [{ action: "read", siteId: siteA!.id }]);
    await svc.createUser(admin.id, "mara@example.com", "Mara", "mara password long", [roleId]);
    const rootTok = (await app.auth.login("root@example.com", "root password long")).token;
    const maraTok = (await app.auth.login("mara@example.com", "mara password long")).token;

    live = new LiveService(app.auth, app.perms);
    server = createServer();
    live.attach(server);
    await new Promise<void>((r) => server!.listen(0, "127.0.0.1", () => r()));
    const port = (server.address() as AddressInfo).port;
    const host = `127.0.0.1:${port}`;

    await expect(connect(port, {}).opened).rejects.toThrow("401");
    await expect(connect(port, { Cookie: `arcana_session=${rootTok}`, Origin: "https://evil.example" }).opened).rejects.toThrow("403");

    const root = connect(port, { Cookie: `arcana_session=${rootTok}`, Origin: `http://${host}` });
    const mara = connect(port, { Cookie: `arcana_session=${maraTok}`, Origin: `http://${host}` });
    await Promise.all([root.opened, mara.opened]);

    root.ws.send(JSON.stringify({ t: "here", view: "prefs", siteId: siteB!.id, cell: "x|production", editing: true }));
    mara.ws.send(JSON.stringify({ t: "here", view: "prefs", siteId: siteA!.id }));

    const rootSeen = (m: Msg[]) => m.filter((x) => x.t === "presence").at(-1)?.peers?.find((p) => p.userId === admin.id);
    await until(() => rootSeen(root.msgs)?.siteId === siteB!.id && mara.msgs.some((x) => x.t === "presence" && x.peers!.length === 2));
    // Root (admin) sees where Mara is; Mara cannot see site B, so Root's location is hidden from her.
    expect(rootSeen(mara.msgs)).toMatchObject({ view: "elsewhere" });
    expect(rootSeen(mara.msgs)?.siteId).toBeUndefined();
    expect(rootSeen(mara.msgs)?.cell).toBeUndefined();
    const maraSeen = root.msgs.filter((x) => x.t === "presence").at(-1)!.peers!.find((p) => p.userId !== admin.id);
    expect(maraSeen).toMatchObject({ view: "prefs", siteId: siteA!.id });

    live.changed(["changesets"]);
    await until(() => mara.msgs.some((x) => x.t === "changed" && x.topics!.includes("changesets")));

    live.endSession(maraTok);
    await until(() => mara.ws.readyState === WebSocket.CLOSED);
    root.ws.close();
    await app.close();
  });

  it("runs one import or reset at a time and shows it to everyone, also to who connects meanwhile", async () => {
    const app = await makeApp();
    await app.auth.setup("root@example.com", "Root", "root password long");
    const tok = (await app.auth.login("root@example.com", "root password long")).token;
    live = new LiveService(app.auth, app.perms);
    server = createServer();
    live.attach(server);
    await new Promise<void>((r) => server!.listen(0, "127.0.0.1", () => r()));
    const port = (server.address() as AddressInfo).port;
    const headers = { Cookie: `arcana_session=${tok}`, Origin: `http://127.0.0.1:${port}` };
    const first = connect(port, headers);
    await first.opened;

    const imports = (m: Msg[]) => m.filter((x) => x.t === "bulk") as unknown as { state: string; kind?: string; by?: string }[];
    expect(live.startBulkOperation("import", "Root")).toBe(true);
    expect(live.startBulkOperation("reset", "Someone else")).toBe(false);
    await until(() => imports(first.msgs).length === 1);
    expect(imports(first.msgs)[0]).toMatchObject({ state: "running", kind: "import", by: "Root" });

    const late = connect(port, headers);
    await late.opened;
    await until(() => imports(late.msgs).some((x) => x.state === "running"));

    live.finishBulkOperation(true);
    await until(() => imports(first.msgs).some((x) => x.state === "done") && imports(late.msgs).some((x) => x.state === "done"));
    expect(live.startBulkOperation("reset", "Someone else")).toBe(true);
    live.finishBulkOperation(false);
    first.ws.close(); late.ws.close();
    await app.close();
  });

  it("maps writes to topics", () => {
    expect(LiveService.topicsFor("GET", "/api/changesets")).toEqual([]);
    expect(LiveService.topicsFor("POST", "/api/changesets/1/publish")).toEqual(["changesets", "values"]);
    expect(LiveService.topicsFor("POST", "/api/import?dryRun=true")).toEqual([]);
    expect(LiveService.topicsFor("POST", "/api/import?name=x.zip")).toEqual([]);
    expect(LiveService.topicsFor("POST", "/api/import?dryRun=false&name=x.zip")).toContain("values");
    expect(LiveService.topicsFor("PUT", "/api/admin/environments/1")).toEqual(["connections"]);
    expect(LiveService.topicsFor("PUT", "/api/admin/roles/1")).toEqual(["access"]);
  });
});
