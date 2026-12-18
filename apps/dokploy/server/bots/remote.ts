import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { ReverseJob } from "../agent";
import { HttpError } from "../http";
import * as serverStore from "../servers/store";
import type { ServerRuntimes } from "../servers/store";
import type { NodeResources } from "../system";
import type { LogPage } from "./log";
import type { PreparedSource, RepoInspection } from "./source";
import * as store from "./store";
import type { Bot, BotStatus, Runtime, SourceInput } from "./types";

type AgentHealthResponse = {
	ok: boolean;
	version?: string;
	hostname?: string;
	osInfo?: string;
	resources?: NodeResources;
	runtimes?: ServerRuntimes;
	botCount?: number;
	runningCount?: number;
};

export type AgentBotSnapshot = {
	id: string;
	status: BotStatus;
	desiredState: "running" | "stopped";
	exitCode: number | null;
	lastError: string | null;
	startedAt: string | null;
	restartCount: number;
	pid: number | null;
	memoryBytes: number | null;
	autoRestartAt: string | null;
};

type RemoteTelemetry = {
	pid: number | null;
	memoryBytes: number | null;
	autoRestartAt: string | null;
};

const remoteTelemetry = new Map<string, RemoteTelemetry>();

// Outbound Reverse-Link state
const heldPolls = new Map<
	string,
	{ resolve: (jobs: ReverseJob[]) => void; timer: ReturnType<typeof setTimeout> }
>();
const queuedJobs = new Map<string, ReverseJob[]>();
const pendingReplies = new Map<
	string,
	{
		resolve: (data: unknown) => void;
		reject: (err: Error) => void;
		timer: ReturnType<typeof setTimeout>;
	}
>();
const pendingExecStreams = new Map<
	string,
	{
		res: ServerResponse;
		resolve: () => void;
		reject: (err: Error) => void;
		timer: ReturnType<typeof setTimeout>;
	}
>();
const lastReverseHeartbeat = new Map<string, number>();

export const getRemoteTelemetry = (botId: string): RemoteTelemetry | null =>
	remoteTelemetry.get(botId) ?? null;

export const clearRemoteTelemetry = (botId: string) => {
	remoteTelemetry.delete(botId);
};

export const normalizeServerUrl = (raw: unknown): string => {
	const text = String(raw ?? "").trim().replace(/\/+$/, "");
	if (!text) throw new HttpError(400, "Server URL is required");
	let parsed: URL;
	try {
		parsed = new URL(text);
	} catch {
		throw new HttpError(
			400,
			"Server URL must be a valid http:// or https:// address",
		);
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
		throw new HttpError(400, "Server URL must start with http:// or https://");
	}
	return `${parsed.origin}${parsed.pathname === "/" ? "" : parsed.pathname}`;
};

const requireServerAuth = async (serverId: string) => {
	const auth = await serverStore.getServerAuth(serverId);
	if (!auth) throw new HttpError(404, "Connected server not found");
	return auth;
};

const agentFetch = async (
	url: string,
	token: string,
	path: string,
	init?: RequestInit,
	timeoutMs = 30_000,
): Promise<Response> => {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutMs);
	timer.unref();
	try {
		return await fetch(`${url}${path}`, {
			...init,
			signal: init?.signal ?? controller.signal,
			headers: {
				authorization: `Bearer ${token}`,
				...(init?.body ? { "content-type": "application/json" } : {}),
				...init?.headers,
			},
		});
	} catch (error) {
		const message =
			error instanceof DOMException && error.name === "AbortError"
				? "Worker agent timed out"
				: error instanceof Error
					? error.message
					: "Cannot reach worker agent";
		throw new HttpError(502, `Worker agent unreachable: ${message}`);
	} finally {
		clearTimeout(timer);
	}
};

