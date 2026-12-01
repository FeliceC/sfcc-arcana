import {
  pgTable, pgEnum, text, integer, boolean, timestamp, jsonb, uuid, uniqueIndex, index, type AnyPgColumn,
} from "drizzle-orm/pg-core";

export const instanceType = pgEnum("instance_type", ["sandbox", "development", "staging", "production"]);
export const changesetStatus = pgEnum("changeset_status", [
  "draft", "in_review", "approved", "rejected", "published", "rolled_back",
]);
export const publicationChannel = pgEnum("publication_channel", ["xml_ci", "direct"]);
export const snapshotTrigger = pgEnum("snapshot_trigger", ["scheduled", "manual", "pre_publish", "import", "pre_delete", "pre_restore"]);
export const permissionAction = pgEnum("permission_action", [
  "read", "edit", "approve", "publish", "reveal_secret", "backup", "restore", "admin", "manage_sites",
]);

const id = () => uuid("id").primaryKey().defaultRandom();
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

// ---------- identity & permissions ----------

export const users = pgTable("users", {
  id: id(),
  email: text("email").notNull().unique(),
  displayName: text("display_name").notNull(),
  passwordHash: text("password_hash"), // null for OIDC-only users
  oidcSubject: text("oidc_subject").unique(),
  disabled: boolean("disabled").notNull().default(false),
  /** Encrypted TOTP secret: pending while totpEnabledAt is null, in use once it is set. */
  totpSecretId: uuid("totp_secret_id").references(() => secretBlobs.id),
  totpEnabledAt: timestamp("totp_enabled_at", { withTimezone: true }),
  /** Time step of the last accepted code: a code is accepted only for a later step, so it can't be replayed. */
  totpLastCounter: integer("totp_last_counter"),
  createdAt: createdAt(),
});

export const roles = pgTable("roles", {
  id: id(),
  name: text("name").notNull().unique(),
  description: text("description"),
});

export const userRoles = pgTable("user_roles", {
  userId: uuid("user_id").notNull().references(() => users.id),
  roleId: uuid("role_id").notNull().references(() => roles.id),
  /** Given at sign-in from the provider's groups, and taken away the same way; roles given by an admin are never touched. */
  fromProvider: boolean("from_provider").notNull().default(false),
}, (t) => [uniqueIndex("user_roles_uq").on(t.userId, t.roleId)]);

/** A grant is scoped: null columns mean "any". */
export const grants = pgTable("grants", {
  id: id(),
  roleId: uuid("role_id").notNull().references(() => roles.id),
  action: permissionAction("action").notNull(),
  siteId: uuid("site_id").references(() => sites.id),
  groupId: text("group_id"),
  instanceType: instanceType("instance_type"),
});

// ---------- SFCC topology ----------

export const secretBlobs = pgTable("secret_blobs", {
  id: id(),
  algo: text("algo").notNull(),
  keyVersion: integer("key_version").notNull(),
  nonce: text("nonce").notNull(),
  ciphertext: text("ciphertext").notNull(),
  createdAt: createdAt(),
});

export const environments = pgTable("environments", {
  id: id(),
  name: text("name").notNull().unique(),
  kind: instanceType("kind").notNull(),
  /** B2C Commerce API (SCAPI): the realm's short code and the instance's organization ID (f_ecom_{realm}_{instance}). */
  shortCode: text("short_code").notNull(),
  organizationId: text("organization_id").notNull(),
  clientId: text("client_id"),
  /** Encrypted client secret. The client id is not secret and stays in clear. */
  credentialsSecretId: uuid("credentials_secret_id").references(() => secretBlobs.id),
  lastTestAt: timestamp("last_test_at", { withTimezone: true }),
  lastTestOk: boolean("last_test_ok"),
  lastTestMessage: text("last_test_message"),
  /** Production is never written directly: values reach it via replication from staging. */
  writable: boolean("writable").notNull().default(false),
});

export const sites = pgTable("sites", {
  id: id(),
  sfccSiteId: text("sfcc_site_id").notNull().unique(),
  name: text("name").notNull(),
});

