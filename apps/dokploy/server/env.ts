import path from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "dotenv";

const here = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(here, "..");

config({ path: path.join(appDir, ".env") });
config({ path: path.resolve(appDir, "../../.env") });

const production = process.env.NODE_ENV === "production";

const password = process.env.DASHBOARD_PASSWORD ?? "";

if (!password && production) {
	console.error(
		"[dockyard] DASHBOARD_PASSWORD is not set. Set it in the environment or .env file.",
	);
	process.exit(1);
}

export const env = {
	appDir,
	production,
	port: Number.parseInt(process.env.PORT ?? "3000", 10),
	host: process.env.HOST ?? "0.0.0.0",
	appName: process.env.APP_NAME?.trim() || "Dockyard",
	appDescription:
		process.env.APP_DESCRIPTION?.trim() || "Self-hosted bot runner",
	username: (process.env.DASHBOARD_USERNAME?.trim() || "admin").toLowerCase(),
	password: password || "admin",
	postgresUrl:
		process.env.POSTGRES_URL?.trim() ||
		process.env.DATABASE_URL?.trim() ||
		"",
	secret: process.env.BETTER_AUTH_SECRET?.trim() || "",
	encryptionKey: process.env.DOCKYARD_ENCRYPTION_KEY?.trim() || "",
	botsDir: path.resolve(
		process.env.BOTS_DIR?.trim() ||
			(production ? "/var/lib/dockyard/bots" : path.join(appDir, ".bots")),
	),
	clientDir: path.resolve(
		process.env.CLIENT_DIR?.trim() || path.join(appDir, "dist/client"),
	),
	pythonBin: process.env.PYTHON_BIN?.trim() || "python3",
	goBin: process.env.GO_BIN?.trim() || "go",
	nodeBin: process.env.NODE_BIN?.trim() || process.execPath,
};

if (!env.postgresUrl) {
	console.error(
		"[dockyard] POSTGRES_URL (or DATABASE_URL) is not set. Point it at a Postgres database.",
	);
	process.exit(1);
}