const enqueueReverseJob = (
	serverId: string,
	job: ReverseJob,
	timeoutMs = 30_000,
): Promise<unknown> => {
	const held = heldPolls.get(serverId);
	const recent = lastReverseHeartbeat.get(serverId);
	if (!held && (!recent || Date.now() - recent > 45_000)) {
		return Promise.reject(
			new HttpError(
				502,
				"Worker agent is offline (no active reverse-link connection)",
			),
		);
	}

	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => {
			pendingReplies.delete(job.jobId);
			reject(new HttpError(504, "Worker agent timed out responding to request"));
		}, timeoutMs);
		timer.unref();

		pendingReplies.set(job.jobId, { resolve, reject, timer });

		if (held) {
			clearTimeout(held.timer);
			heldPolls.delete(serverId);
			const existing = queuedJobs.get(serverId) ?? [];
			queuedJobs.delete(serverId);
			held.resolve([...existing, job]);
		} else {
			const list = queuedJobs.get(serverId) ?? [];
			list.push(job);
			queuedJobs.set(serverId, list);
		}
	});
};

const agentJson = async <T>(
	serverId: string,
	path: string,
	init?: RequestInit,
	timeoutMs = 30_000,
	reverseJob?: Omit<ReverseJob, "jobId">,
): Promise<T> => {
	const auth = await requireServerAuth(serverId);
	if (auth.mode === "outbound") {
		if (!reverseJob) {
			throw new HttpError(500, "Missing reverse job descriptor");
		}
		return (await enqueueReverseJob(
			serverId,
			{ jobId: randomUUID(), ...reverseJob },
			timeoutMs,
		)) as T;
	}

	let res: Response;
	try {
		res = await agentFetch(auth.url, auth.token, path, init, timeoutMs);
	} catch (error) {
		const msg = error instanceof Error ? error.message : "Unreachable";
		await serverStore
			.updateServerHealth(serverId, {
				status: "offline",
				lastError: msg,
			})
			.catch(() => {});
		throw error;
	}

	const isJson = res.headers.get("content-type")?.includes("application/json");
	const payload = isJson
		? ((await res.json()) as { error?: string } & T)
		: null;
	if (!res.ok) {
		throw new HttpError(
			res.status >= 400 && res.status < 500 ? res.status : 502,
			payload?.error ?? `Worker agent error (${res.status})`,
		);
	}
	return payload as T;
};

export const probeRawAgent = async (url: string, token: string) => {
	try {
		const res = await agentFetch(url, token, "/agent/health", undefined, 8000);
		const body = (await res.json().catch(() => null)) as
			| (AgentHealthResponse & { error?: string })
			| null;
		if (!res.ok || !body?.ok) {
			return {
				online: false as const,
				osInfo: null,
				runtimes: null,
				resources: null,
				error: body?.error ?? `HTTP ${res.status}`,
			};
		}
		return {
			online: true as const,
			osInfo: body.osInfo ?? body.hostname ?? "Connected Linux worker",
			runtimes: body.runtimes ?? null,
			resources: body.resources ?? null,
			error: null,
		};
	} catch (error) {
		return {
			online: false as const,
			osInfo: null,
			runtimes: null,
			resources: null,
			error:
				error instanceof Error ? error.message : "Could not reach worker agent",
		};
	}
};

export const pingServerNode = async (serverId: string) => {
	const auth = await requireServerAuth(serverId);
	if (auth.mode === "outbound") {
		const recent = lastReverseHeartbeat.get(serverId);
		const online = Boolean(
			heldPolls.has(serverId) || (recent && Date.now() - recent <= 45_000),
		);
		return serverStore.updateServerHealth(serverId, {
			status: online ? "online" : "offline",
			lastError: online ? null : "Waiting for outbound worker connection",
			...(online ? { lastSeenAt: new Date() } : {}),
		});
	}

	const probe = await probeRawAgent(auth.url, auth.token);
	return serverStore.updateServerHealth(serverId, {
		status: probe.online ? "online" : "offline",
		...(probe.online
			? {
					osInfo: probe.osInfo,
					runtimes: probe.runtimes,
					resources: probe.resources,
					lastSeenAt: new Date(),
				}
			: {}),
		lastError: probe.error,
	});
};

