import { spawnSync } from "node:child_process";
import { rm } from "node:fs/promises";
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
import { readLog } from "./bots/log";
import {
	removeBot,
	restartBot,
	startBot,
	stopBot,
} from "./bots/runner";
import {
	inspectRepo,
	normalizeSshKey,
	prepareSource,
} from "./bots/source";
import { generateSshKeyPair } from "./bots/ssh";
import * as store from "./bots/store";
import {
	DEFAULT_ENTRYPOINT,
	RUNTIMES,
	type Runtime,
	type SourceInput,
} from "./bots/types";
import { upgradeAllBots, upgradeBot } from "./bots/upgrade";

const PACKAGE_VERSION = packageInfo.version;

type RuntimeInfo = { available: boolean; version: string | null };
let runtimeCache: { at: number; value: Record<Runtime, RuntimeInfo> } | null = null;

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
	if (entry.length > 240) throw new HttpError(400, "Entrypoint path is too long");
	if (entry.includes("\\") || entry.startsWith("/") || entry.includes("\0")) {
		throw new HttpError(400, "Entrypoint must be a relative file path");
	}
	if (entry.split("/").some((part) => !part || part === "." || part === "..")) {
		throw new HttpError(400, "Entrypoint must be a relative file path");
	}
	return entry;
};

const parseCreateInput = (body: unknown) => {
	const input = asRecord(body);
	const name = String(input.name ?? "").trim();
	if (!name) throw new HttpError(400, "Bot name is required");
	if (name.length > 80) throw new HttpError(400, "Bot name is too long");

	const runtime = String(input.runtime ?? "") as Runtime;
	if (!RUNTIMES.includes(runtime)) {
		throw new HttpError(400, "Runtime must be python, go or node");
	}

	const source = asRecord(input.source);
	const sourceType = String(source.type ?? "");
	if (sourceType !== "git" && sourceType !== "files") {
		throw new HttpError(400, "Source must be a git repository or uploaded files");
	}

	const entrypoint = validateEntrypoint(input.entrypoint);
	const startCommand = String(input.startCommand ?? "").trim();
	if (startCommand.length > 2000) {
		throw new HttpError(400, "Start command is too long");
	}
	if (startCommand.includes("\0")) {
		throw new HttpError(400, "Start command contains invalid characters");
	}
	const envText = String(input.env ?? "");
	if (envText.length > 20_000) {
		throw new HttpError(400, "Environment variables are too large");
	}

	if (sourceType === "git") {
		return {
			name,
			runtime,
			entrypoint,
			startCommand: startCommand || undefined,
			envText,
			source: {
				type: "git",
				url: String(source.url ?? "").trim(),
				branch: source.branch ? String(source.branch).trim() : undefined,
				sshKey: source.sshKey ? String(source.sshKey) : undefined,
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
		source: {
			type: "files",
			files: files.map((file) => {
				const record = asRecord(file);
				return {
					path: String(record.path ?? ""),
					content: String(record.content ?? ""),
					encoding: record.encoding === "base64" ? ("base64" as const) : ("utf8" as const),
				};
			}),
		} satisfies SourceInput,
	};
};

const requireBot = async (id: string) => {
	const bot = await store.getBot(id);
	if (!bot) throw new HttpError(404, "Bot not found");
	return bot;
};

const route = async (
	req: IncomingMessage,
	res: ServerResponse,
	url: URL,
) => {
	const method = req.method ?? "GET";
	const segments = url.pathname.replace(/^\/api\/?/, "").split("/").filter(Boolean);

	if (segments.length === 1 && segments[0] === "health" && method === "GET") {
		return sendJson(res, 200, { ok: true });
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
			}),
		);
	}

	if (segments.length === 1 && segments[0] === "bots") {
		if (method === "GET") {
			return sendJson(res, 200, await store.listBots());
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
					return await store.insertBot({
						id,
						name: input.name,
						runtime: input.runtime,
						sourceType: input.source.type,
						entrypoint,
						startCommand,
						gitUrl: input.source.type === "git" ? input.source.url : null,
						gitBranch:
							input.source.type === "git"
								? (prepared.branch ?? input.source.branch ?? null)
								: null,
						gitSshKey: sshKey,
						env: input.envText,
					});
				} catch (error) {
					await rm(path.join(env.botsDir, id), { recursive: true, force: true });
					if (store.isUniqueViolation(error)) {
						throw new HttpError(409, "A bot with that name already exists");
					}
					throw error;
				}
			})();
			await startBot(bot);
			return sendJson(res, 201, (await store.getBot(bot.id)) ?? bot);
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
			if (method === "DELETE") {
				await removeBot(id);
				return sendJson(res, 200, { ok: true });
			}
			throw methodNotAllowed();
		}

		if (segments.length === 3 && segments[2] === "start" && method === "POST") {
			await startBot(bot);
			return sendJson(res, 200, await requireBot(id));
		}
		if (segments.length === 3 && segments[2] === "stop" && method === "POST") {
			await stopBot(id);
			return sendJson(res, 200, await requireBot(id));
		}
		if (segments.length === 3 && segments[2] === "restart" && method === "POST") {
			await restartBot(bot);
			return sendJson(res, 200, await requireBot(id));
		}
		if (segments.length === 3 && segments[2] === "logs" && method === "GET") {
			const cursor = Number.parseInt(url.searchParams.get("cursor") ?? "0", 10);
			return sendJson(
				res,
				200,
				await readLog(id, Number.isFinite(cursor) && cursor > 0 ? cursor : 0),
			);
		}
		if (segments.length === 3 && segments[2] === "upgrade" && method === "POST") {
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
		console.error("[dockyard] API error:", error);
		return sendJson(res, 500, { error: "Internal server error" });
	}
};
