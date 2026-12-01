export type InstanceType = "sandbox" | "development" | "staging" | "production";
export const INSTANCES: InstanceType[] = ["development", "staging", "production"];

export interface User { id: string; email: string; displayName: string }
export interface Grant { action: string; siteId: string | null; groupId: string | null; instanceType: InstanceType | null }
export interface Site { id: string; sfccSiteId: string; name: string }
export interface Definition {
  id: string; attributeId: string; groupId: string; valueType: string;
  localizable: boolean; enumValues: string[] | null; isSecret: boolean;
  /** From the metadata, when it has them. */
  displayName?: string | null; description?: string | null;
}
export interface CurrentValue {
  definitionId: string; attributeId: string; groupId: string; instanceType: InstanceType;
  locale: string; version: number; value: unknown; secret: boolean; versionId: string;
}
export type Status = "draft" | "in_review" | "approved" | "rejected" | "published" | "rolled_back";
export interface Changeset {
  id: string; title: string; authorId: string; author?: string; status: Status;
  contentHash: string | null; createdAt: string; itemCount?: number;
  scheduledAt?: string | null; scheduledBy?: string | null; scheduleError?: string | null;
  /** SFCC connections a scheduled publication is then sent to, and the ones the last scheduled send failed on. */
  pushEnvironmentIds?: string[]; pushErrors?: { environment: string; error: string }[] | null;
  /** Waits for this release tag on its one push connection instead of a time. */
  releaseTag?: string | null;
  /** Once published, a revert draft is created at this time; expiryHandledAt is when that ran. */
  expiresAt?: string | null; expiryHandledAt?: string | null;
  /** Set when an assistant created it, e.g. "mcp:Claude Code". */
  proposedVia?: string | null;
  revertsChangesetId?: string | null;
  description?: string | null;
  /** The latest changeset that reverts this one; only on the detail. */
  revertedBy?: { id: string; title: string; status: Status } | null;
  /** The changeset this one reverts; only on the detail. */
  reverts?: { id: string; title: string } | null;
}
export interface ChangesetItem {
  id: string; siteId: string; definitionId: string; instanceType: InstanceType;
  locale: string; valuePlain: unknown; secret: boolean;
}
export type SuggestionStatus = "open" | "applied" | "dismissed";
/** A reviewer's comment on one value of a changeset, with an optional value to use instead (never for secrets). */
export interface Suggestion {
  id: string; changesetId: string; siteId: string; definitionId: string; instanceType: InstanceType; locale: string;
  comment: string; valuePlain: unknown; hasValue: boolean; secret: boolean; status: SuggestionStatus;
  authorId: string; author: string; createdAt: string; resolvedBy: string | null; resolvedAt: string | null;
}
/** Leave out `value` for a comment only; null is a suggestion to clear the value. */
export interface SuggestionInput {
  siteId: string; definitionId: string; instanceType: InstanceType; locale: string; comment: string; value?: unknown;
}
export interface HistoryEntry {
  versionId: string; version: number; value: unknown; secret: boolean; author: string;
  reason: string | null; changesetId: string | null; createdAt: string;
}
export const ACTIONS = ["read", "edit", "approve", "publish", "reveal_secret", "backup", "restore", "manage_sites", "admin"] as const;
export type Action = (typeof ACTIONS)[number];
export interface AdminUser { id: string; email: string; displayName: string; disabled: boolean; createdAt: string; roleIds: string[]; sso: boolean; hasPassword: boolean; twoFactor: boolean }
export interface AccountSecurity { hasPassword: boolean; sso: boolean; twoFactor: { enabled: boolean; recoveryCodesLeft: number } }
export interface RoleGrant { action: Action; siteId: string | null; groupId: string | null; instanceType: InstanceType | null }
export interface Role { id: string; name: string; description: string | null; grants: RoleGrant[]; memberCount: number }
export interface AuditEntry { id: string; action: string; target: string | null; targetLabel?: string | null; actor: string | null; ip: string | null; details: unknown; createdAt: string }
export interface SfccEnv {
  id: string; name: string; kind: InstanceType; shortCode: string; organizationId: string; clientId: string | null;
  writable: boolean; hasSecret: boolean; lastTestAt: string | null; lastTestOk: boolean | null; lastTestMessage: string | null;
}
/** The instance type is derived from the organization ID on the server. */
export interface SfccEnvInput { name: string; shortCode: string; organizationId: string; clientId?: string | null; clientSecret?: string | null }
export const WEBHOOK_FORMATS = ["generic", "slack", "teams", "google_chat"] as const;
export type WebhookFormat = (typeof WEBHOOK_FORMATS)[number];
export interface WebhookEndpoint {
  id: string; name: string; url: string; format: WebhookFormat; events: string[]; enabled: boolean; hasHeaders: boolean;
  consecutiveFailures: number; disabledReason: string | null; createdAt: string; deliveries: Partial<Record<"pending" | "delivered" | "failed", number>>;
}
/** `headers` left out keeps the stored ones, null removes them. */
export interface WebhookInput { name: string; url: string; format: WebhookFormat; events: string[]; enabled?: boolean; headers?: Record<string, string> | null }
export interface WebhookDelivery {
  id: string; event: string; status: "pending" | "delivered" | "failed"; attempts: number; lastStatusCode: number | null;
  lastError: string | null; responseSnippet: string | null; durationMs: number | null; createdAt: string; nextAttemptAt: string;
}
export interface InboundWebhook { id: string; name: string; action: string; enabled: boolean; createdBy: string | null; lastUsedAt: string | null; createdAt: string }
export interface Policy { siteId: string | null; groupId: string | null; instanceType: InstanceType | null; requiredApprovals: number; allowSelfApproval: boolean }
export interface Snapshot { id: string; trigger: string; checksum: string; createdAt: string; storageUri: string; createdBy: string | null; bytes: number | null; missing: boolean }
export interface BackupSchedule { everyHours: number; at: string | null; keep: number; updatedAt: string | null; next: string | null }
export interface RestorePlan { changes: number; cleared: number; denied: number; missing: number; bySite: { siteId: string; changes: number }[]; changesetId: string | null }
/** What copying one instance type onto another would write (dryRun) or wrote; secrets are listed, never copied. */
export interface CopyInstancePlan {
  values: number; cleared: number; bySite: { siteId: string; values: number }[]; byGroup: { groupId: string; values: number }[];
  skippedSecrets: { count: number; items: { siteId: string; definitionId: string; attributeId: string; locale: string }[] }; changesetId: string | null;
}
export interface RestoreRequest { siteId?: string; dryRun: boolean; title?: string }
/** A later value that a revert replaces; a secret never carries its value. */
export interface OverwrittenValue {
  siteId: string; definitionId: string; instanceType: InstanceType; locale: string;
  changesetId: string | null; changesetTitle: string | null; isSecret: boolean; lostValue: unknown;
}

