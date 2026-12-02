# Changesets and approvals

Nobody changes a value directly. Edits go into a **changeset**, the changeset is reviewed, and only an approved changeset
can be published.

## Life of a changeset

```mermaid
stateDiagram-v2
  [*] --> draft: first edit
  draft --> draft: more edits
  draft --> in_review: submit (rules ask for ≥ 1 approval)
  draft --> approved: submit (rules ask for 0)
  in_review --> approved: enough approvals on the same contents
  in_review --> rejected: a reviewer rejects
  rejected --> in_review: author fixes and resubmits
  in_review --> draft: author edits again
  approved --> draft: author edits again (approvals lapse)
  approved --> published: publish now
  approved --> published: scheduled time or release reached
  published --> rolled_back: its revert is published
  published --> [*]
  rolled_back --> [*]
```

- Only the **author** edits and submits their changeset.
- Any edit sends it back to **draft** and clears a schedule. Approvals are bound to a hash of the contents, so the old ones
  stop counting.
- Reviewing needs the `approve` permission on **every** item. Publishing needs `publish` on every item.

### Title, description and activity

The author gives a changeset a title and, if they want, a description: why these changes, what a reviewer should check.
Both can change until the changeset is published. They are not part of what reviewers approve, so changing them does not
send the changeset back to draft.

The changeset page lists its **activity**, oldest first: created, sent for review, approved or rejected with the
reviewer's comment, suggestions, scheduled, published, sent to SFCC, reverted, expired. It is read from the audit log;
edits to single values are left out, the table of changes shows them.

In the changeset list, **To review** shows the changesets in review written by someone else.

## From an edit to a published value

```mermaid
sequenceDiagram
  autonumber
  actor E as Editor
  actor R as Reviewer
  participant App as sfcc-arcana
  participant DB as Postgres
  E->>App: edit a cell (Preferences)
  App->>DB: draft changeset item (secret → encrypted blob)
  E->>App: submit
  App->>App: match approval rules → required approvals, author allowed?
  App->>DB: status in_review, content hash
  App-->>R: live notice, "to review" badge
  R->>App: approve
  App->>DB: approval bound to the content hash
  App->>App: enough distinct approvers on this hash?
  App->>DB: status approved
  E->>App: publish (or schedule)
  App->>DB: backup (pre_publish)
  App->>DB: one new version per item, status published
  opt send to SFCC
    E->>App: On SFCC → Send to a connection
    App->>App: per group: read, write, read back
  end
```

Publishing **makes the values current inside sfcc-arcana** (history, export, matrix). They reach SFCC when the published
changeset is sent through a direct connection, by hand or as part of a scheduled or release publication, or exported as
XML for your CI: see [Environments](environments.md).

### Values are checked against their type

Every value that enters a changeset is checked against its preference's type, whichever way it comes: the editor, the
API, an assistant (MCP), an import or an incoming webhook, a time machine or backup restore, a drift take-over, or a
suggestion. A value that doesn't fit is refused with a message that names the preference and the type it expects, such
as `abandonedCartInactivityTime expects an integer`; a batch with one wrong value is refused whole, and nothing is saved.

| Type | Accepted |
| --- | --- |
| string, text, html, email, image, password, date, datetime | text |
| int | a whole number |
| double, quantity | a number |
| money | a number, or its text |
| boolean | `true` or `false` |
| enum-of-string, enum-of-int | one of the values the metadata lists (empty leaves it unset) |
| set-of-string, set-of-int, set-of-double | a list of text, whole numbers, numbers (numbers may be given as text) |

An empty value (`null`) always passes: it clears the value. A type sfcc-arcana doesn't know is not checked, so a new SFCC
type never blocks you. In an import, a value that doesn't fit is listed among the invalid values and left out.

### JSON values