export const remoteInspectRepo = async (
	serverId: string,
	input: { url: string; branch?: string; sshKey?: string; token?: string },
): Promise<RepoInspection> =>
	agentJson<RepoInspection>(
		serverId,
		"/agent/git/inspect",
		{
			method: "POST",
			body: JSON.stringify(input),
		},
		75_000,
		{ action: "inspect", body: input as Record<string, unknown> },
	);

export const remotePrepareSource = async (
	serverId: string,
	botId: string,
	source: SourceInput,
	runtime: Runtime,
): Promise<PreparedSource> =>
	agentJson<PreparedSource>(
		serverId,
		`/agent/bots/${botId}/prepare`,
		{
			method: "POST",
			body: JSON.stringify({ source, runtime }),
		},
		200_000,
		{ action: "prepare", botId, body: { source, runtime } },
	);

export const remoteExportFiles = async (
	serverId: string,
	botId: string,
): Promise<{ path: string; content: string; encoding: "utf8" | "base64" }[]> => {
	const data = await agentJson<{
		files: { path: string; content: string; encoding: "utf8" | "base64" }[];
	}>(
		serverId,
		`/agent/bots/${botId}/export`,
		{ method: "POST" },
		120_000,
		{ action: "export", botId },
	);
	return data.files;
};

const buildAgentPayload = async (bot: Bot) => {
	const secrets = await store.getBotSecrets(bot.id);
	return {
		bot: {
			id: bot.id,
			name: bot.name,
			runtime: bot.runtime,
			entrypoint: bot.entrypoint,
			startCommand: bot.startCommand,
			gitUrl: bot.gitUrl,
			gitBranch: bot.gitBranch,
			syncEnvFile: bot.syncEnvFile,
			restartPolicy: bot.restartPolicy,
			restartCount: bot.restartCount,
		},
		secrets,
	};
};

const applySnapshotToStore = async (botId: string, snap: AgentBotSnapshot) => {
	remoteTelemetry.set(botId, {
		pid: snap.pid,
		memoryBytes: snap.memoryBytes,
		autoRestartAt: snap.autoRestartAt,
	});
	await store.updateBotStatus(botId, {
		status: snap.status,
		desired_state: snap.desiredState,
		exit_code: snap.exitCode,
		last_error: snap.lastError,
		started_at: snap.startedAt ? new Date(snap.startedAt) : null,
		restart_count: snap.restartCount,
	});
};

export const remoteStartBot = async (bot: Bot) => {
	if (!bot.serverId) return;
	const payload = await buildAgentPayload(bot);
	const snap = await agentJson<AgentBotSnapshot>(
		bot.serverId,
		`/agent/bots/${bot.id}/start`,
		{ method: "POST", body: JSON.stringify(payload) },
		30_000,
		{ action: "start", botId: bot.id, body: payload },
	);
	await applySnapshotToStore(bot.id, snap);
};

export const remoteStopBot = async (bot: Bot) => {
	if (!bot.serverId) return;
	const snap = await agentJson<AgentBotSnapshot>(
		bot.serverId,
		`/agent/bots/${bot.id}/stop`,
		{ method: "POST" },
		30_000,
		{ action: "stop", botId: bot.id },
	);
	await applySnapshotToStore(bot.id, snap);
};

export const remoteRestartBot = async (bot: Bot) => {
	if (!bot.serverId) return;
	const payload = await buildAgentPayload(bot);
	const snap = await agentJson<AgentBotSnapshot>(
		bot.serverId,
		`/agent/bots/${bot.id}/restart`,
		{ method: "POST", body: JSON.stringify(payload) },
		30_000,
		{ action: "restart", botId: bot.id, body: payload },
	);
	await applySnapshotToStore(bot.id, snap);
};

