# sfcc-arcana documentation

sfcc-arcana keeps Salesforce B2C Commerce (SFCC) site preferences as a reviewed source of truth:
every change goes through a changeset, gets the approvals your rules ask for, is published with a backup first,
and stays in the history with its author.

| Guide | What it covers |
|---|---|
| [Install and configure](install.md) | Docker Compose, settings, reverse proxy, master key, several realms, upgrades |
| [Architecture](architecture.md) | The pieces, how a request flows, the data model |
| [Changesets and approvals](changesets.md) | Draft → review → approved → published, approval rules, publishing, revert and expiry |
| [Permissions](permissions.md) | Roles, grants and scopes, the module tree, "try as" |
| [Environments and SFCC](environments.md) | Which instance gets which value, connections, drift |
| [Import and export](import-export.md) | Site export zip / XML import, XML export for CI |
| [Security](security.md) | Secrets encryption, master key, sessions, audit log, live connection |
| [Backups and restore](backups.md) | Schedule, retention, time machine, restore |
| [Live presence](live.md) | Who is online, live updates, limits |
| [Assistants](assistants.md) | MCP server, API tokens, the Claude Code skill, the built-in chat |
| [Webhooks](webhooks.md) | Activity sent to n8n and other systems, incoming webhooks that act in sfcc-arcana |

## What is built

The project is in alpha: everything below exists, and may still change.

| Area | State |
|---|---|
| Preferences matrix, changesets, approvals, approval rules | Works |
| Suggestions on single values during review | Works |
| Publishing now, at a time or when a release is deployed, then sending to SFCC | Works |
| Revert of a published changeset; an expiry that drafts the revert by itself | Works |
| Copy of values between environments, as a draft changeset | Works |
| Roles and permissions with the module tree | Works |
| Secrets encrypted at rest, reveal permission, audit | Works; the rest of the database relies on disk encryption |
| Backups (schedule from the UI, on demand, before publish/import/delete), delete | Works; encrypted with the master key |
| Time machine and restore of values (as a changeset with approvals) | Works |
| Full restore of everything from a backup | Works, from the command line |
| Import of a site export (zip), a `preferences.xml` or metadata alone; first import as the current state | Works; checked against a real 26.10 site export |
| XML export (zip laid out as a site import) | Works |
| SFCC connections through the B2C Commerce API (SCAPI) Preferences: short code, organization ID, API client, test | Works |
| Live presence and live updates | Works, single app container |
| Sending a published changeset to SFCC (read before, write, read back) | Built, **not yet tried on a real instance**: try it on a sandbox first. XML export for CI too |
| Drift check against SFCC, take SFCC values into a changeset | Works; on demand, or a daily check an admin turns on |
| Single sign-on with OpenID Connect | Set from the admin page (or environment variables); roles from the provider's groups |
| Password change by the user, optional two-factor sign-in | Works |
| MCP server with API tokens (read, propose), Claude Code skill | Works; checked with a real MCP client against the local app |
| Built-in AI assistant (your own Anthropic API key), same tools and limits as MCP | Works |
| Outgoing webhooks (n8n, Slack, Teams, Google Chat) and incoming webhooks | Works |
| Several SFCC realms | One installation per realm; several in one installation is planned ([#41](https://github.com/FeliceC/sfcc-arcana/issues/41)) |

Diagrams are written in [Mermaid](https://mermaid.js.org/), so GitHub renders them in place.
