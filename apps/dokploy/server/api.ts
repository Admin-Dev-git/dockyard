import { spawnSync } from "node:child_process";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import packageInfo from "../package.json";
import { env } from "./env";
import {
	checkCredentials,
	clearSessionCookie,
	createSessionToken,
	getSession,
	setSessionCookie,
} from "./auth";
import { HttpError, methodNotAllowed, readJson, sendJson } from "./http";
import { execInBot } from "./bots/exec";
import { clearLog, invalidateRedactor, readLog } from "./bots/log";
import {
	enrichBotsWithTelemetry,
	enrichBotWithTelemetry,
	removeBot,
	restartAllRunningBots,
	restartBot,
	startAllBots,
	startBot,
	stopAllRunningBots,
	stopBot,
} from "./bots/runner";
import { getDatabaseHealth, pingDatabase } from "./db";
import {
	createRedactor,
	envEntriesToRecord,
	hasExplicitEncryptionKey,
	isValidEnvKey,
	parseEnvEntries,
	serializeEnvEntries,
	shredAndRemoveDir,
} from "./bots/secrets";
import {
	inspectRepo,
	normalizeGitToken,
	normalizeSshKey,
	prepareSource,
} from "./bots/source";
import { generateSshKeyPair } from "./bots/ssh";
import * as store from "./bots/store";
import {
	DEFAULT_ENTRYPOINT,
	RESTART_POLICIES,
	type RestartPolicy,
	RUNTIMES,
	type Runtime,
	type SourceInput,
} from "./bots/types";
import { upgradeAllBots, upgradeBot } from "./bots/upgrade";

const PACKAGE_VERSION = packageInfo.version;

type RuntimeInfo = { available: boolean; version: string | null };
let runtimeCache: { at: number; value: Record<Runtime, RuntimeInfo> } | null =
	null;

const probe = (bin: string, args: string[]): string | null => {
	try {
		const result = spawnSync(bin, args, { encoding: "utf8", timeout: 5000 });
		if (result.status !== 0) return null;
		const text = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();
		return text.split("\n")[0]?.trim() || bin;
	} catch {
		return null;
	}
};

const detectRuntimes = (): Record<Runtime, RuntimeInfo> => {
	if (runtimeCache && Date.now() - runtimeCache.at < 60_000) {
		return runtimeCache.value;
	}
	const value = {
		python: (() => {
			const version = probe(env.pythonBin, ["--version"]);
			return { available: !!version, version };
		})(),
		go: (() => {
			const version = probe(env.goBin, ["version"]);
			return { available: !!version, version };
		})(),
		node: (() => {
			const version = probe(env.nodeBin, ["--version"]);
			return { available: !!version, version };
		})(),
	};
	runtimeCache = { at: Date.now(), value };
	return value;
};

const asRecord = (value: unknown): Record<string, unknown> =>
	value && typeof value === "object" ? (value as Record<string, unknown>) : {};

const validateEntrypoint = (value: unknown) => {
	const entry = String(value ?? "").trim();
	if (!entry) return "";
	if (entry.length > 240)
		throw new HttpError(400, "Entrypoint path is too long");
	if (entry.includes("\\") || entry.startsWith("/") || entry.includes("\0")) {
		throw new HttpError(400, "Entrypoint must be a relative file path");
	}
	if (
		entry
			.split("/")
			.some((part) => !part || part === "." || part === "..")
	) {
		throw new HttpError(400, "Entrypoint must be a relative file path");
	}
	return entry;
};

const parseEnvInput = (
	input: Record<string, unknown>,
	existingRecord?: Record<string, string>,
): string => {
	if (Array.isArray(input.variables)) {
		const entries: { key: string; value: string }[] = [];
		for (const item of input.variables) {
			const row = asRecord(item);
			const key = String(row.key ?? "").trim();
			if (!key) continue;
			if (!isValidEnvKey(key)) {
				throw new HttpError(
					400,
					`Invalid variable name "${key}". Use letters, numbers, and underscores only.`,
				);
			}
			const value =
				row.keepExisting === true && existingRecord && key in existingRecord
					? (existingRecord[key] ?? "")
					: String(row.value ?? "");
			if (value.includes("\0")) {
				throw new HttpError(
					400,
					`Variable "${key}" contains invalid characters`,
				);
			}
			entries.push({ key, value });
		}
		const serialized = serializeEnvEntries(entries);
		if (serialized.length > 50_000) {
			throw new HttpError(400, "Environment variables are too large");
		}
		return serialized;
	}

	const envText = String(input.env ?? "");
	if (envText.length > 50_000) {
		throw new HttpError(400, "Environment variables are too large");
	}
	if (envText.includes("\0")) {
		throw new HttpError(400, "Environment variables contain invalid characters");
	}
	return serializeEnvEntries(parseEnvEntries(envText));
};

