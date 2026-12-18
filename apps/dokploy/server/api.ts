import { randomBytes } from "node:crypto";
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
	type AgentBotSnapshot,
	handleReverseExecStream,
	handleReversePoll,
	handleReverseRegister,
	handleReverseReply,
	normalizeServerUrl,
	pingServerNode,
	probeRawAgent,
	remoteClearLog,
	remoteExecInBot,
	remoteInspectRepo,
	remotePrepareSource,
	remoteReadLog,
} from "./bots/remote";
import {
	enrichBotsWithTelemetry,
	enrichSingleBotWithTelemetry,
	moveBot,
	removeBot,
	restartAllRunningBots,
	restartBot,
	startAllBots,
	startBot,
	stopAllRunningBots,
	stopBot,
} from "./bots/runner";
import {
	getDatabaseHealth,
	pingDatabase,
	removeBackupDatabase,
	saveBackupDatabaseUrl,
	switchDatabaseTarget,
	syncBackupDatabase,
	testTcpDatabaseConnection,
} from "./db";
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
	extractGitCredentialsFromUrl,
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
import { detectRuntimes } from "./runtimes";
import * as serverStore from "./servers/store";
import { getNodeResources } from "./system";

const PACKAGE_VERSION = packageInfo.version;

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
	const serverId = input.serverId ? String(input.serverId).trim() : null;

	if (sourceType === "git") {
		return {
			name,
			runtime,
			entrypoint,
			startCommand: startCommand || undefined,
			envText,
			syncEnvFile,
			restartPolicy,
			serverId,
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
		serverId,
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
	return enrichSingleBotWithTelemetry(bot);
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

	if (segments.length === 2 && segments[0] === "agent-link") {
		if (method !== "POST") throw methodNotAllowed();
		const header = req.headers.authorization ?? "";
		const rawToken = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
		if (!rawToken) throw new HttpError(401, "Missing worker bearer token");
		const worker = await serverStore.findServerByToken(rawToken);
		if (!worker) throw new HttpError(401, "Invalid worker token");

		const action = segments[1];
		if (action === "register") {
			const body = asRecord(await readJson(req, 512 * 1024));
			await handleReverseRegister(
				worker.id,
				body as Parameters<typeof handleReverseRegister>[1],
			);
			return sendJson(res, 200, { ok: true, serverId: worker.id });
		}
		if (action === "poll") {
			const body = asRecord(await readJson(req, 512 * 1024));
			const bots =
				body.bots && typeof body.bots === "object"
					? (body.bots as Record<string, AgentBotSnapshot>)
					: undefined;
			const osInfo =
				typeof body.osInfo === "string" ? body.osInfo : undefined;
			const resources =
				body.resources && typeof body.resources === "object"
					? (body.resources as Parameters<
							typeof handleReverseRegister
						>[1]["resources"])
					: undefined;
			const jobs = await handleReversePoll(worker.id, bots, {
				osInfo,
				resources,
			});
			return sendJson(res, 200, { jobs });
		}
		if (action === "reply") {
			const body = asRecord(await readJson(req, 4 * 1024 * 1024));
			handleReverseReply(body as Parameters<typeof handleReverseReply>[0]);
			return sendJson(res, 200, { ok: true });
		}
		if (action === "exec-stream") {
			const jobId = url.searchParams.get("jobId")?.trim() ?? "";
			if (!jobId) throw new HttpError(400, "Missing jobId");
			await handleReverseExecStream(req, jobId);
			return sendJson(res, 200, { ok: true });
		}
		throw new HttpError(404, "Unknown agent-link endpoint");
	}

	const session = getSession(req);
	if (!session) throw new HttpError(401, "Sign in first");

	if (segments.length === 1 && segments[0] === "runtimes" && method === "GET") {
		return sendJson(res, 200, detectRuntimes());
	}

	if (segments.length === 1 && segments[0] === "system" && method === "GET") {
		return sendJson(res, 200, getNodeResources(env.botsDir));
	}

	if (
		segments.length === 2 &&
		segments[0] === "db" &&
		segments[1] === "health" &&
		method === "GET"
	) {
		return sendJson(res, 200, await getDatabaseHealth());
	}

	if (
		segments.length === 3 &&
		segments[0] === "db" &&
		segments[1] === "backup" &&
		segments[2] === "test" &&
		method === "POST"
	) {
		const body = asRecord(await readJson(req, 16 * 1024));
		return sendJson(
			res,
			200,
			await testTcpDatabaseConnection(String(body.url ?? "")),
		);
	}

	if (segments.length === 2 && segments[0] === "db" && segments[1] === "backup") {
		if (method === "POST") {
			const body = asRecord(await readJson(req, 16 * 1024));
			try {
				return sendJson(
					res,
					200,
					await saveBackupDatabaseUrl(String(body.url ?? "")),
				);
			} catch (error) {
				throw new HttpError(
					400,
					error instanceof Error ? error.message : "Invalid backup database URL",
				);
			}
		}
		if (method === "DELETE") {
			return sendJson(res, 200, await removeBackupDatabase());
		}
	}

	if (
		segments.length === 3 &&
		segments[0] === "db" &&
		segments[1] === "backup" &&
		segments[2] === "sync" &&
		method === "POST"
	) {
		return sendJson(res, 200, await syncBackupDatabase());
	}

	if (
		segments.length === 2 &&
		segments[0] === "db" &&
		segments[1] === "failover" &&
		method === "POST"
	) {
		const body = asRecord(await readJson(req, 4096));
		const target = body.target === "main" ? "main" : "backup";
		try {
			return sendJson(res, 200, await switchDatabaseTarget(target));
		} catch (error) {
			throw new HttpError(
				400,
				error instanceof Error ? error.message : "Could not switch database",
			);
		}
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
		const inspectInput = {
			url: String(body.url ?? "").trim(),
			branch: body.branch ? String(body.branch) : undefined,
			sshKey: body.sshKey ? String(body.sshKey) : undefined,
			token: body.token ? String(body.token) : undefined,
		};
		const serverId = body.serverId ? String(body.serverId).trim() : null;
		return sendJson(
			res,
			200,
			serverId
				? await remoteInspectRepo(serverId, inspectInput)
				: await inspectRepo(inspectInput),
		);
	}

	if (
		segments.length === 2 &&
		segments[0] === "servers" &&
		segments[1] === "generate-token" &&
		method === "POST"
	) {
		return sendJson(res, 200, {
			token: `dk_agent_${randomBytes(24).toString("hex")}`,
		});
	}

	if (segments.length === 1 && segments[0] === "servers") {
		if (method === "GET") {
			return sendJson(res, 200, await serverStore.listServers());
		}
		if (method === "POST") {
			const body = asRecord(await readJson(req, 32 * 1024));
			const name = String(body.name ?? "").trim();
			if (!name) throw new HttpError(400, "Server name is required");
			if (name.length > 60) throw new HttpError(400, "Server name is too long");
			const mode = body.mode === "outbound" ? "outbound" : "direct";
			const url = mode === "outbound" ? "" : normalizeServerUrl(body.url);
			const token = String(body.token ?? "").trim();
			if (!token || token.length < 12) {
				throw new HttpError(
					400,
					"Agent token must be at least 12 characters",
				);
			}
			const probe = mode === "outbound" ? null : await probeRawAgent(url, token);
			const id = crypto.randomUUID().replaceAll("-", "").slice(0, 12);
			try {
				const node = await serverStore.insertServer({
					id,
					name,
					mode,
					url,
					token,
					status: probe ? (probe.online ? "online" : "offline") : "unknown",
					osInfo: probe?.osInfo ?? null,
					runtimes: probe?.runtimes ?? null,
					resources: probe?.resources ?? null,
					lastError: probe
						? probe.error
						: "Waiting for worker agent to connect outbound",
					lastSeenAt: probe?.online ? new Date() : null,
				});
				return sendJson(res, 201, node);
			} catch (error) {
				if (store.isUniqueViolation(error)) {
					throw new HttpError(409, "A server with that name already exists");
				}
				throw error;
			}
		}
		throw methodNotAllowed();
	}

	if (segments.length >= 2 && segments[0] === "servers") {
		const serverId = segments[1] ?? "";
		const existing = await serverStore.getServer(serverId);
		if (!existing) throw new HttpError(404, "Server not found");

		if (segments.length === 2) {
			if (method === "GET") return sendJson(res, 200, existing);
			if (method === "PATCH") {
				const body = asRecord(await readJson(req, 32 * 1024));
				const patch: { name?: string; url?: string; token?: string } = {};
				if (body.name !== undefined) {
					const name = String(body.name).trim();
					if (!name) throw new HttpError(400, "Server name is required");
					patch.name = name;
				}
				if (body.url !== undefined && existing.mode === "direct") {
					patch.url = normalizeServerUrl(body.url);
				}
				if (body.token !== undefined) {
					const tok = String(body.token).trim();
					if (tok) patch.token = tok;
				}
				try {
					await serverStore.updateServerConfig(serverId, patch);
					return sendJson(
						res,
						200,
						(await pingServerNode(serverId)) ?? existing,
					);
				} catch (error) {
					if (store.isUniqueViolation(error)) {
						throw new HttpError(409, "A server with that name already exists");
					}
					throw error;
				}
			}
			if (method === "DELETE") {
				const botCount = await serverStore.countBotsOnServer(serverId);
				if (botCount > 0) {
					throw new HttpError(
						409,
						`Delete the ${botCount} service${botCount === 1 ? "" : "s"} on this server before removing it`,
					);
				}
				await serverStore.deleteServerRow(serverId);
				return sendJson(res, 200, { ok: true });
			}
			throw methodNotAllowed();
		}

		if (
			segments.length === 3 &&
			segments[2] === "ping" &&
			method === "POST"
		) {
			const updated = await pingServerNode(serverId);
			return sendJson(res, 200, updated ?? existing);
		}
	}

	if (segments.length === 1 && segments[0] === "bots") {
		if (method === "GET") {
			return sendJson(
				res,
				200,
				await enrichBotsWithTelemetry(await store.listBots()),
			);
		}
		if (method === "POST") {
			const input = parseCreateInput(await readJson(req));
			if (input.serverId) {
				const target = await serverStore.getServer(input.serverId);
				if (!target) {
					throw new HttpError(404, "Selected target server not found");
				}
			}
			const bot = await (async () => {
				const id = crypto.randomUUID().replaceAll("-", "").slice(0, 12);
				try {
					const prepared = input.serverId
						? await remotePrepareSource(
								input.serverId,
								id,
								input.source,
								input.runtime,
							)
						: await prepareSource(id, input.source, input.runtime);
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
					const urlInfo =
						input.source.type === "git"
							? extractGitCredentialsFromUrl(input.source.url)
							: null;
					const gitToken =
						input.source.type === "git"
							? (prepared.effectiveToken ??
								urlInfo?.embeddedToken ??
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
								? (prepared.cleanUrl ?? urlInfo?.cleanUrl ?? input.source.url)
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
						serverId: input.serverId,
					});
				} catch (error) {
					if (!input.serverId) {
						await shredAndRemoveDir(path.join(env.botsDir, id));
					}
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
				await enrichSingleBotWithTelemetry((await store.getBot(bot.id)) ?? bot),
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
					return sendJson(res, 200, await enrichSingleBotWithTelemetry(updated));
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
				return sendJson(
					res,
					200,
					await enrichSingleBotWithTelemetry((await store.getBot(id)) ?? updated),
				);
			}
			return sendJson(res, 200, await enrichSingleBotWithTelemetry(updated));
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
				const safeCursor =
					Number.isFinite(cursor) && cursor > 0 ? cursor : 0;
				return sendJson(
					res,
					200,
					bot.serverId
						? await remoteReadLog(bot, safeCursor)
						: await readLog(id, safeCursor),
				);
			}
			if (method === "DELETE") {
				if (bot.serverId) await remoteClearLog(bot);
				else await clearLog(id);
				return sendJson(res, 200, { ok: true });
			}
			throw methodNotAllowed();
		}
		if (
			segments.length === 3 &&
			segments[2] === "upgrade" &&
			method === "POST"
		) {
			return sendJson(
				res,
				200,
				await enrichSingleBotWithTelemetry(await upgradeBot(bot)),
			);
		}
		if (
			segments.length === 3 &&
			segments[2] === "move" &&
			method === "POST"
		) {
			const body = asRecord(await readJson(req, 16 * 1024));
			const targetServerId = body.serverId
				? String(body.serverId).trim()
				: null;
			return sendJson(res, 200, await moveBot(bot, targetServerId));
		}
		if (segments.length === 3 && segments[2] === "exec" && method === "POST") {
			const body = asRecord(await readJson(req, 64 * 1024));
			return bot.serverId
				? remoteExecInBot(req, res, bot, body.command)
				: execInBot(req, res, bot, body.command);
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
