# Install and configure

## Requirements

Docker with Compose. Nothing else: the database, the API and the web UI all run in containers.

## First start

```sh
git clone https://github.com/FeliceC/sfcc-arcana.git
cd sfcc-arcana
docker compose up -d
```

Open http://localhost:7341 and create the first admin.

```mermaid
flowchart LR
  A[docker compose up -d] --> B[Postgres starts<br/>healthcheck]
  B --> C[App starts]
  C --> D[Migrations applied]
  D --> E{Master key?}
  E -- ARCANA_MASTER_KEY / _FILE --> F[Key loaded]
  E -- none --> G[Key generated in<br/>app-data:/data/keys/master.key]
  F --> H[UI + API + live on :7341]
  G --> H
  H --> I[First visit: create the admin]
```

**Back up the master key** somewhere other than the server. Without it, stored secrets cannot be recovered:

```sh
docker compose cp app:/data/keys/master.key ./master.key.backup
```

## Try it without SFCC

```sh
ARCANA_DEMO=true docker compose up -d
```

Demo mode adds example sites and preferences and a second account (`reviewer@demo.local` / `demo-reviewer-pass`)
so you can try the approval flow alone. Never enable it in production.

## Settings

Put overrides in a `.env` file next to `docker-compose.yml` (see `.env.example`). All are optional.

| Variable | Default | What it does |
|---|---|---|
| `ARCANA_PORT` | `7341` | Port on the host |
| `POSTGRES_PASSWORD` | `arcana` | Database password (the database is not published on the host) |
| `ARCANA_MASTER_KEY_FILE` | | Path to the master key, e.g. a Docker secret. See [Security](security.md) |
| `ARCANA_MASTER_KEY` | | The master key itself (base64, 32 bytes). Prefer the file |
| `ARCANA_DEMO` | `false` | Example data and a demo reviewer |
| `ARCANA_BACKUP_INTERVAL_HOURS` | `24` | Starting schedule for automatic backups (`0` = off); then set from the UI |
| `ARCANA_BACKUP_AT` | | Starting time of day for daily or weekly backups, UTC `HH:MM` |
| `ARCANA_BACKUP_KEEP` | `30` | Starting number of automatic backups kept |
| `ARCANA_IMPORT_MAX_MB` | `50` | Largest import file |
| `ARCANA_IMPORT_MAX_UNZIPPED_MB` | `500` | Largest import zip once unpacked |
| `ARCANA_BODY_MAX_MB` | `10` | Largest value you can save by hand (changeset items only; every other request stops at 1 MB) |
| `ARCANA_SESSION_HOURS` | `12` | Sign-in session length |
| `ARCANA_SECURE_COOKIES` | `false` | `true` when users reach the app over HTTPS |
| `ARCANA_ALLOWED_ORIGINS` | | Extra origins allowed to open the live connection. The host of `ARCANA_PUBLIC_URL` is always allowed: set one of the two behind a proxy or tunnel that rewrites the Host header (for example Cloudflare Tunnel), or presence and live updates stay off |
| `ARCANA_DEFAULT_REQUIRED_APPROVALS` | `1` | Approvals needed when no approval rule matches |
| `ARCANA_SCHEDULER_MS` | `30000` | How often scheduled publications and the daily drift check are checked |
| `ARCANA_PUBLIC_URL` | | Public address of the app, e.g. `https://arcana.example.com` (needed for single sign-on) |
| `ARCANA_OIDC_ISSUER` | | OpenID Connect issuer URL; setting it (with the client id) turns single sign-on on |
| `ARCANA_OIDC_CLIENT_ID` | | Client id registered at the provider |
| `ARCANA_OIDC_CLIENT_SECRET_FILE` / `_SECRET` | | Client secret (file preferred); leave empty for a public client with PKCE only |
| `ARCANA_OIDC_LABEL` | `SSO` | Text on the button: "Sign in with …" |
| `ARCANA_OIDC_SCOPES` | `openid email profile` | Scopes asked for |
| `ARCANA_OIDC_LINK_BY_EMAIL` | `true` | Link to an existing local account with the same, provider-verified email |

Variables that only the image or tests use (`PORT`, `DATABASE_URL`, `ARCANA_WEB_DIR`, `ARCANA_SKIP_MIGRATIONS`, …) are set by
`docker-compose.yml` and need no change.

## Single sign-on (OpenID Connect)

Optional, next to local accounts. An admin sets it up in **Administration → Single sign-on**, and it applies at once:

1. Register sfcc-arcana at your provider (Entra ID, Okta, Google, Keycloak, Authentik…) as a web application, with the
   redirect URI the page shows (`<address of sfcc-arcana>/api/auth/oidc/callback`).
2. Fill in the issuer URL (**Test** checks that the provider answers), the client ID and secret, the button name, and
   switch it on. The sign-in page shows "Sign in with <name>".

The client secret is stored encrypted with the master key and never shown again. Every change is in the audit log.

