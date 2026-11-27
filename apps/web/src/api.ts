export type InstanceType = "sandbox" | "development" | "staging" | "production";
export const INSTANCES: InstanceType[] = ["development", "staging", "production"];

export interface User { id: string; email: string; displayName: string }
export interface Grant { action: string; siteId: string | null; groupId: string | null; instanceType: InstanceType | null }
export interface Site { id: string; sfccSiteId: string; name: string }
export interface Definition {
  id: string; attributeId: string; groupId: string; valueType: string;
  localizable: boolean; enumValues: string[] | null; isSecret: boolean;
}
export interface CurrentValue {
  definitionId: string; attributeId: string; groupId: string; instanceType: InstanceType;
  locale: string; version: number; value: unknown; secret: boolean; versionId: string;
}
export type Status = "draft" | "in_review" | "approved" | "rejected" | "published" | "rolled_back";
export interface Changeset {
  id: string; title: string; authorId: string; author?: string; status: Status;
  contentHash: string | null; createdAt: string; itemCount?: number;
}
export interface ChangesetItem {
  id: string; siteId: string; definitionId: string; instanceType: InstanceType;
  locale: string; valuePlain: unknown; secret: boolean;
}
export interface HistoryEntry {
  versionId: string; version: number; value: unknown; secret: boolean; author: string;
  reason: string | null; changesetId: string | null; createdAt: string;
}
export interface Policy { siteId: string | null; groupId: string | null; instanceType: InstanceType | null; requiredApprovals: number; allowSelfApproval: boolean }
export interface Snapshot { id: string; trigger: string; checksum: string; createdAt: string; storageUri: string }

export class ApiError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method,
    credentials: "same-origin",
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, (data as { message?: string }).message ?? res.statusText);
  return data as T;
}

export const api = {
  status: () => call<{ needsSetup: boolean; demo: boolean }>("GET", "/auth/status"),
  setup: (b: { email: string; displayName: string; password: string }) => call<{ user: User }>("POST", "/auth/setup", b),
  login: (email: string, password: string) => call<{ user: User }>("POST", "/auth/login", { email, password }),
  logout: () => call<void>("POST", "/auth/logout"),
  me: () => call<{ user: User; grants: Grant[] }>("GET", "/auth/me"),
  sites: () => call<Site[]>("GET", "/sites"),
  definitions: () => call<Definition[]>("GET", "/definitions"),
  values: (siteId: string) => call<CurrentValue[]>("GET", `/sites/${siteId}/values`),
  history: (siteId: string, definitionId: string, instanceType: InstanceType) =>
    call<HistoryEntry[]>("GET", `/sites/${siteId}/history?definitionId=${definitionId}&instanceType=${instanceType}`),
  reveal: (versionId: string) => call<{ value: string }>("POST", `/secrets/${versionId}/reveal`),
  changesets: () => call<Changeset[]>("GET", "/changesets"),
  changeset: (id: string) => call<{ changeset: Changeset; items: ChangesetItem[] }>("GET", `/changesets/${id}`),
  createChangeset: (title: string) => call<Changeset>("POST", "/changesets", { title }),
  setItem: (id: string, item: { siteId: string; definitionId: string; instanceType: InstanceType; value: unknown }) =>
    call<{ ok: true }>("PUT", `/changesets/${id}/items`, item),
  submit: (id: string) => call<Changeset>("POST", `/changesets/${id}/submit`),
  review: (id: string, decision: "approved" | "rejected", comment?: string) =>
    call<Changeset>("POST", `/changesets/${id}/review`, { decision, comment }),
  publish: (id: string) => call<Changeset>("POST", `/changesets/${id}/publish`),
  policies: () => call<Policy[]>("GET", "/policies"),
  backups: () => call<Snapshot[]>("GET", "/backups"),
  backupNow: () => call<Snapshot>("POST", "/backups"),
};

export function can(grants: Grant[], action: string, scope: { siteId?: string; groupId?: string; instanceType?: InstanceType } = {}) {
  return grants.some((g) =>
    (g.action === action || g.action === "admin")
    && (!g.siteId || g.siteId === scope.siteId)
    && (!g.groupId || g.groupId === scope.groupId)
    && (!g.instanceType || g.instanceType === scope.instanceType));
}

export function formatValue(v: unknown): string {
  if (v === null || v === undefined || v === "") return "";
  if (Array.isArray(v)) return v.join(", ");
  if (typeof v === "boolean") return v ? "true" : "false";
  return String(v);
}

export const instanceLabel: Record<InstanceType, string> = {
  sandbox: "Sandbox", development: "Development", staging: "Staging", production: "Production",
};
