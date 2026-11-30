# sfcc-arcana

Self-hosted, open-source manager for Salesforce B2C Commerce (SFCC) site preferences.

SFCC keeps preference history only on staging and leaves code and environments to drift apart.
sfcc-arcana keeps the values as the source of truth, with full history, permissions,
approvals and backups, and publishes them to SFCC.

> Status: early development. Nothing here is production-ready yet.

## Documentation

Guides with flow diagrams are in [docs/guide/](docs/guide/README.md): install and settings, architecture, changesets and approvals,
permissions, environments and SFCC, import and export, security, backups, live presence. The docs also list what is
built and what is not yet.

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

Open http://localhost:7341 and create the first admin. On first start the app:

- applies database migrations automatically;
- generates a master key in the `app-data` volume (`/data/keys/master.key`).

**Back up the master key** outside the server. Without it, stored secrets cannot be recovered:

```sh
docker compose cp app:/data/keys/master.key ./master.key.backup
```

Optional settings (port, database password, external master key, demo mode) go in a `.env` file: see `.env.example`.

Behind a reverse proxy, WebSocket upgrades must be passed through: see [docs/guide/install.md](docs/guide/install.md#behind-a-reverse-proxy).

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

Contributions are welcome: read [CONTRIBUTING.md](CONTRIBUTING.md) first (pull request size limits, lint rules, sign-off).

## Layout

- `apps/web`: React UI, built into the same image and served by the server.
- `apps/server`: NestJS API (Fastify adapter), database schema and migrations (Drizzle + PostgreSQL),
  SFCC client, drift detection, secret encryption.

## License

[GNU AGPL-3.0](LICENSE). If you run a modified version as a network service, you must offer its source code to its users.
