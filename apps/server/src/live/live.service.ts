import { Injectable, Logger, type OnModuleDestroy } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer, type RawData, type WebSocket } from "ws";
import { z } from "zod";
import { AuthService, type SessionUser } from "../auth/auth.service";
import { PermissionsService } from "../permissions/permissions.service";
import { SESSION_COOKIE } from "../common/http";

export const LIVE_PATH = "/api/live";

/** Where a person is in the app. Sent by the browser on every navigation and focus change. */
const Here = z.object({
  t: z.literal("here"),
  view: z.string().max(40),
  siteId: z.string().uuid().nullish(),
  changesetId: z.string().uuid().nullish(),
  /** "definitionId|instanceType" of the preference cell the person has open. */
  cell: z.string().max(120).nullish(),
  editing: z.boolean().optional(),
});
type Location = Omit<z.infer<typeof Here>, "t">;

interface Client {
  id: string;
  token: string;
  user: SessionUser;
  loc: Location;
  /** Last time this tab reported where it is; the most recent tab stands for the person. */
  active: number;
  alive: boolean;
  /** Sites this user may see; null means every site. Refreshed when permissions or sites change. */
  sites: Set<string> | null;
}

export interface Peer {
  userId: string;
  name: string;
  view: string;
  siteId?: string;
  changesetId?: string;
  cell?: string;
  editing?: boolean;
  tabs: number;
}

/** Topics a browser can refetch on. Never carries data: each client reloads through the API with its own permissions. */
export type BulkOperation = "import" | "reset";
export type Topic = "changesets" | "values" | "sites" | "access" | "backups" | "connections";

