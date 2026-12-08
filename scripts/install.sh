#!/usr/bin/env bash
# Dockyard installer: brings up the customized Dokploy stack on this node.
# Usage: sudo ./scripts/install.sh [--no-build]
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

NO_BUILD=0
for arg in "$@"; do
	case "$arg" in
		--no-build) NO_BUILD=1 ;;
		-h|--help)
			echo "Usage: sudo $0 [--no-build]"
			exit 0
			;;
		*) echo "Unknown option: $arg" >&2; exit 1 ;;
	esac
done

if [ "$(id -u)" -ne 0 ]; then
	echo "Run this with sudo." >&2
	exit 1
fi

for cmd in docker openssl; do
	if ! command -v "$cmd" >/dev/null 2>&1; then
		echo "Missing '$cmd'. Install Docker Engine + Compose plugin first." >&2
		exit 1
	fi
done
if ! docker compose version >/dev/null 2>&1; then
	echo "Missing the Docker Compose plugin (docker compose)." >&2
	exit 1
fi

# --- .env -------------------------------------------------------------------
if [ ! -f .env ]; then
	cp .env.example .env
	admin_password="$(openssl rand -base64 18 | tr -dc 'A-Za-z0-9' | cut -c1-16)"
	sed -i "s|^DASHBOARD_PASSWORD=.*|DASHBOARD_PASSWORD=${admin_password}|" .env
	chmod 600 .env
	echo "Created .env. Dashboard password: ${admin_password}"
fi

# Load .env without executing it: values may contain spaces and other shell
# metacharacters, so sourcing the file would run parts of them as commands.
load_env() {
	while IFS= read -r line || [ -n "$line" ]; do
		line="${line#"${line%%[![:space:]]*}"}"
		case "$line" in ''|'#'*) continue ;; esac
		line="${line#export }"
		key="${line%%=*}"
		[ "$key" = "$line" ] && continue
		case "$key" in *[!A-Za-z0-9_]*|[0-9]*) continue ;; esac
		value="${line#*=}"
		value="${value%"${value##*[![:space:]]}"}"
		case "$value" in
			\"*\") value="${value#\"}"; value="${value%\"}" ;;
			\'*\') value="${value#\'}"; value="${value%\'}" ;;
		esac
		export "$key=$value"
	done < ./.env
}
load_env

# --- Bundled database -------------------------------------------------------
# The bundled Postgres service is in the "bundled-postgres" profile. It is only
# started when POSTGRES_URL points at it; with your own database it would just
# sit around holding a volume, so it is removed instead.
if [ -z "${POSTGRES_URL:-}" ]; then
	echo "POSTGRES_URL is empty. Set it in .env (see .env.example)." >&2
	exit 1
fi
# postgres://user:pass@host:port/db  ->  host
db_host="$(printf '%s' "$POSTGRES_URL" | sed -E 's|^[^:]+://([^@/]*@)?([^:/?]+).*|\2|')"
if [ "$db_host" = "dokploy-postgres" ]; then
	export COMPOSE_PROFILES="bundled-postgres"
	echo "Database: bundled dokploy-postgres container"
else
	echo "Database: external host ${db_host}"
	if [ -n "$(docker compose --profile bundled-postgres ps -aq dokploy-postgres 2>/dev/null || true)" ]; then
		docker compose --profile bundled-postgres rm -sf dokploy-postgres >/dev/null 2>&1 || true
		echo "Removed the unused dokploy-postgres container."
	fi
	for volume in $(docker volume ls -q --filter name=dokploy-postgres 2>/dev/null || true); do
		docker volume rm "$volume" >/dev/null 2>&1 && echo "Freed the ${volume} volume."
	done
fi

# --- Docker Swarm -----------------------------------------------------------
# Dokploy runs every bot as a Swarm service, so the node must be a manager.
if [ "$(docker info --format '{{.Swarm.LocalNodeState}}')" != "active" ]; then
	advertise="$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{for(i=1;i<=NF;i++) if($i=="src"){print $(i+1); exit}}')"
	echo "Initializing Docker Swarm..."
	if [ -n "$advertise" ]; then
		docker swarm init --advertise-addr "$advertise" >/dev/null
	else
		docker swarm init >/dev/null
	fi
fi

# --- Shared overlay network -------------------------------------------------
network_driver="$(docker network inspect dokploy-network --format '{{.Driver}}' 2>/dev/null || true)"
if [ "$network_driver" != "overlay" ]; then
	if [ -n "$network_driver" ]; then
		echo "Replacing existing dokploy-network (was: $network_driver)..."
		docker network rm dokploy-network >/dev/null 2>&1 || true
	fi
	docker network create --driver overlay --attachable dokploy-network >/dev/null
	echo "Created dokploy-network (overlay, attachable)."
fi

# --- Traefik config directory ----------------------------------------------
mkdir -p /etc/dokploy/traefik/dynamic

# --- Start ------------------------------------------------------------------
echo "Starting Dockyard..."
if [ "$NO_BUILD" -eq 1 ] || [ -n "${DOCKYARD_IMAGE:-}" ]; then
	docker compose pull dokploy >/dev/null 2>&1 || true
	docker compose up -d --no-build
else
	docker compose up -d --build
fi

port="${DASHBOARD_PORT:-3000}"
echo
echo "Dockyard is starting on http://<this-node-ip>:${port}"
echo "Login:  ${DASHBOARD_USERNAME:-admin} / the DASHBOARD_PASSWORD in .env"
echo "Logs:   sudo docker compose logs -f dokploy"
echo "Update: sudo ./scripts/install.sh"