export interface ImportChange { site: string; attributeId: string; groupId: string; instanceType: InstanceType; locale: string; from: unknown; to: unknown; secret: boolean; allowed: boolean; baseline: boolean }
export interface ImportReport {
  dryRun: boolean; changesetId: string | null; sitesNew: string[]; sitesExisting: string[]; definitionsNew: string[];
  changes: ImportChange[]; unchanged: number; unknown: { site: string; attributeId: string }[];
  invalid: { site: string; attributeId: string; instanceType: string; error: string }[]; denied: number;
  baselined: number; needsMeta: boolean; suggestedSecrets: string[]; definitionsOnly: boolean;
  perSite: ImportSiteSummary[];
  definitions: { inFile: number; new: number; existing: number; withoutValues: number; typeConflicts: number };
  notLoaded: NotLoaded[];
}
export interface ImportSiteSummary {
  site: string; isNew: boolean; values: number; byInstance: Record<"development" | "staging" | "production", number>;
  baselined: number; toChangeset: number; notAllowed: number; unchanged: number; unknown: number; invalid: number;
}
export interface NotLoaded {
  reason: "standard_preferences" | "sandbox_values" | "unrecognised_block" | "preference_without_id" | "other_object_types"
    | "file_not_read" | "unknown_preference" | "invalid_value" | "not_allowed" | "type_conflict";
  count: number; items: { name: string; count: number }[];
}

