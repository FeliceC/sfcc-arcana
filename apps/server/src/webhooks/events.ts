/**
 * What outgoing webhooks can subscribe to: activity recorded in the audit log, by its action, with the detail fields
 * that are safe to send. Anything not listed here (logins, tokens, settings) never leaves sfcc-arcana.
 */
export const WEBHOOK_EVENTS = {
  "changeset.created": { group: "changesets", fields: ["title", "via"] },
  "changeset.item_set": { group: "changesets", fields: ["siteId", "definitionId", "instanceType", "locale"] },
  "changeset.items_set": { group: "changesets", fields: ["items", "via", "values"] },
  "changeset.items_imported": { group: "changesets", fields: ["items"] },
  "changeset.items_removed": { group: "changesets", fields: ["items"] },
  "changeset.submitted": { group: "changesets", fields: ["via", "status"] },
  "changeset.approved": { group: "changesets", fields: ["comment"] },
  "changeset.rejected": { group: "changesets", fields: ["comment"] },
  "changeset.discarded": { group: "changesets", fields: [] },
  "changeset.suggested": { group: "changesets", fields: ["suggestionId", "siteId", "definitionId", "instanceType", "hasValue"] },
  "changeset.suggestion_applied": { group: "changesets", fields: ["suggestionId", "siteId", "definitionId", "instanceType", "hasValue"] },
  "changeset.suggestion_dismissed": { group: "changesets", fields: ["suggestionId", "siteId", "definitionId", "instanceType", "hasValue"] },
  "changeset.scheduled": { group: "changesets", fields: ["at", "environmentIds"] },
  "changeset.waiting_for_release": { group: "changesets", fields: ["releaseTag", "environmentId"] },
  "changeset.unscheduled": { group: "changesets", fields: [] },
  "changeset.published": { group: "changesets", fields: [] },
  "changeset.scheduled_published": { group: "changesets", fields: ["releaseTag"] },
  "changeset.scheduled_failed": { group: "changesets", fields: ["error", "pushes"] },
  "changeset.rolled_back": { group: "changesets", fields: ["revertChangesetId"] },
  "changeset.expired": { group: "changesets", fields: ["revertChangesetId", "error"] },
  "changeset.revert_created": { group: "changesets", fields: ["revertsChangesetId", "changes", "cleared", "overwritten"] },
  "changeset.pushed": { group: "sfcc", fields: ["environmentId", "publicationId", "groups", "failed", "skippedLocalized"] },
  "changeset.push_failed": { group: "sfcc", fields: ["environmentId", "error"] },
  "drift.checked": { group: "sfcc", fields: ["reportId", "instanceType", "reads", "failedReads", "differences"] },
  "drift.detected": { group: "sfcc", fields: ["environmentId", "environment", "reportId", "trigger", "differences", "counts"] },
  "import.analyzed": { group: "import", fields: ["file", "sites", "values", "changes", "unchanged", "unknown", "invalid", "via"] },
  "import.xml": { group: "import", fields: ["file", "sitesNew", "definitionsNew", "changes", "baselined", "unchanged", "unknown", "invalid", "via"] },
  "import.baseline": { group: "import", fields: ["values", "sites", "file"] },
  "restore.changeset_created": { group: "backups", fields: ["backupId", "changes", "cleared"] },
  "backup.created": { group: "backups", fields: ["trigger", "bytes"] },
  "backup.restored": { group: "backups", fields: ["counts"] },
  "backup.deleted": { group: "backups", fields: ["trigger"] },
  "site.created": { group: "admin", fields: ["sfccSiteId", "via"] },
  "site.deleted": { group: "admin", fields: ["sfccSiteId", "name", "backupId"] },
  "policies.replaced": { group: "admin", fields: [] },
  "role.created": { group: "admin", fields: ["name"] },
  "role.updated": { group: "admin", fields: ["name"] },
  "role.deleted": { group: "admin", fields: ["name"] },
  "environment.created": { group: "admin", fields: ["name"] },
  "environment.updated": { group: "admin", fields: ["name"] },
  "environment.deleted": { group: "admin", fields: ["name"] },
  "secret.revealed": { group: "admin", fields: ["siteId", "definitionId", "instanceType"] },
  "data.reset": { group: "admin", fields: [] },
  "webhook.inbound_called": { group: "admin", fields: ["name", "action", "ok"] },
  "webhook.test": { group: "admin", fields: [] },
} as const satisfies Record<string, { group: string; fields: readonly string[] }>;

export type WebhookEvent = keyof typeof WEBHOOK_EVENTS;
export const isWebhookEvent = (action: string): action is WebhookEvent => Object.hasOwn(WEBHOOK_EVENTS, action);

/** Events whose audit target is a changeset id: their payload also carries the changeset's title, size and link. */
export const isChangesetEvent = (event: string) => event.startsWith("changeset.") || event === "restore.changeset_created";

/** The changeset's page in the app, when ARCANA_PUBLIC_URL says where the app is served. */
export function changesetUrl(changesetId: string): string | null {
  const publicUrl = (process.env.ARCANA_PUBLIC_URL ?? "").trim().replace(/\/+$/, "");
  return publicUrl ? `${publicUrl}/#/changesets/${changesetId}` : null;
}

export interface WebhookPayload {
  id: string;
  event: WebhookEvent;
  occurredAt: string;
  actor: { id: string; name: string } | null;
  target: string | null;
  data: Record<string, unknown>;
}

/** Only the listed fields, and long text cut short: a payload is a notification, not a copy of the data. */
export function payloadData(event: WebhookEvent, details: Record<string, unknown> | undefined): Record<string, unknown> {
  const data: Record<string, unknown> = {};
  for (const field of WEBHOOK_EVENTS[event].fields) {
    let value = details?.[field];
    if (value === undefined) continue;
    data[field] = typeof value === "string" && value.length > 500 ? `${value.slice(0, 500)}…` : value;
  }
  return data;
}