**Environment variables** still work and take over: when `ARCANA_OIDC_ISSUER` and `ARCANA_OIDC_CLIENT_ID` are set (with
`ARCANA_PUBLIC_URL` and `ARCANA_OIDC_CLIENT_SECRET` or `ARCANA_OIDC_CLIENT_SECRET_FILE`), the page is read-only. Use them
when the installation is managed as code.

```mermaid
sequenceDiagram
  autonumber
  actor P as Person
  participant A as sfcc-arcana
  participant I as Identity provider
  P->>A: Sign in with SSO
  A-->>P: redirect to the provider (state, nonce, PKCE challenge in a short-lived cookie)
  P->>I: sign in there
  I-->>P: redirect to /api/auth/oidc/callback?code&state
  P->>A: callback
  A->>I: exchange code + PKCE verifier
  I-->>A: ID token (signature, issuer, audience, nonce checked)
  A->>A: same subject? → that user<br/>same verified email? → link<br/>else → new user, no role
  A-->>P: session cookie, into the app
```

- **Roles stay in sfcc-arcana.** Someone signing in for the first time gets an account with no role and sees a "waiting for a
  role" page until an admin assigns one (Users and roles → Users shows them with "No role" and an SSO tag).
- An existing local account is linked only if the provider says the email is **verified**; otherwise sign-in is refused with
  an explanation, never silently merged.
- **Keep a local admin.** Local sign-in stays available, so you can still get in if the provider is down.
- A person is recognised by the provider's subject (`sub`), not by email. At each sign-in their name follows the provider;
  their email follows too, but only when the provider says it is verified and no other account uses it.
- Disabled users can't sign in either way. Signing out ends the sfcc-arcana session only, not the provider's.
- **Roles from groups** (optional, same page): map the groups the provider sends (claim `groups` by default) to roles. At
  every sign-in people get the roles of their groups and lose the provider roles of groups they left; roles given by hand
  are never touched. Without the groups claim, or with too many groups for the token (Entra ID above about 200), nothing
  changes and the audit log says why. The provider can never remove the last active admin. With Entra ID, add the groups
  claim in the app registration (Token configuration) and map the group object IDs.

## Behind a reverse proxy

The app serves the UI, the API and a WebSocket (`/api/live`) on one port. The proxy must pass WebSocket upgrades and the
original host.

```mermaid
flowchart LR
  U[Browser] -- HTTPS / WSS --> P[Reverse proxy<br/>nginx, Caddy, Traefik]
  P -- HTTP + Upgrade --> A[app :7341<br/>UI · /api · /api/live]
  A --> D[(Postgres)]
```

nginx:

```nginx
map $http_upgrade $connection_upgrade { default upgrade; '' close; }

server {
    # listen, server_name and TLS as usual
    location / {
        proxy_pass http://127.0.0.1:7341;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_read_timeout 1h;       # keeps idle live connections open
        client_max_body_size 50m;    # imports (ARCANA_IMPORT_MAX_MB)
    }
}
```

Caddy needs nothing special: `reverse_proxy 127.0.0.1:7341`.

With HTTPS in front, set `ARCANA_SECURE_COOKIES=true`. Run **one** app container: presence is kept in the app's memory.

## Several SFCC realms: one installation each

One installation manages one SFCC realm: its sites, its connections and its preference metadata. Several brands on the
same realm are several sites of one installation. Several realms, for example an agency with one realm per client, take
**one installation per realm**: each has its own database, master key, backups, connections and audit log, so one
client's data and secrets never share a database with another's.

The same `docker-compose.yml` runs them side by side. Give each one a project name (`-p`), which keeps its containers and
volumes apart, and an env file with its own port and settings:

```sh
# client-a.env
ARCANA_PORT=7351
POSTGRES_PASSWORD=change-me
ARCANA_PUBLIC_URL=https://arcana-client-a.example.com
ARCANA_SECURE_COOKIES=true
```

```sh
docker compose -p arcana-client-a --env-file client-a.env up -d
docker compose -p arcana-client-b --env-file client-b.env up -d
```

- Every command for an installation takes the same `-p` and `--env-file`, including the master key backup:
  `docker compose -p arcana-client-a --env-file client-a.env cp app:/data/keys/master.key ./client-a-master.key`.
- Put each one behind the reverse proxy on its own host name (`arcana-client-a.example.com`), as above.
- People sign in to each installation separately. With single sign-on, one provider serves all of them: register each
  installation's redirect URI (`<its address>/api/auth/oidc/callback`), in one application or one per installation.
- To upgrade, pull once, then run `up -d --build` for each project: they share the image.

Several realms in one installation, with shared users and an organization per realm, is planned: see
[issue #41](https://github.com/FeliceC/sfcc-arcana/issues/41).

## Upgrading

```sh
git pull
docker compose up -d --build
```

Migrations run on start. A backup before upgrading is a good habit: **Backups and restore → Back up now**.
To go back after a problem, see [Backups and restore](backups.md): the time machine for values, the command line for a full restore.
Never run `docker compose down -v`: `-v` deletes the volumes, that is the database, the backups and a generated master key.