A text preference whose value is valid JSON opens in a JSON editor: indented, checked as you type ("line 3, column 3: a
comma is expected"), and not added to the draft while it is broken. **Format** re-indents it.

Saving changes whitespace only where you changed something: a value that was on one line goes back on one line, numbers
and escapes stay as written (`1.50` is not turned into `1.5`), and a save with no real change stores the original text.
So the editor never creates a whitespace-only difference with SFCC. A value that only *looks* like JSON (starts with `{`
but is not valid) keeps the plain text field and is never blocked.

In the review of a changeset and in the import preview, JSON values are shown indented, with the lines that differ marked
on each side.

## Suggestions

While a changeset is **in review**, a reviewer can leave a suggestion on one value: a comment, and optionally the value
they would use instead. Who can suggest: anyone with the `approve` permission on that value (its site, preference group
and instance type), and the author of the changeset, who can comment on their own values.

- **Apply**: only the author of the changeset, and only an open suggestion that carries a value. Applying is an ordinary
  edit: the value is replaced, the changeset goes back to **draft**, and earlier approvals lapse, so it has to be submitted
  and approved again.
- **Dismiss**: the author of the changeset or of the suggestion closes it without using it.
- **Secrets**: a secret takes comments only. No value can be suggested for it, so a secret never ends up in a suggestion.
- A suggestion stays tied to its value (site, preference, instance type, locale) even after the author edits it, and is
  deleted with the changeset.

Suggestions are recorded in the activity log (`changeset.suggested`, `changeset.suggestion_applied`,
`changeset.suggestion_dismissed`) and can be sent to [webhooks](webhooks.md), with ids only, never the value.

## Copying between environments

To bring production the values tested on staging, or to realign development with staging, open a site in
**Preferences** and choose **Copy between environments**. Pick the source and the target environment, the sites (the
current one by default) and, if you want, some preference groups (none chosen means all of them).

**See what changes** is a dry run: it counts the values that would be written, per site and per group, and creates nothing.
**Create the changeset** then opens a draft changeset, authored by you, with one item per value that differs. It is
reviewed, approved and published like any other.

- A value set on the source is written on the target when the target's value is different or empty.
- A value empty on the source but set on the target is left alone, unless you tick **Clear values missing in the
  source**: then it is cleared on the target.
- **Secrets are never copied.** They are listed as left out (count and preference), so a person sets them on the target
  by hand if needed.
- All locales are copied, not only the ones the matrix shows.
- You need the `read` permission on the source and `edit` on the target for **every** chosen site and group, otherwise
  the copy is refused: choose fewer groups. The button is hidden when you can't edit anything on the site.

The changeset's `changeset.created` entry in the activity log carries `via: copy:<from>-><to>`. The same is available as
`POST /api/changesets/copy-instance` with `{ siteIds, from, to, groupIds?, title?, clearMissing?, dryRun? }`.

## Approval rules

A rule says: *a changeset touching **this site**, **this preference group**, **this instance type** needs **N approvals**,
and the author may (or may not) be one of them.* An empty field means "any".

```mermaid
flowchart TD
  A[Changeset items] --> B[For each item: site × group × instance]
  B --> C{Rules that match<br/>any item}
  C -- none --> D[Default:<br/>ARCANA_DEFAULT_REQUIRED_APPROVALS, author excluded]
  C -- one or more --> E[Strictest wins:<br/>highest N,<br/>author allowed only if every matching rule allows it]
  E --> F{N = 0?}
  F -- yes --> G[Submit goes straight to approved]
  F -- no --> H[In review until N distinct approvers]
```

In the UI (**Approval rules**) each rule is drawn as a tree: *a changeset on* site and group, branching into the three
environments, with a "gate" showing how many people must approve. On the side:

- **In plain words**: every rule as a sentence;
- **What actually applies**: a site × environment grid with the effective number after overlaps;
- **Try it**: pick a site, a group and an environment and read the answer.

The grid and "Try it" look at one place at a time. A changeset that touches several places takes the strictest of all of
them. The UI assumes a default of 1 approval when no rule matches; if you change `ARCANA_DEFAULT_REQUIRED_APPROVALS`, the
server follows your value but the UI hint does not yet.

## Publishing

An approved changeset asks **How to publish**: **Now**, **At a time**, or **On a release** (offered only when an SFCC
connection exists), and shows the controls of the chosen way only. Publishing now asks for confirmation first, with the
number of values per environment and what happens next.

Once published, the page compares each value with the one it replaced (**Before**; for a secret, only whether one was
set), and **On SFCC → Send to…** sends the changeset to a connection. The send asks for confirmation too; when the
connection's last test failed, the dialog says so and the button reads **Send anyway**.

A scheduled or waiting changeset can't be discarded: whoever scheduled it, or an admin, cancels the schedule or the wait
first.

### At a time

An approved changeset can be scheduled for a time at least one minute ahead. Every 30 seconds the scheduler publishes what
is due, **as the person who scheduled it**, and checks everything again first.

Scheduling can also pick SFCC connections: once published, the changeset is sent to each of them in turn, still as the
person who scheduled it and with the same checks as a manual send. A connection that fails does not stop the others: the
failures stay on the changeset and are recorded as `changeset.push_failed` and `changeset.scheduled_failed`.

```mermaid
flowchart LR
  A[approved] -->|schedule at T<br/>needs publish| B[scheduled]
  B -->|author edits| C[draft, schedule cleared]
  B -->|cancel: who scheduled it or an admin| A
  B -->|T reached| D{still approved,<br/>same contents,<br/>still allowed?}
  D -- yes --> E[backup, then published]
  D -- no --> F[not published,<br/>reason kept on the changeset]
```

### Waiting for a release

Instead of a time, an approved changeset can wait for a release: a version tag (for example `v24.3.0`) and the one SFCC
connection it goes to. It needs the same publish permission as scheduling. When a release pipeline calls the
`release.deployed` incoming webhook with that tag and the connection's name, every changeset waiting for that pair is
published and sent there, in approval order, as the person who set the wait and with the same checks as a scheduled
publication (see [Webhooks](webhooks.md)). Two changesets waiting for the same tag and connection can't change the same
value: the second one is refused, with the name of the first.

### Expiry

A changeset can carry an expiry: the date its values should be undone, for example the end of a promotion. The author
sets or clears it on a draft or a rejected changeset, and it must be in the future. It is part of the content hash, so
reviewers approve it together with the values, and changing it sends the changeset back to draft like any edit. A
schedule must be before the expiry, and a changeset whose expiry has passed can no longer be published. A revert has no
expiry: it would revert the revert.

Once a published changeset expires, the scheduler creates a draft that reverts it (as
[Revert…](#reverting-a-published-changeset) does), **as its author** and with the same checks: the author needs the
`restore` permission and edit permission on every value. The draft then goes through the usual approvals, publication and sending to SFCC; nothing is approved for you. The revert
overwrites later changes to the same values, listed on its page.

Each expiry is handled once and recorded as `changeset.expired`, with `revertChangesetId` or, when no draft was
created, an `error`: the author can't revert it, a revert is already open, the changeset was already rolled back, or the
values are already as they were.

## Reverting a published changeset

On a published changeset, **Revert…** (needs the `restore` permission) creates a draft that puts back the values the
changeset wrote, as they were before it; values that did not exist before are cleared. Before you create it, the dialog
lists the later changes to the same values that the revert would overwrite. The draft goes through the usual approvals,
publication and sending to SFCC.

- The revert covers every value or nothing: if some are outside what you can edit, or no longer exist, it is refused.
- Only one revert of a changeset can be open at a time. New edits from **Preferences** never go into a revert draft.
- The original changeset shows **Reverted by** only once the revert is published, and its status becomes `rolled_back`.
  Before that, the page says a revert is open and gives its status; if the revert is rejected, **Revert…** is offered again.
- Localized values in the revert are not sent to SFCC.

Reverts are recorded as `changeset.revert_created` and, once published, `changeset.rolled_back`. The same is available as
`POST /api/restore/changeset/:id` with `{ dryRun }`.