const parseCreateInput = (body: unknown) => {
	const input = asRecord(body);
	const name = String(input.name ?? "").trim();
	if (!name) throw new HttpError(400, "Service name is required");
	if (name.length > 80) throw new HttpError(400, "Service name is too long");

	const runtime = String(input.runtime ?? "") as Runtime;
	if (!RUNTIMES.includes(runtime)) {
		throw new HttpError(400, "Runtime must be python, go or node");
	}

	const source = asRecord(input.source);
	const sourceType = String(source.type ?? "");
	if (sourceType !== "git" && sourceType !== "files") {
		throw new HttpError(
			400,
			"Source must be a git repository or uploaded files",
		);
	}

	const entrypoint = validateEntrypoint(input.entrypoint);
	const startCommand = String(input.startCommand ?? "").trim();
	if (startCommand.length > 2000) {
		throw new HttpError(400, "Start command is too long");
	}
	if (startCommand.includes("\0")) {
		throw new HttpError(400, "Start command contains invalid characters");
	}
	const envText = parseEnvInput(input);
	const rawPolicy = input.restartPolicy
		? String(input.restartPolicy)
		: "on-failure";
	if (!RESTART_POLICIES.includes(rawPolicy as RestartPolicy)) {
		throw new HttpError(
			400,
			"Restart policy must be never, on-failure, or always",
		);
	}
	const restartPolicy = rawPolicy as RestartPolicy;
	const syncEnvFile = input.syncEnvFile !== false;

	if (sourceType === "git") {
		return {
			name,
			runtime,
			entrypoint,
			startCommand: startCommand || undefined,
			envText,
			syncEnvFile,
			restartPolicy,
			source: {
				type: "git",
				url: String(source.url ?? "").trim(),
				branch: source.branch ? String(source.branch).trim() : undefined,
				sshKey: source.sshKey ? String(source.sshKey) : undefined,
				token: source.token ? String(source.token) : undefined,
			} satisfies SourceInput,
		};
	}

	const files = Array.isArray(source.files) ? source.files : [];
	return {
		name,
		runtime,
		entrypoint,
		startCommand: startCommand || undefined,
		envText,
		syncEnvFile,
		restartPolicy,
		source: {
			type: "files",
			files: files.map((file) => {
				const record = asRecord(file);
				return {
					path: String(record.path ?? ""),
					content: String(record.content ?? ""),
					encoding:
						record.encoding === "base64"
							? ("base64" as const)
							: ("utf8" as const),
				};
			}),
		} satisfies SourceInput,
	};
};

const requireBot = async (id: string) => {
	const bot = await store.getBot(id);
	if (!bot) throw new HttpError(404, "Service not found");
	return enrichBotWithTelemetry(bot);
};