/** Imported from the cartridge metadata; the tool never edits definitions. */
export const preferenceDefinitions = pgTable("preference_definitions", {
  id: id(),
  attributeId: text("attribute_id").notNull(),
  groupId: text("group_id").notNull(),
  valueType: text("value_type").notNull(),
  localizable: boolean("localizable").notNull().default(false),
  enumValues: jsonb("enum_values"),
  isSecret: boolean("is_secret").notNull().default(false),
  /** From the metadata: what Business Manager shows and what the preference is for; refreshed at every import. */
  displayName: text("display_name"),
  description: text("description"),
  sourceHash: text("source_hash").notNull(),
}, (t) => [uniqueIndex("pref_def_uq").on(t.attributeId)]);

// ---------- values & history ----------

/** One SFCC connection a scheduled send failed on, by name: the stored error never holds values. */
export interface PushError { environment: string; error: string }

export const changesets = pgTable("changesets", {
  id: id(),
  title: text("title").notNull(),
  /** The author's intent, for reviewers and the record; not part of what is approved. */
  description: text("description"),
  authorId: uuid("author_id").notNull().references(() => users.id),
  status: changesetStatus("status").notNull().default("draft"),
  /** Hash of the changeset contents; approvals bind to it and lapse when it changes. */
  contentHash: text("content_hash"),
  /** Scheduled publication (UTC). Only approved changesets can be scheduled. */
  scheduledAt: timestamp("scheduled_at", { withTimezone: true }),
  scheduledBy: uuid("scheduled_by").references(() => users.id),
  scheduleError: text("schedule_error"),
  /** SFCC connections a scheduled publication is then sent to, as the person who scheduled it. */
  pushEnvironmentIds: uuid("push_environment_ids").array().notNull().default([]),
  /** The connections the last scheduled send failed on, and why. */
  pushErrors: jsonb("push_errors").$type<PushError[]>(),
  /** Publishes when this release tag is deployed to its one push connection, instead of at a time. */
  releaseTag: text("release_tag"),
  /** Set when an assistant (an MCP client or the built-in assistant) created it, e.g. "mcp:Claude Code". */
  proposedVia: text("proposed_via"),
  /** The published changeset this one undoes; publishing this one marks that one rolled back. */
  revertsChangesetId: uuid("reverts_changeset_id").references((): AnyPgColumn => changesets.id),
  /** Once published, a revert draft is created at this time. Part of the content hash, so reviewers approve it. */
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  /** When the scheduler acted on the expiry, whether or not it could create the revert. */
  expiryHandledAt: timestamp("expiry_handled_at", { withTimezone: true }),
  createdAt: createdAt(),
});

/** Append-only: every change is a new row. The current value is the highest version per key. */
export const preferenceValueVersions = pgTable("preference_value_versions", {
  id: id(),
  siteId: uuid("site_id").notNull().references(() => sites.id),
  definitionId: uuid("definition_id").notNull().references(() => preferenceDefinitions.id),
  instanceType: instanceType("instance_type").notNull(),
  locale: text("locale").notNull().default(""), // "" = not localized
  version: integer("version").notNull(),
  valuePlain: jsonb("value_plain"),
  valueSecretId: uuid("value_secret_id").references(() => secretBlobs.id),
  changesetId: uuid("changeset_id").references(() => changesets.id),
  createdBy: uuid("created_by").notNull().references(() => users.id),
  reason: text("reason"),
  createdAt: createdAt(),
}, (t) => [
  uniqueIndex("pvv_key_version_uq").on(t.siteId, t.definitionId, t.instanceType, t.locale, t.version),
]);

export const approvalPolicies = pgTable("approval_policies", {
  id: id(),
  siteId: uuid("site_id").references(() => sites.id),
  groupId: text("group_id"),
  instanceType: instanceType("instance_type"),
  requiredApprovals: integer("required_approvals").notNull().default(1),
  allowSelfApproval: boolean("allow_self_approval").notNull().default(false),
});

export const approvals = pgTable("approvals", {
  id: id(),
  changesetId: uuid("changeset_id").notNull().references(() => changesets.id),
  approverId: uuid("approver_id").notNull().references(() => users.id),
  decision: text("decision", { enum: ["approved", "rejected"] }).notNull(),
  contentHash: text("content_hash").notNull(),
  comment: text("comment"),
  createdAt: createdAt(),
});

