import fs from "node:fs";

export const {
	DATABASE_URL,
	POSTGRES_PASSWORD_FILE,
	POSTGRES_USER = "dokploy",
	POSTGRES_DB = "dokploy",
	POSTGRES_HOST = "dokploy-postgres",
	POSTGRES_PORT = "5432",
} = process.env;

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
❌ [DATABASE CONFIG] DATABASE_URL is not set.

The bundled Postgres was removed; the dashboard needs your own database.
Set POSTGRES_URL in .env, for example:

	POSTGRES_URL=postgres://user:password@db-host:5432/dokploy

Then restart: sudo ./scripts/install.sh --no-build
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