export const remoteUpgradeBot = async (bot: Bot): Promise<Bot> => {
	if (!bot.serverId) throw new HttpError(400, "Bot is not remote");
	const payload = await buildAgentPayload(bot);
	const res = await agentJson<{
		gitBranch: string | null;
		entrypoint: string;
		startCommand: string | null;
		snapshot: AgentBotSnapshot;
	}>(
		bot.serverId,
		`/agent/bots/${bot.id}/upgrade`,
		{ method: "POST", body: JSON.stringify(payload) },
		200_000,
		{ action: "upgrade", botId: bot.id, body: payload },
	);
	await store.updateBotFromUpgrade(bot.id, {
		gitBranch: res.gitBranch,
		entrypoint: res.entrypoint,
		startCommand: res.startCommand,
	});
	await applySnapshotToStore(bot.id, res.snapshot);
	const fresh = await store.getBot(bot.id);
	if (!fresh) throw new HttpError(404, "Service not found");
	return fresh;
};

export const remoteCleanupWorkspace = async (serverId: string, botId: string) => {
	try {
		await agentJson(
			serverId,
			`/agent/bots/${botId}`,
			{ method: "DELETE" },
			30_000,
			{ action: "delete", botId },
		);
	} catch {
		// best-effort cleanup if old worker is already offline
	} finally {
		clearRemoteTelemetry(botId);
	}
};

export const remoteRemoveBot = async (bot: Bot) => {
	if (!bot.serverId) return;
	try {
		await agentJson(
			bot.serverId,
			`/agent/bots/${bot.id}`,
			{ method: "DELETE" },
			30_000,
			{ action: "delete", botId: bot.id },
		);
	} finally {
		clearRemoteTelemetry(bot.id);
		await store.deleteBotRow(bot.id);
	}
};

export const remoteReadLog = async (
	bot: Bot,
	cursor: number,
): Promise<LogPage> => {
	if (!bot.serverId) return { content: "", cursor: 0, size: 0 };
	return agentJson<LogPage>(
		bot.serverId,
		`/agent/bots/${bot.id}/logs?cursor=${cursor}`,
		undefined,
		15_000,
		{ action: "logs", botId: bot.id, cursor },
	);
};

export const remoteClearLog = async (bot: Bot) => {
	if (!bot.serverId) return;
	await agentJson(
		bot.serverId,
		`/agent/bots/${bot.id}/logs`,
		{ method: "DELETE" },
		15_000,
		{ action: "clearLogs", botId: bot.id },
	);
};

export const remoteExecInBot = async (
	req: IncomingMessage,
	res: ServerResponse,
	bot: Bot,
	rawCommand: unknown,
) => {
	if (!bot.serverId) throw new HttpError(400, "Bot is not remote");
	const command = String(rawCommand ?? "").trim();
	if (!command) throw new HttpError(400, "Enter a command to run");

	const auth = await requireServerAuth(bot.serverId);
	const secrets = await store.getBotSecrets(bot.id);

	if (auth.mode === "outbound") {
		const held = heldPolls.get(bot.serverId);
		const recent = lastReverseHeartbeat.get(bot.serverId);
		if (!held && (!recent || Date.now() - recent > 45_000)) {
			throw new HttpError(502, "Worker agent is offline");
		}
		const jobId = randomUUID();
		res.writeHead(200, {
			"content-type": "text/plain; charset=utf-8",
			"cache-control": "no-store",
			"x-content-type-options": "nosniff",
		});

		await new Promise<void>((resolve, reject) => {
			const timer = setTimeout(() => {
				pendingExecStreams.delete(jobId);
				if (!res.writableEnded) res.end("\n[dockyard] command timed out\n");
				resolve();
			}, 5 * 60 * 1000);
			timer.unref();

			pendingExecStreams.set(jobId, { res, resolve, reject, timer });
			req.on("close", () => {
				clearTimeout(timer);
				pendingExecStreams.delete(jobId);
				resolve();
			});

			const job: ReverseJob = {
				jobId,
				action: "exec",
				botId: bot.id,
				body: { command, secrets },
			};
			if (held) {
				clearTimeout(held.timer);
				heldPolls.delete(bot.serverId!);
				const existing = queuedJobs.get(bot.serverId!) ?? [];
				queuedJobs.delete(bot.serverId!);
				held.resolve([...existing, job]);
			} else {
				const list = queuedJobs.get(bot.serverId!) ?? [];
				list.push(job);
				queuedJobs.set(bot.serverId!, list);
			}
		});
		return;
	}

	const controller = new AbortController();
	req.on("close", () => controller.abort());

	const agentRes = await agentFetch(
		auth.url,
		auth.token,
		`/agent/bots/${bot.id}/exec`,
		{
			method: "POST",
			body: JSON.stringify({ command, secrets }),
			signal: controller.signal,
		},
		5 * 60 * 1000,
	);

	if (!agentRes.ok) {
		const text = await agentRes.text();
		let message = `Worker error (${agentRes.status})`;
		try {
			const parsed = JSON.parse(text) as { error?: string };
			if (parsed.error) message = parsed.error;
		} catch {}
		throw new HttpError(agentRes.status, message);
	}

	res.writeHead(200, {
		"content-type": "text/plain; charset=utf-8",
		"cache-control": "no-store",
		"x-content-type-options": "nosniff",
	});

	if (!agentRes.body) {
		res.end();
		return;
	}
	const reader = agentRes.body.getReader();
	try {
		while (true) {
			const { value, done } = await reader.read();
			if (done) break;
			if (!res.writableEnded) res.write(value);
		}
	} catch {
		// client aborted
	} finally {
		if (!res.writableEnded) res.end();
	}
};

