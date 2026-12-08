import fs from "node:fs";

const env = process.env;

// POSTGRES_URL is the name used in .env / docker-compose.yml; DATABASE_URL is
// the same value once compose has mapped it. Accept either so a container
// started with just POSTGRES_URL also works.
export const DATABASE_URL = env.DATABASE_URL || env.POSTGRES_URL;
export const POSTGRES_PASSWORD_FILE = env.POSTGRES_PASSWORD_FILE;
export const POSTGRES_USER = env.POSTGRES_USER || "dokploy";
export const POSTGRES_DB = env.POSTGRES_DB || "dokploy";
export const POSTGRES_HOST = env.POSTGRES_HOST || "dokploy-postgres";
export const POSTGRES_PORT = env.POSTGRES_PORT || "5432";

export function readSecret(path: string): string {
	try {
		return fs.readFileSync(path, "utf8").trim();
	} catch {
		throw new Error(`Cannot read secret at ${path}`);
	}
}
export let dbUrl: string;
if (DATABASE_URL) {
	// Compatibilidad legacy / overrides
	dbUrl = DATABASE_URL;
} else if (POSTGRES_PASSWORD_FILE) {
	const password = readSecret(POSTGRES_PASSWORD_FILE);
	dbUrl = `postgres://${POSTGRES_USER}:${encodeURIComponent(
		password,
	)}@${POSTGRES_HOST}:${POSTGRES_PORT}/${POSTGRES_DB}`;
} else if (process.env.NODE_ENV === "production") {
	// No bundled database any more: fail fast instead of pointing at a
	// dokploy-postgres container that does not exist.
	console.error(`
❌ [DATABASE CONFIG] No database configured.

Neither DATABASE_URL nor POSTGRES_URL was passed to this container.
The bundled Postgres was removed; the dashboard needs your own database.
Set POSTGRES_URL in .env, for example:

	POSTGRES_URL=postgres://user:password@db-host:5432/dokploy

Then restart: sudo ./scripts/install.sh --no-build

With plain docker run, pass it explicitly:

	docker run -e POSTGRES_URL=postgres://user:password@db-host:5432/dokploy ...
`);
	process.exit(1);
} else {
	console.warn(`
	⚠️  [DEPRECATED DATABASE CONFIG]
	No DATABASE_URL or POSTGRES_PASSWORD_FILE set; falling back to a local
	Postgres at localhost:5432 (development only).
	`);
	dbUrl =
		"postgres://dokploy:amukds4wi9001583845717ad2@localhost:5432/dokploy";
}
