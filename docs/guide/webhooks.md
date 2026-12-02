# Webhooks

**Administration → Webhooks** connects sfcc-arcana to other systems, for example an n8n workflow. Only admins manage
webhooks.

## Outgoing

When something happens in sfcc-arcana, every outgoing webhook subscribed to that event receives a POST.

| Group | Events |
| --- | --- |
| Changesets | `changeset.created`, `changeset.item_set`, `changeset.items_set`, `changeset.items_imported`, `changeset.items_removed`, `changeset.submitted`, `changeset.approved`, `changeset.rejected`, `changeset.discarded`, `changeset.suggested`, `changeset.suggestion_applied`, `changeset.suggestion_dismissed`, `changeset.scheduled`, `changeset.waiting_for_release`, `changeset.unscheduled`, `changeset.published`, `changeset.scheduled_published`, `changeset.scheduled_failed`, `changeset.expired`, `changeset.revert_created`, `changeset.rolled_back` |
| SFCC | `changeset.pushed`, `changeset.push_failed`, `drift.checked`, `drift.detected` (differences found: connection and counts, never values) |
| Import | `import.analyzed` (an analysis someone asked for), `import.xml` (an import), `import.baseline` |
| Backups | `backup.created`, `backup.restored`, `backup.deleted`, `restore.changeset_created` |
| Administration | sites, roles, connections, approval rules, revealed secrets, reset, incoming webhook calls |

Logins, tokens and settings never leave sfcc-arcana. The events come from the activity log: a delivery is queued in the
same transaction as the activity, so nothing is announced that did not happen.

### What arrives

```json
{
  "id": "4c6f…",            // the event: the same for every webhook that receives it
  "event": "changeset.approved",
  "occurredAt": "2026-11-30T10:12:03.000Z",
  "actor": { "id": "…", "name": "Mario Rossi" },
  "target": "…",            // usually the changeset id
  "data": { "comment": "ok for Monday" }
}
```

`data` carries only the fields listed for that event: ids, counts, titles, comments. Values are never sent; read them
with an incoming webhook or the MCP server if a workflow needs them. Changes proposed through an incoming webhook carry
`via: "webhook:<name>"`, so a workflow can ignore its own changes and avoid loops.

Changeset events also carry `data.changeset`: its `title`, the number of `values` in it and the `url` of its page,
built from `ARCANA_PUBLIC_URL` (null when that is not set).

### Slack, Teams and Google Chat

Pick a **format** to post a ready-made English message, such as "Ada submitted *Promo winter* for review (12 values)"
with a link to the changeset, straight into a channel. The webhook page shows a preview.

| Format | Webhook URL from | Body |
| --- | --- | --- |
| Generic | your system (n8n, CI…) | the JSON above |
| Slack | an incoming webhook of a Slack app | `{ text, blocks }` |
| Teams | the Workflows app, trigger **When a Teams webhook request is received** (the old Office 365 connectors were retired in May 2026) | an Adaptive Card |
| Google Chat | a space's **Apps & integrations → Webhooks** | `{ text }` |

The signature headers are sent with every format; chats ignore them. A webhook posts to a channel, not to a person.
Google Chat takes about one message a second per space: a burst of events can fail and be retried.

Headers: `X-Arcana-Event`, `X-Arcana-Event-Id`, `X-Arcana-Delivery`, `X-Arcana-Timestamp` and `X-Arcana-Signature`,
plus the extra headers you set (for example `Authorization`), which are stored encrypted and never shown again.

### Checking the signature

`X-Arcana-Signature` is `v1=` followed by the hex HMAC-SHA256 of `<timestamp>.<body>` with the webhook's signing secret,
shown once when the webhook is created or its secret renewed. In an n8n Code node:

```js
const crypto = require("crypto");
const { headers, body } = $input.first().json;
const expected = "v1=" + crypto.createHmac("sha256", $env.ARCANA_SECRET)
  .update(headers["x-arcana-timestamp"] + "." + JSON.stringify(body)).digest("hex");
if (expected !== headers["x-arcana-signature"]) throw new Error("Not from sfcc-arcana");
```

(Check against the raw body when your tool gives it to you: re-serialising JSON can change it.) Refuse timestamps
older than a few minutes to stop replays.

### Retries

A delivery that does not get a 2xx answer within 10 seconds is retried 10 times, with pauses from 30 seconds doubling
up to 6 hours (a little over four hours in all). After 20 failed attempts in a row the webhook turns itself off; turning
it back on clears the count. Every delivery is in the webhook's log for 30 days, and can be sent again from there.
Because of retries, the same event can arrive twice: skip an `id` you have already handled.

### Internal networks

Webhooks never reach internal addresses (localhost, 10.x, 172.16–31.x, 192.168.x, 169.254.x such as cloud metadata,
IPv6 local ranges) unless they are listed under **Allowed internal networks**: a host name, an address or a network such
as `10.0.4.0/24`. The address is checked when the connection opens, after DNS, and redirects are not followed. If your
n8n runs on your own network, add it there.

## Incoming

An incoming webhook is a secret URL, `https://<sfcc-arcana>/api/hooks/arh_…`, bound to one action. It runs as the admin
who created it, with the permissions they have at the time of the call, and never beyond proposing: no incoming webhook
can approve, publish or send to SFCC on its own. The one exception is `release.deployed`, and it is only a signal: it
publishes and sends the changesets someone with publish permission set to wait for that release, as that person and with
the same checks as a scheduled publication. The authorization was given in advance; the webhook only says when. The URL
is shown once; only a hash of it is stored.

| Action | Body | Does |
| --- | --- | --- |
| `list_sites`, `search_preferences`, `get_values`, `value_history`, `list_changesets`, `get_changeset`, `get_drift` | JSON, the same fields as the MCP tools | Reads |
| `create_changeset`, `set_values`, `submit_changeset` | JSON | Proposes changes for review (secrets cannot be set) |
| `import.analyze` | the export zip or XML (`?site=` for one XML) | Answers with the import report, writes nothing |
| `import.to_changeset` | the export zip or XML | Takes a backup and imports into a draft changeset; refused if it would create sites or definitions |
| `drift.check` | `{ "environmentId": "…" }` | Compares an SFCC connection, at most every 5 minutes |
| `backup.create` | none | Takes a backup, at most every 10 minutes |
| `release.deployed` | `{ "tag": "v24.3.0", "environment": "Staging" }` | Publishes, in approval order, the changesets waiting for that tag on the SFCC connection with that name, and sends them there |

Example, from n8n's HTTP Request node or a shell:

```bash
curl -X POST https://arcana.example.com/api/hooks/arh_… \
  -H 'content-type: application/json' \
  -d '{"site":"RefArch","attributeIds":["enableChat"],"instanceType":"staging"}'
```

A release pipeline, once a tag is deployed:

```bash
curl -X POST https://arcana.example.com/api/hooks/arh_… \
  -H 'content-type: application/json' \
  -d '{"tag":"v24.3.0","environment":"Staging"}'
```

Careful with loops: an outgoing webhook subscribed to `webhook.inbound_called` that triggers a workflow calling the
same incoming webhook would run forever; filter on `data.name`. The URL ends up in the access logs of any proxy in
front of sfcc-arcana: treat those logs as sensitive, or rotate the webhook (delete and recreate) if one leaks.

A wrong, turned-off or deleted URL answers 404. Each webhook accepts at most 30 calls a minute. Every call is in the
activity log (`webhook.inbound_called`), and outgoing webhooks can subscribe to it.
