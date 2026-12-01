import type { WebhookEvent, WebhookPayload } from "./events";

export enum WebhookFormat { Generic = "generic", Slack = "slack", Teams = "teams", GoogleChat = "google_chat" }

/** Text as the person wrote it, or the same in bold: each chat renders and escapes it its own way. */
type Segment = string | { strong: string };

interface EventFacts { actor: string; changeset: Segment; values: string; data: Record<string, unknown> }

type Sentence = (facts: EventFacts) => Segment[];

const LINK_LABEL = "Open the changeset";

function counted(value: unknown, noun: string): string {
  const n = Array.isArray(value) ? value.length : typeof value === "number" ? value : null;
  if (n === null) return `some ${noun}s`;
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

const text = (value: unknown) => (typeof value === "string" || typeof value === "number" ? String(value) : "");

const SENTENCES: Record<WebhookEvent, Sentence> & Partial<Record<string, Sentence>> = {
  "changeset.created": ({ actor, changeset }) => [`${actor} created `, changeset],
  "changeset.item_set": ({ actor, changeset, values }) => [`${actor} changed a value in `, changeset, values],
  "changeset.items_set": ({ actor, changeset, data }) => [`${actor} set ${counted(data.items, "value")} in `, changeset],
  "changeset.items_imported": ({ actor, changeset, data }) => [`${actor} imported ${counted(data.items, "value")} into `, changeset],
  "changeset.items_removed": ({ actor, changeset, data }) => [`${actor} removed ${counted(data.items, "value")} from `, changeset],
  "changeset.submitted": ({ actor, changeset, values, data }) => data.status === "approved"
    ? [`${actor} submitted `, changeset, `, approved right away as it needs no review${values}`]
    : [`${actor} submitted `, changeset, ` for review${values}`],
  "changeset.approved": ({ actor, changeset, values }) => [`${actor} approved `, changeset, values],
  "changeset.rejected": ({ actor, changeset, values }) => [`${actor} rejected `, changeset, values],
  "changeset.discarded": ({ actor, changeset }) => [`${actor} discarded `, changeset],
  "changeset.suggested": ({ actor, changeset }) => [`${actor} suggested a change to `, changeset],
  "changeset.suggestion_applied": ({ actor, changeset }) => [`${actor} applied a suggestion to `, changeset],
  "changeset.suggestion_dismissed": ({ actor, changeset }) => [`${actor} dismissed a suggestion on `, changeset],
  "changeset.scheduled": ({ actor, changeset, data }) => [`${actor} scheduled `, changeset, ` for ${text(data.at).replace("T", " ").slice(0, 16)} UTC`],
  "changeset.unscheduled": ({ actor, changeset }) => [`${actor} cancelled the scheduled publication of `, changeset],
  "changeset.published": ({ actor, changeset, values }) => [`${actor} published `, changeset, values],
  "changeset.waiting_for_release": ({ actor, changeset, data }) => [`${actor} set `, changeset, ` to publish on release ${text(data.releaseTag)}`],
  "changeset.scheduled_published": ({ changeset, values, data }) => data.releaseTag
    ? [changeset, ` was published on release ${text(data.releaseTag)}${values}`]
    : [changeset, ` was published as scheduled${values}`],
  "changeset.scheduled_failed": ({ changeset }) => ["The scheduled publication of ", changeset, " failed"],
  "changeset.rolled_back": ({ actor, changeset }) => [`${actor} rolled back `, changeset, " by publishing its revert"],
  "changeset.expired": ({ changeset, data }) => data.revertChangesetId
    ? [changeset, " expired: a draft that reverts it was created, for its author to submit"]
    : [changeset, ` expired, but no revert draft was created: ${text(data.error)}`],
  "changeset.revert_created": ({ actor, changeset, values }) => [`${actor} created `, changeset, ` to undo a published changeset${values}`],
  "changeset.pushed": ({ actor, changeset, values }) => [`${actor} sent `, changeset, ` to SFCC${values}`],
  "changeset.push_failed": ({ actor, changeset }) => [`${actor} could not send `, changeset, " to SFCC"],
  "drift.checked": ({ data }) => [`Drift check on ${text(data.instanceType) || "SFCC"}: ${counted(data.differences, "difference")}`],
  "drift.detected": ({ data }) => [`SFCC differs from sfcc-arcana on ${text(data.environment) || "a connection"}: ${counted(data.differences, "difference")}`],
  "import.analyzed": ({ actor, data }) => [`${actor} analysed ${text(data.file) || "an import file"}: ${counted(data.changes, "change")}`],
  "import.xml": ({ actor, data }) => [`${actor} imported ${text(data.file) || "a file"}: ${counted(data.changes, "change")}`],
  "import.baseline": ({ actor, data }) => [`${actor} took ${counted(data.values, "value")} from ${text(data.file) || "an import"} as the baseline`],
  "restore.changeset_created": ({ actor, changeset, values }) => [`${actor} created `, changeset, ` from a backup${values}`],
  "backup.created": ({ actor }) => [`${actor} created a backup`],
  "backup.restored": ({ actor }) => [`${actor} restored a backup`],
  "backup.deleted": ({ actor }) => [`${actor} deleted a backup`],
  "site.created": ({ actor, data }) => [`${actor} added the site ${text(data.sfccSiteId)}`],
  "site.deleted": ({ actor, data }) => [`${actor} deleted the site ${text(data.sfccSiteId)}`],
  "policies.replaced": ({ actor }) => [`${actor} changed the approval policies`],
  "role.created": ({ actor, data }) => [`${actor} created the role ${text(data.name)}`],
  "role.updated": ({ actor, data }) => [`${actor} changed the role ${text(data.name)}`],
  "role.deleted": ({ actor, data }) => [`${actor} deleted the role ${text(data.name)}`],
  "environment.created": ({ actor, data }) => [`${actor} added the SFCC connection ${text(data.name)}`],
  "environment.updated": ({ actor, data }) => [`${actor} changed the SFCC connection ${text(data.name)}`],
  "environment.deleted": ({ actor, data }) => [`${actor} removed the SFCC connection ${text(data.name)}`],
  "secret.revealed": ({ actor }) => [`${actor} revealed a secret value`],
  "data.reset": ({ actor }) => [`${actor} reset all data`],
  "webhook.inbound_called": ({ data }) => [`The incoming webhook ${text(data.name)} ${data.ok === false ? "failed to run" : "ran"} ${text(data.action)}`],
  "webhook.test": ({ data }) => [`Test message from sfcc-arcana for the webhook ${text(data.endpoint)}`],
};

/** The sentence for an event, e.g. "Ada submitted *Promo winter* for review (12 values)", and the changeset's link. */
function describeEvent(payload: WebhookPayload): { segments: Segment[]; url: string | null } {
  const changeset = payload.data.changeset as { title: string | null; values: number | null; url: string | null } | undefined;
  const facts: EventFacts = {
    actor: payload.actor?.name ?? "sfcc-arcana",
    changeset: changeset?.title ? { strong: changeset.title } : "a changeset",
    values: typeof changeset?.values === "number" ? ` (${counted(changeset.values, "value")})` : "",
    data: payload.data,
  };
  const sentence = SENTENCES[payload.event] ?? (({ actor }: EventFacts) => [`${actor}: ${payload.event}`]);
  return { segments: sentence(facts), url: changeset?.url ?? null };
}

const slackEscape = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
// Google Chat documents no escaping: look-alike angle brackets keep a title from turning into a link or a mention.
const chatEscape = (value: string) => value.replace(/</g, "‹").replace(/>/g, "›");
const markup = (segments: Segment[], escape: (value: string) => string) =>
  segments.map((s) => (typeof s === "string" ? escape(s) : `*${escape(s.strong)}*`)).join("");

/** The plain sentence, for previews. */
export const eventSentence = (payload: WebhookPayload) => describeEvent(payload).segments.map((s) => (typeof s === "string" ? s : s.strong)).join("");

/**
 * The request body for an endpoint's format. Generic is the payload itself; Slack and Google Chat get their incoming
 * webhook message, Teams an Adaptive Card for a Workflows "When a Teams webhook request is received" trigger.
 */
export function webhookBody(format: string, payload: WebhookPayload): string {
  if (format !== WebhookFormat.Slack && format !== WebhookFormat.GoogleChat && format !== WebhookFormat.Teams) return JSON.stringify(payload);
  const { segments, url } = describeEvent(payload);
  if (format === WebhookFormat.Slack) {
    const sentence = markup(segments, slackEscape);
    return JSON.stringify({
      text: sentence,
      blocks: [
        { type: "section", text: { type: "mrkdwn", text: sentence } },
        ...(url ? [{ type: "context", elements: [{ type: "mrkdwn", text: `<${url}|${LINK_LABEL}>` }] }] : []),
      ],
    });
  }
  if (format === WebhookFormat.GoogleChat) return JSON.stringify({ text: markup(segments, chatEscape) + (url ? `\n<${url}|${LINK_LABEL}>` : "") });
  // Text runs are shown as written, without markdown, so a title can't inject formatting or links into the card.
  return JSON.stringify({
    type: "message",
    attachments: [{
      contentType: "application/vnd.microsoft.card.adaptive",
      contentUrl: null,
      content: {
        $schema: "http://adaptivecards.io/schemas/adaptive-card.json", type: "AdaptiveCard", version: "1.2",
        body: [{ type: "RichTextBlock", inlines: segments.map((s) => (typeof s === "string" ? { type: "TextRun", text: s } : { type: "TextRun", text: s.strong, weight: "Bolder" })) }],
        ...(url ? { actions: [{ type: "Action.OpenUrl", title: LINK_LABEL, url }] } : {}),
      },
    }],
  });
}