// ---------- publication, backup, drift, audit ----------

export const snapshots = pgTable("snapshots", {
  id: id(),
  environmentId: uuid("environment_id").references(() => environments.id), // null = internal DB backup
  trigger: snapshotTrigger("trigger").notNull(),
  storageUri: text("storage_uri").notNull(),
  checksum: text("checksum").notNull(),
  createdBy: uuid("created_by").references(() => users.id), // null = scheduler
  createdAt: createdAt(),
});

/** Settings changed from the UI (e.g. the backup schedule). Environment variables only give the defaults. */
export const settings = pgTable("settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  updatedBy: uuid("updated_by").references(() => users.id),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const publications = pgTable("publications", {
  id: id(),
  changesetId: uuid("changeset_id").notNull().references(() => changesets.id),
  environmentId: uuid("environment_id").notNull().references(() => environments.id),
  channel: publicationChannel("channel").notNull(),
  status: text("status", { enum: ["pending", "running", "succeeded", "failed"] }).notNull(),
  preBackupId: uuid("pre_backup_id").references(() => snapshots.id),
  log: jsonb("log"),
  startedAt: timestamp("started_at", { withTimezone: true }),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
});

export const driftReports = pgTable("drift_reports", {
  id: id(),
  environmentId: uuid("environment_id").notNull().references(() => environments.id),
  runAt: createdAt(),
  items: jsonb("items").notNull(),
});

export const auditLog = pgTable("audit_log", {
  id: id(),
  actorId: uuid("actor_id").references(() => users.id),
  action: text("action").notNull(),
  target: text("target"),
  ip: text("ip"),
  details: jsonb("details"),
  createdAt: createdAt(),
}, (t) => [index("audit_created_idx").on(t.createdAt)]);

// ---------- added in step 2 ----------

/** Personal tokens for MCP clients. Only a SHA-256 of the token is stored; it acts as its owner, never beyond "propose". */
export const apiTokens = pgTable("api_tokens", {
  id: id(),
  userId: uuid("user_id").notNull().references(() => users.id),
  name: text("name").notNull(),
  tokenHash: text("token_hash").notNull().unique(),
  /** read: look only. propose: also create, fill and submit changesets. Approving and publishing are never possible. */
  level: text("level", { enum: ["read", "propose"] }).notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  createdAt: createdAt(),
});

/** Login sessions. Only a SHA-256 of the token is stored. */
export const sessions = pgTable("sessions", {
  id: id(),
  tokenHash: text("token_hash").notNull().unique(),
  userId: uuid("user_id").notNull().references(() => users.id),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: createdAt(),
});

/** One-time codes for when the authenticator is lost. Only a SHA-256 of each code is stored. */
export const recoveryCodes = pgTable("recovery_codes", {
  id: id(),
  userId: uuid("user_id").notNull().references(() => users.id),
  codeHash: text("code_hash").notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
  createdAt: createdAt(),
}, (t) => [index("recovery_codes_user_idx").on(t.userId)]);

/**
 * The step between a correct password and a two-factor code. Only a SHA-256 of the token is stored. A challenge that ran
 * out of attempts stays until it expires, so its wrong codes still count towards the user's limit.
 */
export const loginChallenges = pgTable("login_challenges", {
  id: id(),
  tokenHash: text("token_hash").notNull().unique(),
  userId: uuid("user_id").notNull().references(() => users.id),
  attempts: integer("attempts").notNull().default(0),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: createdAt(),
}, (t) => [index("login_challenges_user_idx").on(t.userId)]);

/**
 * Proposed values inside a changeset. They become preference_value_versions
 * only when the changeset is applied, so history contains approved values only.
 */
export const changesetItems = pgTable("changeset_items", {
  id: id(),
  changesetId: uuid("changeset_id").notNull().references(() => changesets.id),
  siteId: uuid("site_id").notNull().references(() => sites.id),
  definitionId: uuid("definition_id").notNull().references(() => preferenceDefinitions.id),
  instanceType: instanceType("instance_type").notNull(),
  locale: text("locale").notNull().default(""),
  valuePlain: jsonb("value_plain"),
  valueSecretId: uuid("value_secret_id").references(() => secretBlobs.id),
}, (t) => [
  uniqueIndex("cs_items_key_uq").on(t.changesetId, t.siteId, t.definitionId, t.instanceType, t.locale),
]);

