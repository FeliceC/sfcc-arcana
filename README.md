# sfcc-arcana

Self-hosted, open-source manager for Salesforce B2C Commerce (SFCC) site preferences.

SFCC keeps preference history only on staging and leaves code and environments to drift apart.
sfcc-arcana keeps the values as the source of truth, with full history, permissions,
approvals and backups, and publishes them to SFCC.

> Status: early development. Nothing here is production-ready yet.

## Goals

- **History**: every change is an immutable version with author and reason.
- **Permissions**: role grants scoped by site, preference group, instance type and action
  (`read`, `edit`, `approve`, `publish`, `reveal_secret`, `backup`, `restore`, `admin`).
- **Approvals**: changesets need a configurable number of approvals before publishing.
- **Drift detection**: on open (and periodically) SFCC is read and differences are flagged, never silently overwritten.
- **Secrets**: password-type values are encrypted at rest (AES-256-GCM); revealing them is a separate permission and is audited.
- **Backups**: scheduled and on-demand, plus an automatic backup before every publication.
- **Two publishing channels**: XML for site import via CI, or a direct connector.
- **Production is never written directly**: production values go to staging and reach production via replication.

| Value for instance type | Written to |
|---|---|
| development | development instance + development values on staging |
| staging | staging |
| production | production values on staging (then replication) |

## Security model

The master key is read from `ARCANA_MASTER_KEY_FILE` (Docker secret) or `ARCANA_MASTER_KEY`.
It is never stored in the database or in backups, so a stolen database or backup does not expose secrets.
The running server must hold the key to publish values, so a compromised host can still read them.

## Install

Requires Docker with Compose. Nothing else.

```sh
git clone https://github.com/FeliceC/sfcc-arcana.git
cd sfcc-arcana
docker compose up -d
```

Open http://localhost:8080 and create the first admin. On first start the app:

- applies database migrations automatically;
- generates a master key in the `app-data` volume (`/data/keys/master.key`).

**Back up the master key** outside the server. Without it, stored secrets cannot be recovered:

```sh
docker compose cp app:/data/keys/master.key ./master.key.backup
```

Optional settings (port, database password, external master key, demo mode) go in a `.env` file: see `.env.example`.

### Behind a reverse proxy

The app serves the UI, the API and a WebSocket (`/api/live`, for presence and live updates) on one port.
A proxy in front of it must pass WebSocket upgrades and the original host.

nginx:

```nginx
location / {
    proxy_pass http://127.0.0.1:8080;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection $connection_upgrade;  # map $http_upgrade $connection_upgrade { default upgrade; '' close; }
    proxy_read_timeout 1h;                            # keeps idle live connections open
    client_max_body_size 50m;                         # imports (ARCANA_IMPORT_MAX_MB)
}
```

Caddy needs nothing special: `reverse_proxy 127.0.0.1:8080`.

With HTTPS in front, set `ARCANA_SECURE_COOKIES=true`. The live connection only accepts handshakes from the page's own origin
(`Host` or `X-Forwarded-Host`); add others with `ARCANA_ALLOWED_ORIGINS`. Presence is kept in memory by the app process,
so run one app container: with several replicas, people on different replicas would not see each other.

### Try it without SFCC

```sh
ARCANA_DEMO=true docker compose up -d
```

Demo mode adds example sites and preferences and a second account (`reviewer@demo.local` / `demo-reviewer-pass`)
so you can try the approval flow alone. Never enable it in production.

## Development

Requires Node.js 22+.

```sh
npm install
npm test
```

## Layout

- `apps/web`: React UI, built into the same image and served by the server.
- `apps/server`: NestJS API (Fastify adapter), database schema and migrations (Drizzle + PostgreSQL),
  SFCC client, drift detection, secret encryption.

## License

[GNU AGPL-3.0](LICENSE). If you run a modified version as a network service, you must offer its source code to its users.
