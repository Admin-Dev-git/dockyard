# Dockyard

A small, self-hosted bot runner. Upload or clone a bot, press start, and watch
its output. Bots run as native processes on the host — Python, Go and Node.js —
without Docker images, build pipelines or deployment manifests.

## What it does

- **One login**: a single admin account guards the dashboard.
- **Upload or git**: drag in a few source files or point Dockyard at a public or
  private repository (`https://` or `git@host:owner/repo`, with a generated SSH
  deploy key). Paste a repository URL and Dockyard fills in the default branch,
  entrypoint and start command automatically.
- **Start, stop, restart**: each bot is a supervised child process with a live
  log stream.
- **Survives restarts**: bots whose desired state is "running" are started again
  when Dockyard boots; crashed bots show their exit code and last error.
- **No Docker socket**: the server never talks to a container engine, so it needs
  no host privileges beyond writing to its data directory.

## Quick start

Requirements: Docker with the Compose plugin, and a PostgreSQL database you
control. Dockyard does not bundle a database.

```bash
git clone <your-repo-url> dockyard
cd dockyard
cp .env.example .env
# edit .env: set POSTGRES_URL and DASHBOARD_PASSWORD
./scripts/install.sh
```

The script builds the image, starts Dockyard against the database in
`POSTGRES_URL` (or `DATABASE_URL`), and prints the login details. If `./.env`
does not exist yet, it creates one and takes the connection string from the
environment instead:

```bash
POSTGRES_URL=postgres://user:password@host:5432/dockyard ./scripts/install.sh
```

Open `http://localhost:3000`. The schema is created automatically on first
start.

To run with a prebuilt image instead:

```bash
docker compose pull   # if DOCKYARD_IMAGE is set
./scripts/install.sh --no-build
```

Configuration lives in `.env` (see `.env.example`):

| Variable | Default | Meaning |
| --- | --- | --- |
| `DASHBOARD_USERNAME` | `admin` | Dashboard login name |
| `DASHBOARD_PASSWORD` | — | Dashboard password (required) |
| `POSTGRES_URL` | — | PostgreSQL connection string (required; `DATABASE_URL` also works) |
| `DOCKYARD_PORT` | `3000` | Host port for the dashboard |
| `APP_NAME` / `APP_DESCRIPTION` | Dockyard / Self-hosted bot runner | Branding |
| `BETTER_AUTH_SECRET` | derived | Session cookie signing key |
| `DOCKYARD_IMAGE` | `dockyard:local` | Prebuilt image to use |

## How bots run

Each bot gets a directory under `BOTS_DIR`:

```
<bots-dir>/<bot-id>/
├── app/          # uploaded files or a shallow git clone
├── bot.log       # stdout/stderr (rotated at 8 MB)
└── .venv/        # created for Python bots with requirements.txt
```

Runtime preparation on start:

- **Python** — reads `main.py` (or your entrypoint). If `requirements.txt`
  exists, creates a virtual environment, installs it once, and puts the
  environment on `PATH` for start commands.
- **Go** — with a `go.mod`, builds `.dockyard-bot` with `go build` and runs the
  binary; otherwise runs `go run <entrypoint>`.
- **Node.js** — runs the entrypoint with the host Node binary. If
  `package.json` exists, installs production dependencies once.

The bundled Docker image ships Python 3.11, Go 1.27 and Node 22. Point
`PYTHON_BIN`, `GO_BIN` or `NODE_BIN` at other toolchains when running the server
outside the image.

Uploads are limited to 200 files, 5 MB per file and 10 MB in total (text files).
Bot environment variables are set one `KEY=value` per line. The child process
also receives a small allowlist of host variables (`PATH`, `LANG`, `TZ`, …), so
`DASHBOARD_PASSWORD` and other secrets are never exposed to bots.

## Local development

```bash
pnpm install

# a throwaway Postgres
docker run --rm -d --name dockyard-pg \
  -e POSTGRES_USER=dockyard -e POSTGRES_PASSWORD=dockyard \
  -e POSTGRES_DB=dockyard -p 5432:5432 postgres:16-alpine

cp .env.example .env
# set POSTGRES_URL=postgres://dockyard:dockyard@localhost:5432/dockyard

pnpm dev
```

The UI runs at `http://localhost:5173` (Vite) and proxies `/api` to the server on
port 3000. Without a password configured, development falls back to
`admin` / `admin`. Production builds refuse to start without
`DASHBOARD_PASSWORD`.

```bash
pnpm typecheck   # TypeScript
pnpm build       # client (dist/client) + bundled server (dist-server/server.mjs)
pnpm start       # run the production build
```

The server bundle is self-contained; the container image only needs Node plus
the toolchains for the runtimes your bots use.

## API

All endpoints are under `/api` and require the session cookie except `session`,
`login`, `health` and `logout`.

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/health` | Liveness probe |
| `GET` | `/session` | Current session and app metadata |
| `POST` | `/login` / `/logout` | Sign in / out |
| `GET` | `/runtimes` | Installed runtime versions |
| `POST` | `/ssh/keypair` | Generate a deploy key pair for private repositories |
| `POST` | `/git/inspect` | Detect the branch, runtime, entrypoint and start command for a repository |
| `GET` / `POST` | `/bots` | List or create a bot |
| `GET` / `DELETE` | `/bots/:id` | Fetch or delete a bot |
| `POST` | `/bots/:id/start` / `stop` / `restart` | Control a bot |
| `GET` | `/bots/:id/logs?cursor=` | Incremental log output |

## Security

Bots execute arbitrary code with the permissions of the Dockyard process. Run
Dockyard on a machine (or container) you trust, use a strong
`DASHBOARD_PASSWORD`, and publish it behind HTTPS — for example with a reverse
proxy such as Caddy or Traefik. Bots only see an explicit environment allowlist,
not Dockyard's own secrets.

## License

Apache License 2.0 — see [LICENSE.MD](LICENSE.MD).
