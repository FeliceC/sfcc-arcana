# sfcc-arcana documentation

sfcc-arcana keeps Salesforce B2C Commerce (SFCC) site preferences as a reviewed source of truth:
every change goes through a changeset, gets the approvals your rules ask for, is published with a backup first,
and stays in the history with its author.

| Guide | What it covers |
|---|---|
| [Install and configure](install.md) | Docker Compose, settings, reverse proxy, master key, upgrades |
| [Architecture](architecture.md) | The pieces, how a request flows, the data model |
| [Changesets and approvals](changesets.md) | Draft → review → approved → published, approval rules, scheduling |
| [Permissions](permissions.md) | Roles, grants and scopes, the module tree, "try as" |
| [Environments and SFCC](environments.md) | Which instance gets which value, connections, drift |
| [Import and export](import-export.md) | Site export zip / XML import, XML export for CI |
| [Security](security.md) | Secrets encryption, master key, sessions, audit log, live connection |
| [Backups and restore](backups.md) | Schedule, retention, time machine, restore |
| [Live presence](live.md) | Who is online, live updates, limits |

## What works today, and what does not yet

The project is in early development. This table is the honest state of each part.

| Area | State |
|---|---|
| Preferences matrix, changesets, approvals, approval rules | Works |
| Scheduled publication | Works (publishes inside the app, see below) |
| Roles and permissions with the module tree | Works |
| Secrets encrypted at rest, reveal permission, audit | Works; the rest of the database relies on disk encryption |
| Backups (schedule from the UI, on demand, before publish/import/delete), delete | Works; encrypted with the master key |
| Time machine and restore of values (as a changeset with approvals) | Works |
| Full restore of everything from a backup | Works, from the command line |
| Import of a site export (zip), a `preferences.xml` or metadata alone; first import as the current state | Works; checked against a real 26.10 site export |
| XML export (zip laid out as a site import) | Works; **format not yet verified against a real SFCC import** |
| SFCC connections (host, API client, test) | Works; **client paths not yet verified on a real sandbox** |
| Live presence and live updates | Works, single app container |
| Publishing to SFCC (direct connector or CI) | **Not built yet**: "publish" makes the values current in the app |
| Drift detection against SFCC | **Comparison logic only**: not yet run against SFCC or shown in the UI |
| Single sign-on with OpenID Connect | Set from the admin page (or environment variables); roles from the provider's groups; checked with a local test provider, **not yet with a company one** |
| Password change by the user | **Not built yet** |
| MCP server and skills, built-in AI agent | **Planned** |

Diagrams are written in [Mermaid](https://mermaid.js.org/), so GitHub renders them in place.
