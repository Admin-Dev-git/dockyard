# Dockyard

A self-hosted Docker image runner with a Railway-style dashboard, forked from
[Dokploy](https://github.com/Dokploy/dokploy) (Apache-2.0) and customized to run
bots on your own nodes.

What this fork adds on top of Dokploy:

- **A port you control.** The dashboard port comes from `DASHBOARD_PORT` in
  `.env`, not from editing compose files.
- **A "Bots" screen.** Paste a Docker image and a name, add env vars, hit
  deploy. The bot lands in a `Bots` project and starts immediately.
- **Env-driven branding.** `APP_NAME` / `APP_DESCRIPTION` set the page title and
  login text without a license.
- **Credentials in .env.** `DASHBOARD_USERNAME` / `DASHBOARD_PASSWORD` are the
  dashboard login; the database comes from one full `POSTGRES_URL`.
- **One-command install** that prepares Swarm, the shared overlay network and a
  random dashboard password (`scripts/install.sh`).

Everything else (projects, deployments, logs, domains, databases, API) is
upstream Dokploy.

## Requirements

- Linux node with Docker Engine + Compose plugin
- 2 vCPU, 2 GB RAM, ~10 GB disk
- Ports: the dashboard port (default 3000) and, if you use domains, 80/443

## Install

```bash
git clone <this-repo> dockyard
cd dockyard
sudo ./scripts/install.sh
```

The script creates `.env` with a random dashboard password (printed once),
initializes Docker Swarm if needed, creates the `dokploy-network` overlay, and
builds + starts the stack.

Open `http://<node-ip>:3000` and sign in with the `DASHBOARD_USERNAME` and
`DASHBOARD_PASSWORD` from `.env` (default username `admin`). No sign-up step is
needed. Then finish the server setup when prompted (Dokploy installs/starts
Traefik from the dashboard when you add domains).

Logs and lifecycle:

```bash
sudo docker compose logs -f dokploy
sudo docker compose down          # stop
sudo ./scripts/install.sh         # update / rebuild
```

## Change the login

```env
DASHBOARD_USERNAME=admin
DASHBOARD_PASSWORD=another-long-password
```

Restart the app (`sudo docker compose up -d`) and the account is created or its
password updated. The username can be a plain name or an email; plain names are
stored as `<name>@dockyard.local`. Sign in from the dashboard form with either
form.

## Dashboard URL and "Invalid origin"

Sign-in requests are only accepted from the host the dashboard was reached at
(http or https), so `http://<node-ip>:<port>`, a forwarded local port and an
HTTPS proxy over the same host all work without configuration. If the URL in the
browser differs from the host the app receives (a domain in front of a proxy,
for example), set it in `.env` and restart:

```env
DASHBOARD_URL=https://bots.example.com
```

That URL is also used as the canonical auth base URL, which SSO callbacks need.

## Database

`.env` takes one full Postgres URL:

```env
POSTGRES_URL=postgres://user:password@db-host:5432/dockyard
```

By default it points at the bundled `dokploy-postgres` container. To use your
own Postgres, point `POSTGRES_URL` at it — and keep that URL stable, because the
session/encryption secret is derived from it unless you pin `BETTER_AUTH_SECRET`.

The bundled Postgres is optional: the `dokploy-postgres` service sits in the
`bundled-postgres` Compose profile, and `install.sh` only enables that profile
when `POSTGRES_URL` points at `dokploy-postgres`. With an external database the
container is never started, and re-running `install.sh` removes the container
and frees its volume if it was running before:

```bash
sudo ./scripts/install.sh --no-build
```

A database far from the node adds its latency to every query — around 130 ms of
round-trip time per query is what makes the dashboard feel slow. Keep the
database in the same region as the dashboard.

## Change the dashboard port

Edit `.env`:

```env
DASHBOARD_PORT=8080
```

Then `sudo docker compose up -d` (compose recreates the container with the new
mapping). Only that port needs to be open in your firewall.

## Run a bot

1. Open **Bots** in the sidebar.
2. Enter a name, the image (e.g. `ghcr.io/you/my-bot:latest`), and any
   `KEY=VALUE` env vars.
3. Optionally set a published/container port if the bot exposes HTTP.
4. **Deploy bot**. It appears in the list with its live status; click it for
   logs, redeploy, stop and settings.

Private images: add registry credentials once under **Settings → Registry**, or
use Dokploy's normal application flow with Docker provider credentials.

Every bot is a normal application in the `Bots` project, so all upstream
features (env editing, logs, metrics, redeploy, rollback) work on it.

## Build without Compose (prebuilt image)

```bash
docker build -t dockyard:local .
```

To use a registry image on your nodes instead, set `DOCKYARD_IMAGE` in `.env`
and run `sudo ./scripts/install.sh --no-build`.

The `Dockyard image` workflow (`.github/workflows/dockyard-image.yml`) builds
this fork's `Dockerfile` and pushes it to the GitHub Container Registry on every
push to `main`, on `v*` tags, and on manual dispatch. It publishes
`ghcr.io/<owner>/<repo>:latest`, `:<version>` and `:sha-<commit>` (amd64), using
the repository's `GITHUB_TOKEN` with layer caching — no extra secrets. On the
node, pull it with:

```bash
sudo docker login ghcr.io -u <your-github-user>   # if the package is private
# .env: DOCKYARD_IMAGE=ghcr.io/<owner>/<repo>:latest
sudo ./scripts/install.sh --no-build
```

## Notes

- One instance manages one node's Docker daemon (mounted socket). Run one
  instance per node.
- Domains/TLS are handled by Dokploy's Traefik setup under **Settings → Web
  Server**; ports 80/443 must be free.
- Upstream licensing: Dokploy core is Apache-2.0, with a source-available
  `/proprietary` folder. Keep upstream notices when redistributing.
