# Install and configure

## Requirements

Docker with Compose. Nothing else: the database, the API and the web UI all run in containers.

## First start

```sh
git clone https://github.com/FeliceC/sfcc-arcana.git
cd sfcc-arcana
docker compose up -d
```

Open http://localhost:8080 and create the first admin.

```mermaid
flowchart LR
  A[docker compose up -d] --> B[Postgres starts<br/>healthcheck]
  B --> C[App starts]
  C --> D[Migrations applied]
  D --> E{Master key?}
  E -- ARCANA_MASTER_KEY / _FILE --> F[Key loaded]
  E -- none --> G[Key generated in<br/>app-data:/data/keys/master.key]
  F --> H[UI + API + live on :8080]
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
| `ARCANA_PORT` | `8080` | Port on the host |
| `POSTGRES_PASSWORD` | `arcana` | Database password (the database is not published on the host) |
| `ARCANA_MASTER_KEY_FILE` | | Path to the master key, e.g. a Docker secret. See [Security](security.md) |
| `ARCANA_MASTER_KEY` | | The master key itself (base64, 32 bytes). Prefer the file |
| `ARCANA_DEMO` | `false` | Example data and a demo reviewer |
| `ARCANA_BACKUP_INTERVAL_HOURS` | `24` | Automatic backups; `0` disables them |
| `ARCANA_BACKUP_KEEP` | `30` | Scheduled backups kept |
| `ARCANA_IMPORT_MAX_MB` | `50` | Largest import file |
| `ARCANA_SESSION_HOURS` | `12` | Sign-in session length |
| `ARCANA_SECURE_COOKIES` | `false` | `true` when users reach the app over HTTPS |
| `ARCANA_ALLOWED_ORIGINS` | | Extra origins allowed to open the live connection |
| `ARCANA_DEFAULT_REQUIRED_APPROVALS` | `1` | Approvals needed when no approval rule matches |
| `ARCANA_SCHEDULER_MS` | `30000` | How often scheduled publications are checked |

Variables that only the image or tests use (`PORT`, `DATABASE_URL`, `ARCANA_WEB_DIR`, `ARCANA_SKIP_MIGRATIONS`, …) are set by
`docker-compose.yml` and need no change.

## Behind a reverse proxy

The app serves the UI, the API and a WebSocket (`/api/live`) on one port. The proxy must pass WebSocket upgrades and the
original host.

```mermaid
flowchart LR
  U[Browser] -- HTTPS / WSS --> P[Reverse proxy<br/>nginx, Caddy, Traefik]
  P -- HTTP + Upgrade --> A[app :8080<br/>UI · /api · /api/live]
  A --> D[(Postgres)]
```

nginx:

```nginx
map $http_upgrade $connection_upgrade { default upgrade; '' close; }

server {
    # listen, server_name and TLS as usual
    location / {
        proxy_pass http://127.0.0.1:8080;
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

Caddy needs nothing special: `reverse_proxy 127.0.0.1:8080`.

With HTTPS in front, set `ARCANA_SECURE_COOKIES=true`. Run **one** app container: presence is kept in the app's memory.

## Upgrading

```sh
git pull
docker compose up -d --build
```

Migrations run on start. A backup before upgrading is a good habit: **Backups → Back up now**.
Never run `docker compose down -v`: `-v` deletes the volumes, that is the database, the backups and a generated master key.
