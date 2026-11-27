import { useEffect, useRef, useState } from "react";

/** Someone else connected right now, with where they are (trimmed by the server to what you may see). */
export interface Peer {
  userId: string;
  name: string;
  /** prefs, changesets, changeset, import, backups, admin pages…; "elsewhere" when it is a site you can't see. */
  view: string;
  siteId?: string;
  changesetId?: string;
  /** "definitionId|instanceType" of the preference they have open. */
  cell?: string;
  editing?: boolean;
  tabs: number;
}
export type Topic = "changesets" | "values" | "sites" | "access" | "backups" | "connections";
/** An import or a reset running now, or just finished. */
export interface BulkActivity { kind?: "import" | "reset"; state: "running" | "done" | "failed"; by?: string }
export interface Here { view: string; siteId?: string | null; changesetId?: string | null; cell?: string | null; editing?: boolean }

type Listener = () => void;

/**
 * One WebSocket per tab, at /api/live on the same origin (so the session cookie authenticates it).
 * It reconnects with backoff, re-sends where you are, and turns "changed" messages into refetches.
 */
class LiveClient {
  private ws: WebSocket | null = null;
  private here: Here = { view: "home" };
  private retry = 0;
  private timer?: number;
  private stopped = true;
  me: string | null = null;
  peers: Peer[] = [];
  connected = false;
  bulkActivity: BulkActivity | null = null;
  private bulkClear?: number;
  private listeners = new Set<Listener>();
  private topicListeners = new Set<(t: Topic[]) => void>();

  start(me: string) {
    this.me = me;
    if (!this.stopped) return;
    this.stopped = false;
    this.open();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    this.ws?.close();
    this.ws = null;
    this.peers = [];
    this.connected = false;
    this.emit();
  }

  private open() {
    const url = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/live`;
    let ws: WebSocket;
    try { ws = new WebSocket(url); } catch { return this.later(); }
    this.ws = ws;
    ws.onopen = () => { this.retry = 0; this.connected = true; this.send(); this.emit(); };
    ws.onmessage = (e) => {
      let m: { t: string; peers?: Peer[]; topics?: Topic[]; state?: BulkActivity["state"]; kind?: BulkActivity["kind"]; by?: string };
      try { m = JSON.parse(String(e.data)); } catch { return; }
      if (m.t === "presence") { this.peers = (m.peers ?? []).filter((p) => p.userId !== this.me); this.emit(); }
      else if (m.t === "changed" && m.topics) for (const l of this.topicListeners) l(m.topics);
      else if (m.t === "bulk" && m.state) this.showBulk({ kind: m.kind, state: m.state, by: m.by });
    };
    ws.onclose = (e) => {
      this.ws = null; this.connected = false; this.peers = []; this.emit();
      if (e.code === 4001) { this.stopped = true; return; } // session ended: the app will show the sign-in
      this.later();
    };
  }

  private later() {
    if (this.stopped) return;
    const wait = Math.min(30_000, 1000 * 2 ** this.retry++) * (0.75 + Math.random() / 2);
    this.timer = window.setTimeout(() => this.open(), wait);
  }

  /** Where you are; merged, and sent only when something changed. */
  set(next: Partial<Here>) {
    const merged = { ...this.here, ...next };
    if (JSON.stringify(merged) === JSON.stringify(this.here)) return;
    this.here = merged;
    this.send();
  }

  private send() {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ t: "here", ...this.here }));
  }

  /** A finished import or reset stays visible for a few seconds, then the bar goes away. */
  private showBulk(a: BulkActivity) {
    clearTimeout(this.bulkClear);
    this.bulkActivity = a;
    if (a.state !== "running") this.bulkClear = window.setTimeout(() => { this.bulkActivity = null; this.emit(); }, 5000);
    this.emit();
  }

  subscribe(l: Listener) { this.listeners.add(l); return () => { this.listeners.delete(l); }; }
  onChanged(l: (t: Topic[]) => void) { this.topicListeners.add(l); return () => { this.topicListeners.delete(l); }; }
  private emit() { for (const l of this.listeners) l(); }
}

export const live = new LiveClient();

export function usePeers(): { peers: Peer[]; connected: boolean; bulkActivity: BulkActivity | null } {
  const [, force] = useState(0);
  useEffect(() => live.subscribe(() => force((n) => n + 1)), []);
  return { peers: live.peers, connected: live.connected, bulkActivity: live.bulkActivity };
}

/** Runs fn when the server says one of these topics changed (somebody else's write, or a scheduled publish). */
export function useChanged(topics: Topic[], fn: () => void) {
  const ref = useRef(fn);
  ref.current = fn;
  const key = topics.join(",");
  useEffect(() => live.onChanged((t) => { if (t.some((x) => key.split(",").includes(x))) ref.current(); }), [key]);
}