const route = async (
	req: IncomingMessage,
	res: ServerResponse,
	url: URL,
) => {
	const method = req.method ?? "GET";
	const segments = url.pathname
		.replace(/^\/api\/?/, "")
		.split("/")
		.filter(Boolean);

	if (segments.length === 1 && segments[0] === "health" && method === "GET") {
		const dbOk = await pingDatabase();
		return sendJson(res, dbOk ? 200 : 503, {
			ok: dbOk,
			db: dbOk ? "connected" : "unreachable",
		});
	}

	if (segments.length === 1 && segments[0] === "session" && method === "GET") {
		const session = getSession(req);
		return sendJson(res, 200, {
			authenticated: !!session,
			username: session?.username ?? null,
			appName: env.appName,
			appDescription: env.appDescription,
			version: PACKAGE_VERSION,
		});
	}

	if (segments.length === 1 && segments[0] === "login" && method === "POST") {
		const body = asRecord(await readJson(req, 64 * 1024));
		if (!checkCredentials(body.username, body.password)) {
			throw new HttpError(401, "Invalid username or password");
		}
		setSessionCookie(req, res, createSessionToken());
		return sendJson(res, 200, {
			username: env.username,
			appName: env.appName,
			appDescription: env.appDescription,
			version: PACKAGE_VERSION,
		});
	}

	if (segments.length === 1 && segments[0] === "logout" && method === "POST") {
		clearSessionCookie(res);
		return sendJson(res, 200, { ok: true });
	}

	const session = getSession(req);
	if (!session) throw new HttpError(401, "Sign in first");

	if (segments.length === 1 && segments[0] === "runtimes" && method === "GET") {
		return sendJson(res, 200, detectRuntimes());
	}

	if (
		segments.length === 2 &&
		segments[0] === "db" &&
		segments[1] === "health" &&
		method === "GET"
	) {
		return sendJson(res, 200, await getDatabaseHealth());
	}

	if (segments.length === 2 && segments[0] === "runner" && method === "POST") {
		if (segments[1] === "start-all") {
			return sendJson(res, 200, await startAllBots());
		}
		if (segments[1] === "stop-all") {
			return sendJson(res, 200, await stopAllRunningBots());
		}
		if (segments[1] === "restart-all") {
			return sendJson(res, 200, await restartAllRunningBots());
		}
	}

	if (segments.length === 1 && segments[0] === "security" && method === "GET") {
		const bots = await store.listBots();
		return sendJson(res, 200, {
			algorithm: "AES-256-GCM",
			explicitKeyConfigured: hasExplicitEncryptionKey(),
			privateServices: true,
			directoryMode: "0700",
			logRedaction: true,
			diskEnvFiles: false,
			secureShredOnDelete: true,
			serviceCount: bots.length,
			encryptedVariableCount: bots.reduce(
				(sum, item) => sum + item.variableCount,
				0,
			),
		});
	}

	if (
		segments.length === 2 &&
		segments[0] === "ssh" &&
		segments[1] === "keypair" &&
		method === "POST"
	) {
		return sendJson(res, 200, await generateSshKeyPair());
	}

	if (
		segments.length === 2 &&
		segments[0] === "git" &&
		segments[1] === "inspect" &&
		method === "POST"
	) {
		const body = asRecord(await readJson(req, 64 * 1024));
		return sendJson(
			res,
			200,
			await inspectRepo({
				url: String(body.url ?? "").trim(),
				branch: body.branch ? String(body.branch) : undefined,
				sshKey: body.sshKey ? String(body.sshKey) : undefined,
				token: body.token ? String(body.token) : undefined,
			}),
		);
	}

	if (segments.length === 1 && segments[0] === "bots") {
		if (method === "GET") {
			return sendJson(res, 200, enrichBotsWithTelemetry(await store.listBots()));
		}
		if (method === "POST") {
			const input = parseCreateInput(await readJson(req));
			const bot = await (async () => {
				const id = crypto.randomUUID().replaceAll("-", "").slice(0, 12);
				try {
					const prepared = await prepareSource(id, input.source, input.runtime);
					const entrypoint =
						input.entrypoint ||
						prepared.entrypoint ||
						DEFAULT_ENTRYPOINT[input.runtime];
					const startCommand =
						input.startCommand ??
						(!input.entrypoint ? prepared.startCommand : null);
					const sshKey =
						input.source.type === "git"
							? normalizeSshKey(input.source.sshKey) || null
							: null;
					const gitToken =
						input.source.type === "git"
							? (prepared.effectiveToken ??
								(normalizeGitToken(input.source.token) || null))
							: null;
					return await store.insertBot({
						id,
						name: input.name,
						runtime: input.runtime,
						sourceType: input.source.type,
						entrypoint,
						startCommand,
						gitUrl:
							input.source.type === "git"
								? (prepared.cleanUrl ?? input.source.url)
								: null,
						gitBranch:
							input.source.type === "git"
								? (prepared.branch ?? input.source.branch ?? null)
								: null,
						gitSshKey: sshKey,
						gitToken,
						env: input.envText,
						syncEnvFile: input.syncEnvFile,
						restartPolicy: input.restartPolicy,
					});
				} catch (error) {
					await shredAndRemoveDir(path.join(env.botsDir, id));
					if (store.isUniqueViolation(error)) {
						throw new HttpError(409, "A service with that name already exists");
					}
					throw error;
				}
			})();
			await startBot(bot);
			return sendJson(
				res,
				201,
				enrichBotWithTelemetry((await store.getBot(bot.id)) ?? bot),
			);
		}
		throw methodNotAllowed();
	}

	if (
		segments.length === 2 &&
		segments[0] === "bots" &&
		segments[1] === "upgrade" &&
		method === "POST"
	) {
		return sendJson(res, 200, await upgradeAllBots());
	}

	if (segments.length >= 2 && segments[0] === "bots") {
		const id = segments[1] ?? "";
		const bot = await requireBot(id);

		if (segments.length === 2) {
			if (method === "GET") return sendJson(res, 200, bot);
			if (method === "PATCH") {
				const body = asRecord(await readJson(req, 64 * 1024));
				const patch: {
					name?: string;
					entrypoint?: string;
					startCommand?: string | null;
					gitBranch?: string | null;
					syncEnvFile?: boolean;
					restartPolicy?: RestartPolicy;
				} = {};
				if (body.name !== undefined) {
					const name = String(body.name).trim();
					if (!name) throw new HttpError(400, "Service name is required");
					if (name.length > 80)
						throw new HttpError(400, "Service name is too long");
					patch.name = name;
				}
				if (body.entrypoint !== undefined) {
					const entrypoint = validateEntrypoint(body.entrypoint);
					if (!entrypoint)
						throw new HttpError(400, "Entrypoint cannot be empty");
					patch.entrypoint = entrypoint;
				}
				if (body.startCommand !== undefined) {
					const cmd = String(body.startCommand ?? "").trim();
					if (cmd.length > 2000)
						throw new HttpError(400, "Start command is too long");
					if (cmd.includes("\0"))
						throw new HttpError(400, "Start command contains invalid characters");
					patch.startCommand = cmd || null;
				}
				if (body.gitBranch !== undefined && bot.sourceType === "git") {
					const branch = String(body.gitBranch ?? "").trim();
					if (branch.length > 120)
						throw new HttpError(400, "Git branch name is too long");
					patch.gitBranch = branch || null;
				}
				if (body.restartPolicy !== undefined) {
					const rawPolicy = String(body.restartPolicy);
					if (!RESTART_POLICIES.includes(rawPolicy as RestartPolicy)) {
						throw new HttpError(
							400,
							"Restart policy must be never, on-failure, or always",
						);
					}
					patch.restartPolicy = rawPolicy as RestartPolicy;
				}
				if (typeof body.syncEnvFile === "boolean") {
					patch.syncEnvFile = body.syncEnvFile;
				}
				try {
					const updated = await store.updateBotSettings(id, patch);
					return sendJson(res, 200, enrichBotWithTelemetry(updated));
				} catch (error) {
					if (store.isUniqueViolation(error)) {
						throw new HttpError(409, "A service with that name already exists");
					}
					throw error;
				}
			}
			if (method === "DELETE") {
				await removeBot(id);
				return sendJson(res, 200, { ok: true });
			}
			throw methodNotAllowed();
		}

		if (
			segments.length === 3 &&
			segments[2] === "variables" &&
			method === "PUT"
		) {
			const body = asRecord(await readJson(req, 256 * 1024));
			const currentText = await store.getBotEnvText(id);
			const existingRecord = envEntriesToRecord(parseEnvEntries(currentText));
			const envText = parseEnvInput(body, existingRecord);
			const updated = await store.updateBotEnv(id, envText);
			invalidateRedactor(id);
			if (body.restart === true) {
				await restartBot(updated);
				return sendJson(res, 200, (await store.getBot(id)) ?? updated);
			}
			return sendJson(res, 200, updated);
		}

		if (
			segments.length === 4 &&
			segments[2] === "variables" &&
			segments[3] === "reveal" &&
			method === "POST"
		) {
			const body = asRecord(await readJson(req, 16 * 1024));
			const key = String(body.key ?? "").trim();
			if (!key) throw new HttpError(400, "Variable key is required");
			const envText = await store.getBotEnvText(id);
			const record = envEntriesToRecord(parseEnvEntries(envText));
			if (!(key in record)) {
				throw new HttpError(404, "Variable not found");
			}
			return sendJson(res, 200, { key, value: record[key] ?? "" });
		}

		if (segments.length === 3 && segments[2] === "start" && method === "POST") {
			await startBot(bot);
			return sendJson(res, 200, await requireBot(id));
		}
		if (segments.length === 3 && segments[2] === "stop" && method === "POST") {
			await stopBot(id);
			return sendJson(res, 200, await requireBot(id));
		}
		if (
			segments.length === 3 &&
			segments[2] === "restart" &&
			method === "POST"
		) {
			await restartBot(bot);
			return sendJson(res, 200, await requireBot(id));
		}
		if (segments.length === 3 && segments[2] === "logs") {
			if (method === "GET") {
				const cursor = Number.parseInt(
					url.searchParams.get("cursor") ?? "0",
					10,
				);
				return sendJson(
					res,
					200,
					await readLog(
						id,
						Number.isFinite(cursor) && cursor > 0 ? cursor : 0,
					),
				);
			}
			if (method === "DELETE") {
				await clearLog(id);
				return sendJson(res, 200, { ok: true });
			}
			throw methodNotAllowed();
		}
		if (
			segments.length === 3 &&
			segments[2] === "upgrade" &&
			method === "POST"
		) {
			return sendJson(res, 200, await upgradeBot(bot));
		}
		if (segments.length === 3 && segments[2] === "exec" && method === "POST") {
			const body = asRecord(await readJson(req, 64 * 1024));
			return execInBot(req, res, bot, body.command);
		}
	}

	throw new HttpError(404, "Not found");
};

export const handleApi = async (
	req: IncomingMessage,
	res: ServerResponse,
	url: URL,
) => {
	try {
		await route(req, res, url);
	} catch (error) {
		if (error instanceof HttpError) {
			return sendJson(res, error.status, { error: error.message });
		}
		const safeRedact = createRedactor();
		const msg = error instanceof Error ? safeRedact(error.message) : "Unknown error";
		console.error("[dockyard] API error:", msg);
		return sendJson(res, 500, { error: "Internal server error" });
	}
};