const syncBotSnapshotsForServer = async (
	serverId: string,
	snapshots: Record<string, AgentBotSnapshot> | undefined,
) => {
	if (!snapshots) return;
	const allBots = await store.listBots();
	const serverBots = allBots.filter((b) => b.serverId === serverId);
	for (const bot of serverBots) {
		const snap = snapshots[bot.id];
		if (snap) {
			remoteTelemetry.set(bot.id, {
				pid: snap.pid,
				memoryBytes: snap.memoryBytes,
				autoRestartAt: snap.autoRestartAt,
			});
			const changed =
				snap.status !== bot.status ||
				snap.exitCode !== bot.exitCode ||
				snap.lastError !== bot.lastError ||
				snap.restartCount !== bot.restartCount ||
				snap.startedAt !== bot.startedAt;
			if (changed) {
				await store.updateBotStatus(bot.id, {
					status: snap.status,
					exit_code: snap.exitCode,
					last_error: snap.lastError,
					started_at: snap.startedAt ? new Date(snap.startedAt) : null,
					restart_count: snap.restartCount,
				});
			}
		} else if (bot.desiredState === "running") {
			void remoteStartBot(bot).catch(() => {});
		}
	}
};

// Reverse-Link handlers called by /api/agent-link/*
export const handleReverseRegister = async (
	serverId: string,
	body: {
		osInfo?: string;
		hostname?: string;
		resources?: NodeResources;
		runtimes?: ServerRuntimes;
		bots?: Record<string, AgentBotSnapshot>;
	},
) => {
	lastReverseHeartbeat.set(serverId, Date.now());
	await serverStore.updateServerHealth(serverId, {
		status: "online",
		osInfo: body.osInfo ?? body.hostname ?? "Outbound worker",
		runtimes: body.runtimes ?? null,
		resources: body.resources ?? null,
		lastSeenAt: new Date(),
		lastError: null,
	});
	await syncBotSnapshotsForServer(serverId, body.bots);
};

export const handleReversePoll = async (
	serverId: string,
	snapshots?: Record<string, AgentBotSnapshot>,
	meta?: { osInfo?: string; resources?: NodeResources },
): Promise<ReverseJob[]> => {
	lastReverseHeartbeat.set(serverId, Date.now());
	await serverStore
		.updateServerHealth(serverId, {
			status: "online",
			...(meta?.osInfo ? { osInfo: meta.osInfo } : {}),
			...(meta?.resources ? { resources: meta.resources } : {}),
			lastSeenAt: new Date(),
			lastError: null,
		})
		.catch(() => {});
	void syncBotSnapshotsForServer(serverId, snapshots).catch(() => {});

	const immediate = queuedJobs.get(serverId);
	if (immediate && immediate.length > 0) {
		queuedJobs.delete(serverId);
		return immediate;
	}

	const existingHeld = heldPolls.get(serverId);
	if (existingHeld) {
		clearTimeout(existingHeld.timer);
		heldPolls.delete(serverId);
		existingHeld.resolve([]);
	}

	return new Promise<ReverseJob[]>((resolve) => {
		const timer = setTimeout(() => {
			heldPolls.delete(serverId);
			resolve([]);
		}, 22_000);
		timer.unref();
		heldPolls.set(serverId, { resolve, timer });
	});
};