export interface SsoSettingsInput {
  enabled: boolean; issuer: string; clientId: string; clientSecret?: string; scopes: string; label: string; publicUrl: string; linkByEmail: boolean;
}
/** The client secret is never sent back: only whether one is stored. */
export interface SsoSettings extends Omit<SsoSettingsInput, "clientSecret"> { managedByEnv: boolean; hasClientSecret: boolean; callbackUrl: string | null }

/** Which provider group gives which role, read from the claim named `claim` at every sign-in. */
export interface SsoRoleMapping { claim: string; mappings: { group: string; roleId: string }[] }

export interface AssistantTurn { conversationId: string; reply: string; tools: { name: string; ok: boolean }[]; changesetIds: string[] }
export interface AssistantSettings { enabled: boolean; effort: "low" | "medium" | "high"; maxLevel: "read" | "propose"; model: string; hasApiKey: boolean }
export interface ApiToken { id: string; name: string; level: "read" | "propose"; expiresAt: string; lastUsedAt: string | null; revokedAt: string | null; createdAt: string }
export interface SfccSendState {
  targets: { id: string; name: string; kind: InstanceType; receives: InstanceType[]; lastTestOk: boolean | null }[];
  publications: { id: string; environmentId: string; status: "pending" | "running" | "succeeded" | "failed"; startedAt: string | null; finishedAt: string | null;
    log: { skippedLocalized: number; groups: { site: string; groupId: string; instanceType: InstanceType; attributes: string[]; verified?: boolean; mismatched?: string[]; error?: string }[] } | null }[];
}
export interface ScheduledDriftResult { environmentId: string; runAt: string; reportId: string | null; differences: number | null; failedReads: number | null; error: string | null }
export interface DriftOverview {
  environmentId: string; name: string; kind: InstanceType; hasSecret: boolean; lastRunAt: string | null; differences: number | null; failedReads: number | null;
  scheduled: ScheduledDriftResult | null;
}
export interface DriftSchedule { enabled: boolean; at: string; updatedAt: string | null; lastRunAt: string | null; next: string | null }
/** Connections whose last scheduled check found differences. */
export const countDriftAlerts = (overview: DriftOverview[]) => overview.filter((o) => (o.scheduled?.differences ?? 0) > 0).length;
export interface DriftReport {
  id: string; environmentId: string; runAt: string; instanceType: InstanceType; reads: number; failedReads: number; skippedLocalized: number;
  items: { siteId: string; site: string; groupId: string; attributeId: string | null; definitionId: string | null;
    kind: "changed" | "missing_in_sfcc" | "only_in_sfcc" | "secret_unverifiable" | "read_failed"; app?: unknown; sfcc?: unknown; error?: string }[];
}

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
  status: () => call<{ needsSetup: boolean; demo: boolean; oidc: { label: string } | null }>("GET", "/auth/status"),
  setup: (b: { email: string; displayName: string; password: string }) => call<{ user: User }>("POST", "/auth/setup", b),
  /** With two-factor on, the answer is a challenge for loginTwoFactor instead of a user. */
  login: (email: string, password: string) => call<{ user?: User; challenge?: string }>("POST", "/auth/login", { email, password }),
  loginTwoFactor: (challenge: string, code: string) => call<{ user: User }>("POST", "/auth/login/two-factor", { challenge, code }),
  account: () => call<AccountSecurity>("GET", "/account"),
  changePassword: (currentPassword: string, newPassword: string) => call<{ ok: true }>("POST", "/account/password", { currentPassword, newPassword }),
  beginTwoFactor: (password: string) => call<{ secret: string; uri: string }>("POST", "/account/two-factor/setup", { password }),
  confirmTwoFactor: (code: string) => call<{ recoveryCodes: string[] }>("POST", "/account/two-factor/confirm", { code }),
  disableTwoFactor: (password: string, code: string) => call<{ ok: true }>("POST", "/account/two-factor/disable", { password, code }),
  resetTwoFactor: (userId: string) => call<{ ok: true }>("DELETE", `/admin/users/${userId}/two-factor`),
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
  copyInstance: (body: { siteIds: string[]; from: InstanceType; to: InstanceType; groupIds?: string[]; clearMissing: boolean; dryRun: boolean; title: string }) =>
    call<CopyInstancePlan>("POST", "/changesets/copy-instance", body),
  removeItems: (id: string, ids: string[]) => call<{ removed: number }>("POST", `/changesets/${id}/items/remove`, { ids }),
  discardChangeset: (id: string) => call<{ ok: boolean }>("DELETE", `/changesets/${id}`),
  review: (id: string, decision: "approved" | "rejected", comment?: string) =>
    call<Changeset>("POST", `/changesets/${id}/review`, { decision, comment }),
  publish: (id: string) => call<Changeset>("POST", `/changesets/${id}/publish`),
  schedule: (id: string, at: string, environmentIds: string[]) => call<Changeset>("POST", `/changesets/${id}/schedule`, { at, environmentIds }),
  waitForRelease: (id: string, tag: string, environmentId: string) => call<Changeset>("POST", `/changesets/${id}/wait-for-release`, { tag, environmentId }),
  setExpiry: (id: string, expiresAt: string | null) => call<Changeset>("PUT", `/changesets/${id}/expiry`, { expiresAt }),
  unschedule: (id: string) => call<Changeset>("POST", `/changesets/${id}/unschedule`),
  suggestions: (id: string) => call<Suggestion[]>("GET", `/changesets/${id}/suggestions`),
  suggest: (id: string, body: SuggestionInput) => call<Suggestion>("POST", `/changesets/${id}/suggestions`, body),
  applySuggestion: (suggestionId: string) => call<{ ok: true }>("POST", `/changesets/suggestions/${suggestionId}/apply`),
  dismissSuggestion: (suggestionId: string) => call<{ ok: true }>("POST", `/changesets/suggestions/${suggestionId}/dismiss`),
  policies: () => call<Policy[]>("GET", "/policies"),
  adminUsers: () => call<AdminUser[]>("GET", "/admin/users"),
  createUser: (b: { email: string; displayName: string; password: string; roleIds: string[] }) => call<{ id: string }>("POST", "/admin/users", b),
  updateUser: (id: string, b: Partial<{ displayName: string; disabled: boolean; roleIds: string[]; password: string }>) =>
    call<{ ok: true }>("PATCH", `/admin/users/${id}`, b),
  roles: () => call<Role[]>("GET", "/admin/roles"),
  createRole: (b: { name: string; description?: string; grants: RoleGrant[] }) => call<{ id: string }>("POST", "/admin/roles", b),
  updateRole: (id: string, b: { name?: string; description?: string; grants?: RoleGrant[] }) => call<{ ok: true }>("PUT", `/admin/roles/${id}`, b),
  deleteRole: (id: string) => call<{ ok: true }>("DELETE", `/admin/roles/${id}`),
  savePolicies: (policies: Omit<Policy, never>[]) => call<{ ok: true }>("PUT", "/admin/policies", { policies }),
  environments: () => call<SfccEnv[]>("GET", "/admin/environments"),
  createEnvironment: (b: SfccEnvInput) => call<{ id: string }>("POST", "/admin/environments", b),
  updateEnvironment: (id: string, b: SfccEnvInput) => call<{ ok: true }>("PUT", `/admin/environments/${id}`, b),
  deleteEnvironment: (id: string) => call<{ ok: true }>("DELETE", `/admin/environments/${id}`),
  testEnvironment: (id: string) => call<{ ok: boolean; message: string }>("POST", `/admin/environments/${id}/test`),
  audit: () => call<AuditEntry[]>("GET", "/admin/audit"),
  createSite: (b: { sfccSiteId: string; name?: string }) => call<Site>("POST", "/sites", b),
  assistantStatus: () => call<{ enabled: boolean; maxLevel: "read" | "propose" | null }>("GET", "/assistant"),
  askAssistant: (b: { conversationId?: string; message: string; site?: string }) => call<AssistantTurn>("POST", "/assistant/chat", b),
  assistantSettings: () => call<AssistantSettings>("GET", "/admin/assistant"),
  saveAssistantSettings: (b: { enabled: boolean; effort: AssistantSettings["effort"]; maxLevel: AssistantSettings["maxLevel"]; apiKey?: string }) => call<AssistantSettings>("PUT", "/admin/assistant", b),
  webhooks: () => call<{ endpoints: WebhookEndpoint[]; allowedNetworks: string[]; events: { event: string; group: string }[] }>("GET", "/admin/webhooks"),
  createWebhook: (b: WebhookInput) => call<{ id: string; secret: string }>("POST", "/admin/webhooks", b),
  updateWebhook: (id: string, b: WebhookInput) => call<{ ok: true }>("PUT", `/admin/webhooks/${id}`, b),
  deleteWebhook: (id: string) => call<{ ok: true }>("DELETE", `/admin/webhooks/${id}`),
  rotateWebhookSecret: (id: string) => call<{ secret: string }>("POST", `/admin/webhooks/${id}/secret`),
  testWebhook: (id: string) => call<WebhookDelivery>("POST", `/admin/webhooks/${id}/test`),
  webhookDeliveries: (id: string) => call<WebhookDelivery[]>("GET", `/admin/webhooks/${id}/deliveries`),
  retryWebhookDelivery: (id: string) => call<{ ok: true }>("POST", `/admin/webhooks/deliveries/${id}/retry`),
  webhookPreview: (format: WebhookFormat) => call<{ sentence: string; body: unknown }>("GET", `/admin/webhooks/preview?format=${format}`),
  saveWebhookNetworks: (entries: string[]) => call<string[]>("PUT", "/admin/webhooks/networks", { entries }),
  inboundWebhooks: () => call<{ hooks: InboundWebhook[]; actions: { action: string; description: string; kind: "read" | "propose" | "signal" }[] }>("GET", "/admin/inbound-webhooks"),
  createInboundWebhook: (b: { name: string; action: string }) => call<{ id: string; token: string }>("POST", "/admin/inbound-webhooks", b),
  setInboundWebhookEnabled: (id: string, enabled: boolean) => call<{ ok: true }>("PUT", `/admin/inbound-webhooks/${id}`, { enabled }),
  deleteInboundWebhook: (id: string) => call<{ ok: true }>("DELETE", `/admin/inbound-webhooks/${id}`),
  tokens: () => call<ApiToken[]>("GET", "/tokens"),
  createToken: (b: { name: string; level: ApiToken["level"]; days: number }) => call<ApiToken & { token: string }>("POST", "/tokens", b),
  revokeToken: (id: string) => call<{ ok: true }>("DELETE", `/tokens/${id}`),
  sfccSends: (changesetId: string) => call<SfccSendState>("GET", `/changesets/${changesetId}/sfcc`),
  sendToSfcc: (changesetId: string, environmentId: string) => call<SfccSendState["publications"][number]>("POST", `/changesets/${changesetId}/sfcc`, { environmentId }),
  driftOverview: () => call<DriftOverview[]>("GET", "/drift"),
  driftReport: (environmentId: string) => call<DriftReport | null>("GET", `/drift/${environmentId}`),
  driftSchedule: () => call<DriftSchedule>("GET", "/drift/schedule"),
  setDriftSchedule: (s: { enabled: boolean; at: string }) => call<DriftSchedule>("PUT", "/drift/schedule", s),
  runDrift: (environmentId: string) => call<DriftReport>("POST", `/drift/${environmentId}/run`),
  adoptDrift: (reportId: string, picks: { siteId: string; definitionId: string }[]) => call<{ changesetId: string; items: number }>("POST", `/drift/reports/${reportId}/adopt`, { picks }),
  ssoSettings: () => call<SsoSettings>("GET", "/admin/sso"),
  saveSsoSettings: (b: SsoSettingsInput) => call<SsoSettings>("PUT", "/admin/sso", b),
  ssoRoleMapping: () => call<SsoRoleMapping>("GET", "/admin/sso/roles"),
  saveSsoRoleMapping: (b: SsoRoleMapping) => call<SsoRoleMapping>("PUT", "/admin/sso/roles", b),
  testSsoIssuer: (issuer: string) => call<{ ok: boolean; issuer?: string; error?: string }>("POST", "/admin/sso/test", { issuer }),
  /** Empties sfcc-arcana (admin only); the server expects this exact phrase once the person has typed it in their language. */
  resetAllData: () => call<{ ok: true; backupId: string; sites: number; definitions: number; values: number; changesets: number }>("POST", "/sites/reset", { confirm: "delete all data" }),
  deleteSite: (id: string, confirm: string) => call<{ ok: true; backupId: string; values: number; pendingItems: number }>("DELETE", `/sites/${id}`, { confirm }),
  importFile: async (file: File, dryRun: boolean, site?: string, opts: { baseline?: boolean; secrets?: string[] } = {}): Promise<ImportReport> => {
    const q = new URLSearchParams({ dryRun: String(dryRun), name: file.name });
    if (site) q.set("site", site);
    if (opts.baseline) q.set("baseline", "true");
    if (opts.secrets?.length) q.set("secrets", opts.secrets.join(","));
    const isZip = /\.zip$/i.test(file.name);
    const res = await fetch(`/api/import?${q}`, {
      method: "POST", credentials: "same-origin",
      headers: { "Content-Type": isZip ? "application/zip" : "application/xml" }, body: file,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(res.status, (data as { message?: string }).message ?? res.statusText);
    return data as ImportReport;
  },
  backups: () => call<Snapshot[]>("GET", "/backups"),
  backupNow: () => call<Snapshot>("POST", "/backups"),
  backupSchedule: () => call<BackupSchedule>("GET", "/backups/schedule"),
  setBackupSchedule: (s: { everyHours: number; at: string | null; keep: number }) => call<BackupSchedule>("PUT", "/backups/schedule", s),
  deleteBackup: (id: string) => call<{ ok: boolean }>("DELETE", `/backups/${id}`),
  restoreBackup: (id: string, body: RestoreRequest) => call<RestorePlan>("POST", `/backups/${id}/restore`, body),
  pointInTime: (body: RestoreRequest & { at: string }) => call<RestorePlan>("POST", "/restore/point-in-time", body),
  revertChangeset: (id: string, dryRun: boolean) => call<RestorePlan & { overwritten: OverwrittenValue[] }>("POST", `/restore/changeset/${id}`, { dryRun }),
  revertOverwrites: (id: string) => call<OverwrittenValue[]>("GET", `/restore/changeset/${id}/overwrites`),
  setChangesetDetails: (id: string, details: { title: string; description: string | null }) => call<Changeset>("PUT", `/changesets/${id}/details`, details),
  changesetActivity: (id: string) => call<{ action: string; actor: string | null; createdAt: string; comment?: string; at?: string; releaseTag?: string; error?: string }[]>("GET", `/changesets/${id}/activity`),
  valuesBefore: (id: string) => call<{ siteId: string; definitionId: string; instanceType: InstanceType; locale: string; value: unknown; secret: boolean }[]>("GET", `/restore/changeset/${id}/before`),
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
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}