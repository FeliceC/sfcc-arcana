# Architecture

One app container and one database. The app serves the web UI, the REST API and the live WebSocket from a single port.

```mermaid
flowchart TB
  subgraph Browser
    UI[React UI<br/>apps/web]
  end
  subgraph app[app container · Node.js]
    direction TB
    F[Fastify + NestJS<br/>apps/server]
    S[Static UI files]
    L[Live hub<br/>/api/live]
    SCH[Schedulers<br/>publications · backups]
  end
  subgraph data[Volumes]
    V1[(app-data<br/>master key · backups)]
    PG[(Postgres<br/>db-data)]
  end
  SF[SFCC instances<br/>B2C Commerce API Preferences]

  UI -- HTTPS /api --> F
  UI -- WebSocket --> L
  F --> S
  F --> PG
  SCH --> PG
  F --> V1
  F -. connections, test .-> SF
```

## Server modules

| Module | Folder | Job |
|---|---|---|
| Auth | `auth/` | Setup of the first admin, sign-in, sessions (only a SHA-256 of the token is stored) |
| Permissions | `permissions/` | `grantAllows`: does a role grant cover an action at a site × group × instance |
| Catalog | `catalog/` | Sites, preference definitions, current values, history, revealing a secret |
| Changesets | `changesets/` | Draft items, submit, review, publish, schedule; the scheduler |
| Admin | `admin/` | Users, roles and grants, approval rules, audit log |
| Sites | `sites/` | Create and delete sites (delete removes their values, after a backup) |
| Import / Export | `import/`, `export/` | Site export zip or XML in; site-import zip out |
| Environments / SFCC | `environments/`, `sfcc/` | SFCC connections with encrypted client secret; B2C Commerce API (SCAPI) Preferences client |
| Drift | `drift/` | Comparison of app values with SFCC values (not wired yet) |
| Backups | `backup/` | Logical backups of every table, gzipped JSON |
| Crypto | `crypto/`, `config/` | AES-256-GCM for secrets; master key resolution |
| Audit | `audit/` | Append-only log of who did what |
| Live | `live/` | Presence and "something changed" notices over WebSocket |

## A request, end to end

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant G as SessionGuard
  participant C as Controller
  participant P as Permissions
  participant D as Postgres
  participant A as Audit
  participant L as Live hub
  B->>G: POST /api/changesets/:id/review (cookie)
  G->>D: session by token hash, not expired, user not disabled
  G->>C: request + user
  C->>P: can user approve every item's site × group × instance?
  P-->>C: yes / 403
  C->>D: write (in a transaction)
  C->>A: record "changeset.approved"
  C-->>B: 200
  Note over L: after a successful write
  L-->>B: {"t":"changed","topics":["changesets"]} to every open tab
```

## Data model

Values are **append-only**: an edit never overwrites, it adds a version. The current value is the highest version per key
(site, preference, instance type, locale).

```mermaid
erDiagram
  users ||--o{ user_roles : has
  roles ||--o{ user_roles : given
  roles ||--o{ grants : contains
  sites ||--o{ grants : "may scope"
  sites ||--o{ preference_value_versions : holds
  preference_definitions ||--o{ preference_value_versions : "value of"
  changesets ||--o{ changeset_items : proposes
  changesets ||--o{ approvals : receives
  changesets ||--o{ preference_value_versions : "published as"
  secret_blobs ||--o| preference_value_versions : "encrypted value"
  secret_blobs ||--o| changeset_items : "encrypted value"
  secret_blobs ||--o| environments : "client secret"
  approval_policies }o--o| sites : "may scope"
  snapshots }o--o| users : "taken by"
  audit_log }o--o| users : actor
```

- **Definitions** (attribute id, group, type, secret or not) come from the cartridge metadata or an import. The app never
  edits them by hand.
- **Changeset items** hold proposed values. They become value versions only when the changeset is published, so history
  contains approved values only.
- **Approvals** store the hash of the changeset contents. Editing a changeset after approval changes the hash, and earlier
  approvals no longer count.

## Web UI

`apps/web` is a React app built with Vite and served by the server. It talks to `/api` with the session cookie and keeps one
WebSocket to `/api/live`. Texts are in `src/i18n` (English and Italian).