/** What a review comment on one value can become. */
export const SuggestionStatus = { open: "open", applied: "applied", dismissed: "dismissed" } as const;
export type SuggestionStatus = (typeof SuggestionStatus)[keyof typeof SuggestionStatus];

/**
 * A reviewer's comment on one value of a changeset, optionally with a value to use instead. Keyed by the item's key,
 * not its id, because editing an item replaces its row. Never holds a secret value.
 */
export const changesetSuggestions = pgTable("changeset_suggestions", {
  id: id(),
  changesetId: uuid("changeset_id").notNull().references(() => changesets.id, { onDelete: "cascade" }),
  siteId: uuid("site_id").notNull().references(() => sites.id, { onDelete: "cascade" }),
  definitionId: uuid("definition_id").notNull().references(() => preferenceDefinitions.id, { onDelete: "cascade" }),
  instanceType: instanceType("instance_type").notNull(),
  locale: text("locale").notNull().default(""),
  comment: text("comment").notNull(),
  valuePlain: jsonb("value_plain"),
  hasValue: boolean("has_value").notNull().default(false),
  status: text("status", { enum: [SuggestionStatus.open, SuggestionStatus.applied, SuggestionStatus.dismissed] }).notNull().default(SuggestionStatus.open),
  authorId: uuid("author_id").notNull().references(() => users.id),
  createdAt: createdAt(),
  resolvedBy: uuid("resolved_by").references(() => users.id),
  resolvedAt: timestamp("resolved_at", { withTimezone: true }),
}, (t) => [index("changeset_suggestions_changeset_idx").on(t.changesetId)]);

// ---------- webhooks ----------

/** Outgoing: activity in sfcc-arcana is POSTed, signed, to a URL of the team's choice (n8n, Slack, CI…). */
export const webhookEndpoints = pgTable("webhook_endpoints", {
  id: id(),
  name: text("name").notNull(),
  url: text("url").notNull(),
  /** generic (the signed payload), slack, teams or google_chat (a ready-made message for that chat). */
  format: text("format").notNull().default("generic"),
  events: text("events").array().notNull(),
  enabled: boolean("enabled").notNull().default(true),
  signingSecretId: uuid("signing_secret_id").notNull().references(() => secretBlobs.id),
  headersSecretId: uuid("headers_secret_id").references(() => secretBlobs.id),
  consecutiveFailures: integer("consecutive_failures").notNull().default(0),
  disabledReason: text("disabled_reason"),
  createdBy: uuid("created_by").references(() => users.id),
  createdAt: createdAt(),
});

/** One event for one endpoint: written with the activity itself, sent afterwards, retried with growing pauses. */
export const webhookDeliveries = pgTable("webhook_deliveries", {
  id: id(),
  endpointId: uuid("endpoint_id").notNull().references(() => webhookEndpoints.id, { onDelete: "cascade" }),
  eventId: uuid("event_id").notNull(),
  event: text("event").notNull(),
  payload: jsonb("payload").notNull(),
  status: text("status").notNull().default("pending"),
  attempts: integer("attempts").notNull().default(0),
  nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
  lastStatusCode: integer("last_status_code"),
  lastError: text("last_error"),
  responseSnippet: text("response_snippet"),
  durationMs: integer("duration_ms"),
  createdAt: createdAt(),
  deliveredAt: timestamp("delivered_at", { withTimezone: true }),
}, (t) => [index("webhook_deliveries_due_idx").on(t.status, t.nextAttemptAt), index("webhook_deliveries_endpoint_idx").on(t.endpointId, t.createdAt)]);

/** Incoming: a secret URL that runs one action as the person who created it, never beyond proposing (a release signal publishes only what was set to wait for it). */
export const inboundWebhooks = pgTable("inbound_webhooks", {
  id: id(),
  name: text("name").notNull(),
  action: text("action").notNull(),
  tokenHash: text("token_hash").notNull().unique(),
  enabled: boolean("enabled").notNull().default(true),
  createdBy: uuid("created_by").notNull().references(() => users.id),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  createdAt: createdAt(),
});