export const handleReverseReply = (body: {
	jobId?: string;
	ok?: boolean;
	status?: number;
	data?: unknown;
	error?: string;
}) => {
	const jobId = String(body.jobId ?? "");
	const pending = pendingReplies.get(jobId);
	if (!pending) return;
	clearTimeout(pending.timer);
	pendingReplies.delete(jobId);
	if (body.ok) {
		pending.resolve(body.data);
	} else {
		pending.reject(
			new HttpError(
				typeof body.status === "number" ? body.status : 502,
				body.error ?? "Worker job failed",
			),
		);
	}
};

export const handleReverseExecStream = async (
	req: IncomingMessage,
	jobId: string,
) => {
	const entry = pendingExecStreams.get(jobId);
	if (!entry) {
		throw new HttpError(404, "No active exec stream for this job");
	}
	try {
		for await (const chunk of req) {
			if (!entry.res.writableEnded) {
				entry.res.write(chunk);
			}
		}
		clearTimeout(entry.timer);
		pendingExecStreams.delete(jobId);
		if (!entry.res.writableEnded) entry.res.end();
		entry.resolve();
	} catch (error) {
		clearTimeout(entry.timer);
		pendingExecStreams.delete(jobId);
		if (!entry.res.writableEnded) entry.res.end();
		entry.reject(
			error instanceof Error ? error : new Error("Exec stream failed"),
		);
	}
};

export const syncRemoteServersOnce = async () => {
	try {
		const [servers, allBots] = await Promise.all([
			serverStore.listServers(),
			store.listBots(),
		]);
		if (servers.length === 0) return;

		const botsByServer = new Map<string, Bot[]>();
		for (const bot of allBots) {
			if (!bot.serverId) continue;
			const list = botsByServer.get(bot.serverId) ?? [];
			list.push(bot);
			botsByServer.set(bot.serverId, list);
		}

		await Promise.all(
			servers.map(async (server) => {
				if (server.mode === "outbound") {
					const recent = lastReverseHeartbeat.get(server.id);
					const online = Boolean(
						heldPolls.has(server.id) || (recent && Date.now() - recent <= 45_000),
					);
					if (!online && server.status === "online") {
						await serverStore
							.updateServerHealth(server.id, {
								status: "offline",
								lastError: "Worker connection timed out",
							})
							.catch(() => {});
					}
					return;
				}

				const auth = await serverStore.getServerAuth(server.id);
				if (!auth) return;
				try {
					const health = await probeRawAgent(auth.url, auth.token);
					if (!health.online) {
						await serverStore.updateServerHealth(server.id, {
							status: "offline",
							lastError: health.error,
						});
						return;
					}
					await serverStore.updateServerHealth(server.id, {
						status: "online",
						osInfo: health.osInfo,
						runtimes: health.runtimes,
						resources: health.resources,
						lastSeenAt: new Date(),
						lastError: null,
					});

					const serverBots = botsByServer.get(server.id) ?? [];
					if (serverBots.length === 0) return;

					const data = await agentJson<{
						bots: Record<string, AgentBotSnapshot>;
					}>(server.id, "/agent/bots");
					await syncBotSnapshotsForServer(server.id, data.bots);
				} catch {
					// handled via updateServerHealth
				}
			}),
		);
	} catch (error) {
		console.error(
			"[dockyard] remote sync error:",
			error instanceof Error ? error.message : "Unknown error",
		);
	}
};

export const startRemoteSyncLoop = () => {
	void syncRemoteServersOnce();
	const timer = setInterval(() => {
		void syncRemoteServersOnce();
	}, 4000);
	timer.unref();
	return () => clearInterval(timer);
};