function cookie(header: string | undefined, name: string): string | undefined {
  for (const part of (header ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return undefined;
}

/**
 * Presence and live updates over one WebSocket per tab, on the same port and path prefix as the API.
 * State lives in this process: with several app replicas, people on different replicas would not see each other.
 */
@Injectable()
export class LiveService implements OnModuleDestroy {
  private readonly log = new Logger("Live");
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: 4096 });
  private readonly clients = new Map<WebSocket, Client>();
  private timer?: NodeJS.Timeout;
  private pending?: NodeJS.Timeout;
  /** The import or reset running now: one at a time, and shown to whoever connects meanwhile. */
  private runningBulk: { kind: BulkOperation; by: string; since: string } | null = null;

  constructor(private readonly auth: AuthService, private readonly perms: PermissionsService) {}

  attach(server: Server) {
    server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      const path = (req.url ?? "").split("?")[0];
      if (path !== LIVE_PATH) return; // not ours: leave it to anyone else listening
      void this.upgrade(req, socket, head);
    });
    this.timer = setInterval(() => void this.heartbeat(), Number(process.env.ARCANA_LIVE_HEARTBEAT_MS ?? "25000"));
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    for (const ws of this.clients.keys()) ws.close(1001, "shutdown");
    this.wss.close();
  }

  /** Browsers send cookies on cross-site WebSocket handshakes, so the Origin must match the host the page came from. */
  private sameOrigin(req: IncomingMessage): boolean {
    const origin = req.headers.origin;
    if (!origin) return true; // not a browser (curl, tests); it still needs a valid session
    let host: string;
    try { host = new URL(origin).host; } catch { return false; }
    const allowed = new Set<string>();
    if (req.headers.host) allowed.add(req.headers.host);
    const fwd = req.headers["x-forwarded-host"];
    for (const h of (Array.isArray(fwd) ? fwd : [fwd ?? ""]).flatMap((v) => v.split(","))) if (h.trim()) allowed.add(h.trim());
    for (const o of [process.env.ARCANA_PUBLIC_URL ?? "", ...(process.env.ARCANA_ALLOWED_ORIGINS ?? "").split(",")]) {
      try { if (o.trim()) allowed.add(new URL(o.trim()).host); } catch { /* ignore a bad entry */ }
    }
    return allowed.has(host);
  }

  private reject(socket: Duplex, code: number, text: string) {
    socket.write(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    socket.destroy();
  }

  private async upgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
    try {
      if (!this.sameOrigin(req)) {
        this.log.warn(`Live connection refused: origin ${req.headers.origin} is not this host (${req.headers.host}); set ARCANA_PUBLIC_URL or ARCANA_ALLOWED_ORIGINS`);
        return this.reject(socket, 403, "Forbidden");
      }
      const auth = req.headers.authorization;
      const token = auth?.startsWith("Bearer ") ? auth.slice(7) : cookie(req.headers.cookie, SESSION_COOKIE);
      const user = token ? await this.auth.resolve(token) : null;
      if (!token || !user) return this.reject(socket, 401, "Unauthorized");
      const sites = await this.visibleSites(user.id);
      this.wss.handleUpgrade(req, socket, head, (ws) => this.accept(ws, { id: randomUUID(), token, user, sites }));
    } catch (e) {
      this.log.warn(`Upgrade failed: ${e}`);
      this.reject(socket, 500, "Internal Server Error");
    }
  }

  private accept(ws: WebSocket, c: Pick<Client, "id" | "token" | "user" | "sites">) {
    const client: Client = { ...c, loc: { view: "home" }, active: Date.now(), alive: true };
    this.clients.set(ws, client);
    ws.on("pong", () => { client.alive = true; });
    ws.on("message", (data: RawData) => this.onMessage(client, data));
    ws.on("close", () => { this.clients.delete(ws); this.schedulePresence(); });
    ws.on("error", () => ws.terminate());
    this.send(ws, { t: "hello", id: client.id, userId: client.user.id });
    if (this.runningBulk) this.send(ws, { t: "bulk", state: "running", ...this.runningBulk });
    this.schedulePresence();
  }

  private onMessage(c: Client, data: RawData) {
    let msg: unknown;
    try { msg = JSON.parse(data.toString()); } catch { return; }
    const r = Here.safeParse(msg);
    if (!r.success) return;
    const { t: _t, ...loc } = r.data;
    c.loc = loc;
    c.active = Date.now();
    c.alive = true;
    this.schedulePresence();
  }

  private async visibleSites(userId: string): Promise<Set<string> | null> {
    const gs = await this.perms.grantsFor(userId);
    if (gs.some((g) => g.action === "admin" || !g.siteId)) return null;
    return new Set(gs.map((g) => g.siteId!).filter(Boolean));
  }

  /** Bursts of navigation collapse into one presence broadcast. */
  private schedulePresence() {
    if (this.pending) return;
    this.pending = setTimeout(() => { this.pending = undefined; this.broadcastPresence(); }, 120);
  }

  /** One entry per person (their most recently active tab), with the location trimmed to what the viewer may see. */
  private broadcastPresence() {
    const byUser = new Map<string, { c: Client; tabs: number }>();
    for (const c of this.clients.values()) {
      const cur = byUser.get(c.user.id);
      if (!cur) byUser.set(c.user.id, { c, tabs: 1 });
      else byUser.set(c.user.id, { c: c.active >= cur.c.active ? c : cur.c, tabs: cur.tabs + 1 });
    }
    for (const [ws, viewer] of this.clients) {
      const peers: Peer[] = [];
      for (const { c, tabs } of byUser.values()) {
        const seesSite = !c.loc.siteId || viewer.sites === null || viewer.sites.has(c.loc.siteId);
        peers.push(seesSite
          ? { userId: c.user.id, name: c.user.displayName, view: c.loc.view, siteId: c.loc.siteId ?? undefined,
              changesetId: c.loc.changesetId ?? undefined, cell: c.loc.cell ?? undefined, editing: c.loc.editing, tabs }
          : { userId: c.user.id, name: c.user.displayName, view: "elsewhere", tabs });
      }
      this.send(ws, { t: "presence", peers });
    }
  }

  /** Claims the slot for an import or a reset and tells everyone; false when one is already running. */
  startBulkOperation(kind: BulkOperation, by: string): boolean {
    if (this.runningBulk) return false;
    this.runningBulk = { kind, by, since: new Date().toISOString() };
    for (const ws of this.clients.keys()) this.send(ws, { t: "bulk", state: "running", ...this.runningBulk });
    return true;
  }

  finishBulkOperation(ok: boolean) {
    const running = this.runningBulk;
    this.runningBulk = null;
    for (const ws of this.clients.keys()) this.send(ws, { t: "bulk", state: ok ? "done" : "failed", kind: running?.kind, by: running?.by });
  }

  /** Tell every browser that something changed. Called after a write has been committed. */
  changed(topics: Topic[]) {
    if (!topics.length) return;
    if (topics.includes("access") || topics.includes("sites")) void this.refreshSites();
    for (const ws of this.clients.keys()) this.send(ws, { t: "changed", topics });
  }

  private async refreshSites() {
    for (const c of this.clients.values()) c.sites = await this.visibleSites(c.user.id).catch(() => c.sites);
    this.schedulePresence();
  }

  /** Drops dead connections and tabs whose session has ended (logout, expiry, disabled user). */
  private async heartbeat() {
    for (const [ws, c] of this.clients) {
      if (!c.alive) { ws.terminate(); this.clients.delete(ws); continue; }
      c.alive = false;
      ws.ping();
      const user = await this.auth.resolve(c.token).catch(() => c.user);
      if (!user) { ws.close(4001, "session ended"); this.clients.delete(ws); continue; }
      c.user = user;
    }
    this.schedulePresence();
  }

  /** Closes the tabs of one session at logout. */
  endSession(token: string) {
    this.closeTabs((c) => c.token === token);
  }

  /** Closes the tabs of a user's other sessions, after a password change. */
  endOtherSessions(userId: string, keepToken: string) {
    this.closeTabs((c) => c.user.id === userId && c.token !== keepToken);
  }

  private closeTabs(matches: (client: Client) => boolean) {
    for (const [ws, c] of this.clients) if (matches(c)) { ws.close(4001, "signed out"); this.clients.delete(ws); }
    this.schedulePresence();
  }

  private send(ws: WebSocket, msg: unknown) {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
  }

  /** Maps a successful API write to the topics browsers should refetch. */
  static topicsFor(method: string, url: string): Topic[] {
    if (method === "GET" || method === "HEAD" || method === "OPTIONS") return [];
    const seg = url.replace(/^\/api\//, "").split(/[/?]/)[0];
    switch (seg) {
      case "changesets": return url.includes("/publish") ? ["changesets", "values"] : ["changesets"];
      case "import": return /[?&]dryRun=false\b/.test(url) ? ["changesets", "values", "sites"] : [];
      case "sites": return url.includes("/reset") ? ["sites", "values", "changesets", "access", "backups"] : ["sites", "values", "changesets", "access"];
      case "backups": return url.includes("/restore") ? ["changesets"] : ["backups"];
      case "restore": return ["changesets"];
      case "admin": return url.startsWith("/api/admin/environments") ? ["connections"] : ["access"];
      default: return [];
    }
  }
}