import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "dotenv";
import { sanitizePostgresUrl } from "./postgres-url";

const here = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(here, "..");

config({ path: path.join(process.cwd(), ".env") });
config({ path: path.join(appDir, ".env") });
config({ path: path.resolve(appDir, "../../.env") });

type AgentConfigFile = {
	panelUrl?: string;
	token?: string;
	port?: number;
	botsDir?: string;
};

const readArg = (flag: string): string => {
	const idx = process.argv.indexOf(flag);
	if (idx !== -1 && idx + 1 < process.argv.length) {
		return String(process.argv[idx + 1] ?? "").trim();
	}
	const eq = process.argv.find((a) => a.startsWith(`${flag}=`));
	return eq ? eq.slice(flag.length + 1).trim() : "";
};

const loadAgentFile = (): AgentConfigFile => {
	const candidates = [
		path.join(process.cwd(), "dockyard-agent.json"),
		path.join(appDir, "dockyard-agent.json"),
		path.resolve(appDir, "../../dockyard-agent.json"),
		"/app/dockyard-agent.json",
	];
	for (const candidate of candidates) {
		try {
			if (existsSync(candidate)) {
				return JSON.parse(readFileSync(candidate, "utf8")) as AgentConfigFile;
			}
		} catch {
			// ignore malformed config file
		}
	}
	return {};
};

const agentFile = loadAgentFile();
const production = process.env.NODE_ENV === "production";

const postgresUrl = sanitizePostgresUrl(
	process.env.POSTGRES_URL?.trim() ||
		process.env.DATABASE_URL?.trim() ||
		"",
);

const backupPostgresUrl = sanitizePostgresUrl(
	process.env.BACKUP_POSTGRES_URL?.trim() ||
		process.env.BACKUP_DATABASE_URL?.trim() ||
		process.env.POSTGRES_BACKUP_URL?.trim() ||
		process.env.DATABASE_BACKUP_URL?.trim() ||
		process.env.FALLBACK_POSTGRES_URL?.trim() ||
		process.env.FALLBACK_DATABASE_URL?.trim() ||
		"",
);

const panelUrl = (
	readArg("--panel") ||
	process.env.PANEL_URL?.trim() ||
	process.env.DOCKYARD_PANEL_URL?.trim() ||
	agentFile.panelUrl?.trim() ||
	""
).replace(/\/+$/, "");

const agentToken =
	readArg("--token") ||
	process.env.AGENT_TOKEN?.trim() ||
	process.env.DOCKYARD_AGENT_TOKEN?.trim() ||
	agentFile.token?.trim() ||
	"";

const explicitRole = process.env.DOCKYARD_ROLE?.trim().toLowerCase();
const isAgentScript = process.argv[1]?.endsWith("agent.mjs");
const role =
	explicitRole === "agent" ||
	isAgentScript ||
	(!postgresUrl && Boolean(panelUrl || agentToken))
		? ("agent" as const)
		: ("panel" as const);

const password = process.env.DASHBOARD_PASSWORD ?? "";

if (role === "panel" && !password && production) {
	console.error(
		"[dockyard] DASHBOARD_PASSWORD is not set. Set it in the environment or .env file.",
	);
	process.exit(1);
}

if (role === "agent" && !agentToken) {
	console.error(
		"[dockyard-agent] AGENT_TOKEN is not set. Provide AGENT_TOKEN, --token, or dockyard-agent.json.",
	);
	process.exit(1);
}

const portInput =
	readArg("--port") ||
	(role === "agent" ? process.env.AGENT_PORT?.trim() : "") ||
	process.env.PORT?.trim() ||
	(agentFile.port ? String(agentFile.port) : "");

export const env = {
	appDir,
	production,
	role,
	port: Number.parseInt(
		portInput || (role === "agent" ? "4001" : "3000"),
		10,
	),
	host: process.env.HOST ?? "0.0.0.0",
	appName: process.env.APP_NAME?.trim() || "Dockyard",
	appDescription:
		process.env.APP_DESCRIPTION?.trim() || "Self-hosted bot runner",
	username: (process.env.DASHBOARD_USERNAME?.trim() || "admin").toLowerCase(),
	password: password || "admin",
	agentToken,
	panelUrl,
	postgresUrl,
	backupPostgresUrl,
	secret: process.env.BETTER_AUTH_SECRET?.trim() || "",
	encryptionKey: process.env.DOCKYARD_ENCRYPTION_KEY?.trim() || "",
	botsDir: path.resolve(
		readArg("--bots-dir") ||
			process.env.BOTS_DIR?.trim() ||
			agentFile.botsDir?.trim() ||
			(production ? "/var/lib/dockyard/bots" : path.join(appDir, ".bots")),
	),
	clientDir: path.resolve(
		process.env.CLIENT_DIR?.trim() || path.join(appDir, "dist/client"),
	),
	pythonBin: process.env.PYTHON_BIN?.trim() || "python3",
	goBin: process.env.GO_BIN?.trim() || "go",
	nodeBin: process.env.NODE_BIN?.trim() || process.execPath,
};

export const hashToken = (token: string) =>
	createHash("sha256").update(token).digest("hex");

if (role === "panel" && !env.postgresUrl) {
	console.error(
		"[dockyard] POSTGRES_URL (or DATABASE_URL) is not set. Point it at a Postgres database.",
	);
	process.exit(1);
}
