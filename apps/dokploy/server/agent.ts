import { spawn, type ChildProcess } from "node:child_process";
import { createHash, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import {
	chmod,
	copyFile,
	mkdir,
	open,
	readFile,
	rename,
	rm,
	stat,
	writeFile,
} from "node:fs/promises";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import packageInfo from "../package.json";
import { getNodeResources } from "./system";
import {
	findBotProcesses,
	killBotProcesses,
	sumProcessMemoryBytes,
	trackBotPgid,
} from "./bots/process-cleanup";
import {
	buildMergedDotenv,
	createRedactor,
	envEntriesToRecord,
	parseEnvEntries,
	type SecretRedactor,
	shredAndRemoveDir,
	shredFile,
} from "./bots/secrets";
import {
	assertGitUrl,
	botAppDir,
	botRoot,
	cloneRepo,
	detectStartup,
	exportWorkspaceFiles,
	inspectRepo,
	normalizeGitToken,
	normalizeSshKey,
	prepareSource,
	readBranch,
} from "./bots/source";
import { generateSshKeyPair } from "./bots/ssh";
import {
	type BotStatus,
	DEFAULT_ENTRYPOINT,
	RESTART_POLICIES,
	type RestartPolicy,
	RUNTIMES,
	type Runtime,
	type SourceInput,
} from "./bots/types";
import { env } from "./env";
import { HttpError, methodNotAllowed, readJson, sendJson } from "./http";
import { detectRuntimes } from "./runtimes";

type AgentBotConfig = {
	id: string;
	name: string;
	runtime: Runtime;
	entrypoint: string;
	startCommand: string | null;
	gitUrl: string | null;
	gitBranch: string | null;
	syncEnvFile: boolean;
	restartPolicy: RestartPolicy;
	desiredState: "running" | "stopped";
	status: BotStatus;
	exitCode: number | null;
	lastError: string | null;
	startedAt: string | null;
	restartCount: number;
	envText: string;
	sshKey: string | null;
	gitToken: string | null;
};

type AgentSession = {
	child: ChildProcess | null;
	current: ChildProcess | null;
	stopping: boolean;
	starting: boolean;
	shutdown: boolean;
	background: boolean;
	backgroundPids: number[];
	spawnedAt: number | null;
	consecutiveFailures: number;
};

type PendingRestart = {
	timer: ReturnType<typeof setTimeout>;
	at: string;
};

export type ReverseJob = {
	jobId: string;
	action:
		| "inspect"
		| "prepare"
		| "export"
		| "start"
		| "stop"
		| "restart"
		| "upgrade"
		| "delete"
		| "logs"
		| "clearLogs"
		| "exec";
	botId?: string;
	cursor?: number;
	body?: Record<string, unknown>;
};

class StopRequested extends Error {
	constructor() {
		super("stopped");
	}
}

const LOG_LIMIT_BYTES = 8 * 1024 * 1024;
const TRIM_TO_BYTES = 2 * 1024 * 1024;
const RESTART_BACKOFF_MS = [2000, 5000, 12_000, 25_000, 45_000];
const MAX_CONSECUTIVE_RAPID_FAILURES = 5;
const HEALTHY_UPTIME_RESET_MS = 30_000;
const EXEC_TIMEOUT_MS = 5 * 60 * 1000;

const bots = new Map<string, AgentBotConfig>();
const sessions = new Map<string, AgentSession>();
const pendingRestarts = new Map<string, PendingRestart>();
const activeExecs = new Map<string, Set<ChildProcess>>();
const logQueues = new Map<string, Promise<void>>();
const deletingIds = new Set<string>();

const sleep = (ms: number) =>
	new Promise((resolve) => setTimeout(resolve, ms));

const safeTokenEqual = (provided: string, expected: string) => {
	const a = createHash("sha256").update(provided).digest();
	const b = createHash("sha256").update(expected).digest();
	return timingSafeEqual(a, b);
};

const verifyAgentAuth = (req: IncomingMessage) => {
	const header = String(req.headers.authorization ?? "");
	const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
	if (!token || !env.agentToken || !safeTokenEqual(token, env.agentToken)) {
		throw new HttpError(401, "Invalid agent token");
	}
};

const getRedactor = (id: string): SecretRedactor => {
	const bot = bots.get(id);
	return createRedactor({
		envText: bot?.envText,
		sshKey: bot?.sshKey,
		gitToken: bot?.gitToken,
	});
};

const logPath = (id: string) => path.join(botRoot(id), "bot.log");

const appendLog = (id: string, chunk: Buffer | string) => {
	if (deletingIds.has(id)) return Promise.resolve();
	const rawText = typeof chunk === "string" ? chunk : chunk.toString("utf8");
	const prev = logQueues.get(id) ?? Promise.resolve();
	const next = prev
		.then(async () => {
			if (deletingIds.has(id)) return;
			const safeText = getRedactor(id)(rawText);
			if (deletingIds.has(id)) return;
			await mkdir(botRoot(id), { recursive: true, mode: 0o700 });
			await chmod(botRoot(id), 0o700).catch(() => {});
			const file = await open(logPath(id), "a", 0o600);
			try {
				await file.write(Buffer.from(safeText, "utf8"));
			} finally {
				await file.close();
			}
		})
		.catch(() => {});
	logQueues.set(id, next);
	return next;
};

const appendSystemLog = (id: string, message: string) =>
	appendLog(id, `[dockyard-agent ${new Date().toISOString()}] ${message}\n`);

const flushLogs = async (id: string) => {
	await (logQueues.get(id) ?? Promise.resolve());
	logQueues.delete(id);
};

const rotateLog = async (id: string) => {
	if (deletingIds.has(id)) return;
	try {
		const info = await stat(logPath(id));
		if (info.size <= LOG_LIMIT_BYTES) return;
		const content = await readFile(logPath(id));
		await writeFile(
			logPath(id),
			content.subarray(content.length - TRIM_TO_BYTES),
			{ mode: 0o600 },
		);
	} catch {}
};

const readLog = async (id: string, cursor: number) => {
	const target = logPath(id);
	let size = 0;
	try {
		size = (await stat(target)).size;
	} catch {
		return { content: "", cursor: 0, size: 0 };
	}
	const start = cursor >= 0 && cursor <= size ? cursor : 0;
	const end = Math.min(size, start + 256 * 1024);
	if (end === start) return { content: "", cursor: start, size };
	const file = await open(target, "r");
	try {
		const buffer = Buffer.alloc(end - start);
		await file.read(buffer, 0, buffer.length, start);
		return {
			content: getRedactor(id)(buffer.toString("utf8")),
			cursor: end,
			size,
		};
	} finally {
		await file.close();
	}
};

const envManagedMarker = (id: string) =>
	path.join(botRoot(id), ".dockyard-env-managed");
const envBackupPath = (id: string) =>
	path.join(botRoot(id), ".env.repo-backup");

const materializeRuntimeEnv = async (
	bot: AgentBotConfig,
	directory: string,
) => {
	if (!bot.syncEnvFile || !bot.envText.trim()) return;
	const envFile = path.join(directory, ".env");
	const marker = envManagedMarker(bot.id);
	const backup = envBackupPath(bot.id);

	let existingDotenv: string | null = null;
	if (!existsSync(marker) && existsSync(envFile)) {
		existingDotenv = await readFile(envFile, "utf8").catch(() => null);
		await copyFile(envFile, backup).catch(() => {});
		await chmod(backup, 0o600).catch(() => {});
	} else if (existsSync(backup)) {
		existingDotenv = await readFile(backup, "utf8").catch(() => null);
	}

	const merged = buildMergedDotenv(existingDotenv, bot.envText);
	if (!merged) return;
	await writeFile(marker, "1\n", { mode: 0o600 });
	await writeFile(envFile, `${merged}\n`, { mode: 0o600 });
	await chmod(envFile, 0o600).catch(() => {});
};

const shredRuntimeEnv = async (id: string) => {
	const marker = envManagedMarker(id);
	const backup = envBackupPath(id);
	const envFile = path.join(botAppDir(id), ".env");
	if (!existsSync(marker)) return;

	if (existsSync(envFile)) {
		await shredFile(envFile).catch(() => {});
	}
	if (existsSync(backup)) {
		if (existsSync(botAppDir(id))) {
			await copyFile(backup, envFile).catch(() => {});
			await chmod(envFile, 0o600).catch(() => {});
		}
		await shredFile(backup).catch(() => {});
	}
	await rm(marker, { force: true }).catch(() => {});
};

const ENV_ALLOWLIST = [
	"PATH",
	"LANG",
	"LANGUAGE",
	"LC_ALL",
	"LC_CTYPE",
	"TZ",
	"TERM",
	"SSL_CERT_FILE",
	"SSL_CERT_DIR",
	"TMPDIR",
];

const buildEnvironment = (id: string, envText: string) => {
	const environment: Record<string, string> = {};
	for (const key of ENV_ALLOWLIST) {
		const value = process.env[key];
		if (value) environment[key] = value;
	}
	environment.HOME = botRoot(id);
	environment.DOCKYARD_SERVICE_ID = id;
	environment.NODE_ENV = "production";
	environment.PYTHONUNBUFFERED = "1";
	environment.PYTHONDONTWRITEBYTECODE = "1";
	return { ...environment, ...envEntriesToRecord(parseEnvEntries(envText)) };
};

const signalChild = (child: ChildProcess, signal: NodeJS.Signals) => {
	if (!child.pid) return;
	try {
		process.kill(-child.pid, signal);
	} catch {
		try {
			child.kill(signal);
		} catch {}
	}
};

const killExecsForBot = (id: string) => {
	const set = activeExecs.get(id);
	if (!set) return;
	for (const child of set) signalChild(child, "SIGKILL");
	activeExecs.delete(id);
};

const clearPendingRestart = (id: string) => {
	const pending = pendingRestarts.get(id);
	if (!pending) return;
	clearTimeout(pending.timer);
	pendingRestarts.delete(id);
};

const readProcessMemoryBytes = (pid: number | undefined): number | null => {
	if (!pid) return null;
	try {
		const statm = readFileSync(`/proc/${pid}/statm`, "utf8").trim().split(/\s+/);
		const rssPages = Number.parseInt(statm[1] ?? "", 10);
		if (!Number.isFinite(rssPages) || rssPages <= 0) return null;
		return rssPages * 4096;
	} catch {
		return null;
	}
};

const runLogged = (
	bot: AgentBotConfig,
	session: AgentSession,
	command: string,
	args: string[],
	cwd: string,
	environment: Record<string, string>,
) =>
	new Promise<number>((resolve, reject) => {
		if (session.stopping || deletingIds.has(bot.id)) {
			resolve(-1);
			return;
		}
		void appendSystemLog(bot.id, `$ ${path.basename(command)} ${args.join(" ")}`);
		const child = spawn(command, args, {
			cwd,
			env: environment,
			stdio: ["ignore", "pipe", "pipe"],
			detached: true,
		});
		session.current = child;
		child.stdout?.on("data", (chunk: Buffer) => void appendLog(bot.id, chunk));
		child.stderr?.on("data", (chunk: Buffer) => void appendLog(bot.id, chunk));
		child.on("error", (error) => {
			if (session.current === child) session.current = null;
			reject(error);
		});
		child.on("exit", (code) => {
			child.stdout?.removeAllListeners("data");
			child.stderr?.removeAllListeners("data");
			if (session.current === child) session.current = null;
			resolve(session.stopping ? -1 : (code ?? 1));
		});
	});

const prepareRuntime = async (
	bot: AgentBotConfig,
	session: AgentSession,
	directory: string,
	environment: Record<string, string>,
	entrypoint: string,
) => {
	if (bot.runtime === "python") {
		const requirements = path.join(directory, "requirements.txt");
		const virtualenv = path.join(directory, ".venv");
		if (existsSync(requirements) && !existsSync(virtualenv)) {
			void appendSystemLog(bot.id, "creating Python virtual environment");
			const created = await runLogged(
				bot,
				session,
				env.pythonBin,
				["-m", "venv", ".venv"],
				directory,
				environment,
			);
			if (session.stopping) throw new StopRequested();
			if (created !== 0) {
				throw new Error(
					"could not create a virtual environment (install python3-venv)",
				);
			}
			void appendSystemLog(bot.id, "installing requirements.txt");
			const installed = await runLogged(
				bot,
				session,
				path.join(virtualenv, "bin", "python"),
				[
					"-m",
					"pip",
					"install",
					"--disable-pip-version-check",
					"-q",
					"-r",
					"requirements.txt",
				],
				directory,
				environment,
			);
			if (session.stopping) throw new StopRequested();
			if (installed !== 0) {
				throw new Error("pip install failed; see the log for details");
			}
		}
		return;
	}
	if (bot.runtime === "node") {
		const hasPackage = existsSync(path.join(directory, "package.json"));
		const hasModules = existsSync(path.join(directory, "node_modules"));
		if (hasPackage && !hasModules) {
			void appendSystemLog(bot.id, "installing npm dependencies");
			const installed = await runLogged(
				bot,
				session,
				"npm",
				["install", "--omit=dev", "--no-audit", "--no-fund"],
				directory,
				environment,
			);
			if (session.stopping) throw new StopRequested();
			if (installed !== 0) {
				throw new Error("npm install failed; see the log for details");
			}
		}
		return;
	}
	if (existsSync(path.join(directory, "go.mod"))) {
		const packageDir = path.posix.dirname(entrypoint);
		const buildTarget =
			!packageDir || packageDir === "." ? "." : `./${packageDir}`;
		void appendSystemLog(bot.id, `building Go bot (${buildTarget})`);
		const built = await runLogged(
			bot,
			session,
			env.goBin,
			["build", "-o", ".dockyard-bot", buildTarget],
			directory,
			environment,
		);
		if (session.stopping) throw new StopRequested();
		if (built !== 0) {
			throw new Error("go build failed; see the log for details");
		}
	}
};

const buildRunCommand = (
	bot: AgentBotConfig,
	entrypoint: string,
	directory: string,
) => {
	const startCommand = bot.startCommand?.trim();
	if (startCommand) {
		return {
			command: "/bin/bash",
			args: ["-c", startCommand],
			display: startCommand,
		};
	}
	if (bot.runtime === "python") {
		const virtualenv = path.join(directory, ".venv", "bin", "python");
		const python = existsSync(virtualenv) ? virtualenv : env.pythonBin;
		return {
			command: python,
			args: ["-u", entrypoint],
			display: `python -u ${entrypoint}`,
		};
	}
	if (bot.runtime === "node") {
		return {
			command: env.nodeBin,
			args: [entrypoint],
			display: `node ${entrypoint}`,
		};
	}
	const binary = path.join(directory, ".dockyard-bot");
	if (existsSync(binary)) {
		return { command: binary, args: [], display: "./.dockyard-bot" };
	}
	return {
		command: env.goBin,
		args: ["run", entrypoint],
		display: `go run ${entrypoint}`,
	};
};

const scheduleAutoRestart = (
	bot: AgentBotConfig,
	code: number | null,
	session: AgentSession,
) => {
	if (session.stopping || session.shutdown || deletingIds.has(bot.id)) return;
	if (bot.desiredState !== "running") return;

	const shouldRestart =
		bot.restartPolicy === "always" ||
		(bot.restartPolicy === "on-failure" && code !== 0);
	if (!shouldRestart) return;

	const ranMs = session.spawnedAt ? Date.now() - session.spawnedAt : 0;
	const nextConsecutive =
		ranMs >= HEALTHY_UPTIME_RESET_MS ? 1 : session.consecutiveFailures + 1;
	if (nextConsecutive > MAX_CONSECUTIVE_RAPID_FAILURES) {
		void appendSystemLog(
			bot.id,
			`[runner] auto-restart paused after ${MAX_CONSECUTIVE_RAPID_FAILURES} rapid exits`,
		);
		return;
	}

	const delayMs =
		RESTART_BACKOFF_MS[
			Math.min(nextConsecutive - 1, RESTART_BACKOFF_MS.length - 1)
		] ?? 5000;
	const at = new Date(Date.now() + delayMs).toISOString();
	clearPendingRestart(bot.id);
	void appendSystemLog(
		bot.id,
		`[runner] policy "${bot.restartPolicy}": scheduling restart #${bot.restartCount + 1} in ${Math.round(delayMs / 1000)}s`,
	);

	const timer = setTimeout(() => {
		pendingRestarts.delete(bot.id);
		if (deletingIds.has(bot.id)) return;
		const latest = bots.get(bot.id);
		if (!latest || latest.desiredState !== "running") return;
		latest.restartCount += 1;
		void startAgentBot(latest, nextConsecutive);
	}, delayMs);
	timer.unref();
	pendingRestarts.set(bot.id, { timer, at });
};

const launchBot = async (bot: AgentBotConfig, session: AgentSession) => {
	const redact = getRedactor(bot.id);
	try {
		if (deletingIds.has(bot.id) || session.stopping) throw new StopRequested();
		await chmod(botRoot(bot.id), 0o700).catch(() => {});
		await rotateLog(bot.id);

		const entrypoint = bot.entrypoint || DEFAULT_ENTRYPOINT[bot.runtime];
		void appendSystemLog(
			bot.id,
			`starting "${bot.name}" on worker (${bot.runtime}, ${
				bot.startCommand
					? `command ${bot.startCommand}`
					: `entrypoint ${entrypoint}`
			})`,
		);

		const directory = botAppDir(bot.id);
		if (!existsSync(directory)) {
			throw new Error("source directory is missing on worker");
		}
		await chmod(directory, 0o700).catch(() => {});
		if (!bot.startCommand && !existsSync(path.join(directory, entrypoint))) {
			throw new Error(`entrypoint "${entrypoint}" was not found in the source`);
		}

		const environment = buildEnvironment(bot.id, bot.envText);
		await materializeRuntimeEnv(bot, directory);
		await prepareRuntime(bot, session, directory, environment, entrypoint);
		if (session.stopping || deletingIds.has(bot.id)) throw new StopRequested();

		if (bot.runtime === "python") {
			const virtualenv = path.join(directory, ".venv");
			const venvBin = path.join(virtualenv, "bin");
			if (existsSync(venvBin)) {
				environment.VIRTUAL_ENV = virtualenv;
				environment.PATH = [venvBin, environment.PATH]
					.filter(Boolean)
					.join(":");
			}
		}

		const run = buildRunCommand(bot, entrypoint, directory);
		void appendSystemLog(bot.id, `$ ${run.display}`);
		const child = spawn(run.command, run.args, {
			cwd: directory,
			env: environment,
			stdio: ["ignore", "pipe", "pipe"],
			detached: true,
		});
		trackBotPgid(bot.id, child.pid);
		session.child = child;
		session.current = child;

		child.stdout?.on("data", (chunk: Buffer) => void appendLog(bot.id, chunk));
		child.stderr?.on("data", (chunk: Buffer) => void appendLog(bot.id, chunk));
		child.once("spawn", () => {
			if (sessions.get(bot.id) !== session) return;
			session.starting = false;
			session.spawnedAt = Date.now();
			bot.status = "running";
			bot.lastError = null;
			bot.exitCode = null;
			bot.startedAt = new Date().toISOString();
			scheduleReverseSync();
		});
		child.on("error", (error) => {
			if (session.current === child) session.current = null;
			if (session.child === child) session.child = null;
			session.starting = false;
			const safeMessage = redact(error.message);
			void appendSystemLog(bot.id, `process error: ${safeMessage}`);
			if (sessions.get(bot.id) === session) {
				sessions.delete(bot.id);
				void shredRuntimeEnv(bot.id);
				bot.status = "error";
				bot.lastError = `Could not start the bot: ${safeMessage}`;
				bot.exitCode = null;
				bot.startedAt = null;
				scheduleAutoRestart(bot, 1, session);
				scheduleReverseSync();
			}
		});
		child.on("exit", (code, signal) => {
			child.stdout?.removeAllListeners("data");
			child.stderr?.removeAllListeners("data");
			if (session.current === child) session.current = null;
			if (session.child === child) session.child = null;
			session.starting = false;
			void appendSystemLog(
				bot.id,
				`process exited (${signal ? `signal ${signal}` : `code ${code}`})`,
			);
			if (sessions.get(bot.id) === session) {
				const bgPids =
					!session.stopping &&
					!session.shutdown &&
					!deletingIds.has(bot.id) &&
					code === 0
						? findBotProcesses(botRoot(bot.id), bot.id)
						: [];
				if (bgPids.length > 0) {
					session.background = true;
					session.backgroundPids = bgPids;
					bot.status = "running";
					bot.exitCode = null;
					bot.lastError = null;
					bot.startedAt ??= new Date().toISOString();
					void appendSystemLog(
						bot.id,
						`wrapper exited (code 0); monitoring background process(es) pid ${bgPids.join(", ")}`,
					);
					scheduleReverseSync();
					return;
				}
				sessions.delete(bot.id);
				void shredRuntimeEnv(bot.id);
				const okExit = session.stopping || code === 0;
				bot.status = okExit ? "stopped" : "error";
				bot.exitCode = code;
				bot.lastError = okExit
					? null
					: signal
						? `Killed by signal ${signal}`
						: `Exited with code ${code ?? "?"}`;
				bot.startedAt = null;
				if (session.stopping && !session.shutdown) {
					bot.desiredState = "stopped";
				}
				scheduleAutoRestart(bot, code, session);
				scheduleReverseSync();
			}
		});
	} catch (error) {
		const safeMessage = redact(
			error instanceof Error ? error.message : String(error),
		);
		session.starting = false;
		if (sessions.get(bot.id) === session) sessions.delete(bot.id);
		await shredRuntimeEnv(bot.id).catch(() => {});
		if (
			error instanceof StopRequested ||
			session.stopping ||
			deletingIds.has(bot.id)
		) {
			bot.status = "stopped";
			bot.desiredState = "stopped";
			bot.lastError = null;
			bot.exitCode = null;
			bot.startedAt = null;
			return;
		}
		void appendSystemLog(bot.id, `start failed: ${safeMessage}`);
		bot.status = "error";
		bot.lastError = safeMessage;
		bot.startedAt = null;
		scheduleAutoRestart(bot, 1, session);
	}
};

const startAgentBot = async (
	bot: AgentBotConfig,
	consecutiveFailures = 0,
) => {
	if (deletingIds.has(bot.id)) return;
	clearPendingRestart(bot.id);
	const existing = sessions.get(bot.id);
	if (
		existing &&
		(existing.child ||
			existing.starting ||
			(existing.background && findBotProcesses(botRoot(bot.id), bot.id).length > 0))
	) {
		return;
	}

	const session: AgentSession = {
		child: null,
		current: null,
		stopping: false,
		starting: true,
		shutdown: false,
		background: false,
		backgroundPids: [],
		spawnedAt: null,
		consecutiveFailures,
	};
	sessions.set(bot.id, session);
	bot.status = "starting";
	bot.desiredState = "running";
	bot.lastError = null;
	bot.exitCode = null;
	bot.startedAt = null;
	void launchBot(bot, session);
};

const terminate = async (child: ChildProcess) => {
	if (child.exitCode !== null || child.signalCode !== null) return;
	await new Promise<void>((resolve) => {
		let finished = false;
		let killTimer: ReturnType<typeof setTimeout> | undefined;
		let bailTimer: ReturnType<typeof setTimeout> | undefined;
		const done = () => {
			if (finished) return;
			finished = true;
			if (killTimer) clearTimeout(killTimer);
			if (bailTimer) clearTimeout(bailTimer);
			resolve();
		};
		child.once("exit", done);
		try {
			signalChild(child, "SIGTERM");
		} catch {
			done();
			return;
		}
		killTimer = setTimeout(() => signalChild(child, "SIGKILL"), 5000);
		bailTimer = setTimeout(done, 6500);
		killTimer.unref();
		bailTimer.unref();
	});
};

const stopAgentBot = async (id: string) => {
	clearPendingRestart(id);
	killExecsForBot(id);
	const bot = bots.get(id);
	if (bot) bot.desiredState = "stopped";

	const session = sessions.get(id);
	if (session) {
		session.stopping = true;
		const current = session.current;
		if (current) {
			await terminate(current);
		} else {
			for (let i = 0; i < 15 && session.starting; i++) {
				await sleep(100);
				if (session.current) {
					await terminate(session.current);
					break;
				}
			}
		}
		if (sessions.get(id) === session && !session.child && !session.starting) {
			sessions.delete(id);
		}
	}

	await killBotProcesses(botRoot(id), id);
	sessions.delete(id);
	await shredRuntimeEnv(id).catch(() => {});
	if (bot && !deletingIds.has(id)) {
		bot.status = "stopped";
		bot.desiredState = "stopped";
		bot.exitCode = null;
		bot.lastError = null;
		bot.startedAt = null;
		void appendSystemLog(id, "bot stopped");
	}
};

const reconcileBackgroundSessions = (): boolean => {
	let changed = false;
	for (const bot of bots.values()) {
		if (deletingIds.has(bot.id)) continue;
		const session = sessions.get(bot.id);
		if (session?.background) {
			const alive = findBotProcesses(botRoot(bot.id), bot.id);
			if (alive.length > 0) {
				session.backgroundPids = alive;
				if (bot.status !== "running") changed = true;
				bot.status = "running";
				bot.lastError = null;
				bot.exitCode = null;
			} else {
				sessions.delete(bot.id);
				void shredRuntimeEnv(bot.id);
				const wasStopping = session.stopping;
				bot.status = "stopped";
				bot.exitCode = 0;
				bot.lastError = null;
				bot.startedAt = null;
				changed = true;
				if (wasStopping && !session.shutdown) {
					bot.desiredState = "stopped";
				} else {
					void appendSystemLog(bot.id, "background process(es) exited");
					scheduleAutoRestart(bot, 0, session);
				}
			}
			continue;
		}
		if (!session && (bot.status === "stopped" || bot.status === "error")) {
			const alive = findBotProcesses(botRoot(bot.id), bot.id);
			if (alive.length > 0) {
				sessions.set(bot.id, {
					child: null,
					current: null,
					stopping: false,
					starting: false,
					shutdown: false,
					background: true,
					backgroundPids: alive,
					spawnedAt: Date.now(),
					consecutiveFailures: 0,
				});
				bot.status = "running";
				bot.desiredState = "running";
				bot.lastError = null;
				bot.exitCode = null;
				bot.startedAt ??= new Date().toISOString();
				changed = true;
			}
		}
	}
	return changed;
};

let reverseRegistered = false;
let reverseSyncTimer: ReturnType<typeof setTimeout> | null = null;

const scheduleReverseSync = () => {
	if (!env.panelUrl || !reverseRegistered || reverseSyncTimer) return;
	reverseSyncTimer = setTimeout(() => {
		reverseSyncTimer = null;
		const map: Record<string, ReturnType<typeof snapshotBot>> = {};
		for (const b of bots.values()) map[b.id] = snapshotBot(b);
		void fetch(`${env.panelUrl}/api/agent-link/register`, {
			method: "POST",
			headers: {
				authorization: `Bearer ${env.agentToken}`,
				"content-type": "application/json",
			},
			body: JSON.stringify({
				...healthPayload(),
				bots: map,
			}),
		}).catch(() => {});
	}, 120);
	reverseSyncTimer.unref();
};

const snapshotBot = (bot: AgentBotConfig) => {
	const session = sessions.get(bot.id);
	const pending = pendingRestarts.get(bot.id);
	if (session?.background) {
		const alive = findBotProcesses(botRoot(bot.id), bot.id);
		session.backgroundPids = alive;
		const pid = alive[0] ?? null;
		return {
			id: bot.id,
			status: alive.length > 0 ? ("running" as const) : ("stopped" as const),
			desiredState: bot.desiredState,
			exitCode: bot.exitCode,
			lastError: bot.lastError,
			startedAt: bot.startedAt,
			restartCount: bot.restartCount,
			pid,
			memoryBytes: pid ? sumProcessMemoryBytes(alive) : null,
			autoRestartAt: pending?.at ?? null,
		};
	}
	const pid = session?.child?.pid ?? null;
	return {
		id: bot.id,
		status: bot.status,
		desiredState: bot.desiredState,
		exitCode: bot.exitCode,
		lastError: bot.lastError,
		startedAt: bot.startedAt,
		restartCount: bot.restartCount,
		pid,
		memoryBytes: pid ? readProcessMemoryBytes(pid) : null,
		autoRestartAt: pending?.at ?? null,
	};
};

const snapshotAllBots = () => {
	reconcileBackgroundSessions();
	const map: Record<string, ReturnType<typeof snapshotBot>> = {};
	for (const bot of bots.values()) {
		map[bot.id] = snapshotBot(bot);
	}
	return map;
};

const healthPayload = () => {
	const runningCount = [...bots.values()].filter(
		(b) => b.status === "running",
	).length;
	const resources = getNodeResources(env.botsDir);
	return {
		ok: true,
		role: "agent",
		mode: env.panelUrl ? "outbound" : "direct",
		version: packageInfo.version,
		hostname: os.hostname(),
		osInfo: resources.osInfo,
		resources,
		runtimes: detectRuntimes(),
		botCount: bots.size,
		runningCount,
	};
};

const asRecord = (value: unknown): Record<string, unknown> =>
	value && typeof value === "object" ? (value as Record<string, unknown>) : {};

const parseBotConfigFromBody = (
	id: string,
	raw: Record<string, unknown>,
): AgentBotConfig => {
	const botRaw = asRecord(raw.bot);
	const secretsRaw = asRecord(raw.secrets);
	const runtime = String(botRaw.runtime ?? "node") as Runtime;
	if (!RUNTIMES.includes(runtime)) {
		throw new HttpError(400, "Invalid runtime");
	}
	const rawPolicy = String(botRaw.restartPolicy ?? "on-failure");
	const restartPolicy: RestartPolicy = RESTART_POLICIES.includes(
		rawPolicy as RestartPolicy,
	)
		? (rawPolicy as RestartPolicy)
		: "on-failure";
	const existing = bots.get(id);
	return {
		id,
		name: String(botRaw.name ?? id),
		runtime,
		entrypoint:
			String(botRaw.entrypoint ?? "").trim() || DEFAULT_ENTRYPOINT[runtime],
		startCommand: botRaw.startCommand ? String(botRaw.startCommand) : null,
		gitUrl: botRaw.gitUrl ? String(botRaw.gitUrl) : null,
		gitBranch: botRaw.gitBranch ? String(botRaw.gitBranch) : null,
		syncEnvFile: botRaw.syncEnvFile !== false,
		restartPolicy,
		desiredState: existing?.desiredState ?? "stopped",
		status: existing?.status ?? "stopped",
		exitCode: existing?.exitCode ?? null,
		lastError: existing?.lastError ?? null,
		startedAt: existing?.startedAt ?? null,
		restartCount:
			typeof botRaw.restartCount === "number"
				? botRaw.restartCount
				: (existing?.restartCount ?? 0),
		envText: String(secretsRaw.envText ?? ""),
		sshKey: secretsRaw.sshKey ? String(secretsRaw.sshKey) : null,
		gitToken: secretsRaw.gitToken ? String(secretsRaw.gitToken) : null,
	};
};

const assertBotId = (id: string) => {
	if (!/^[a-z0-9_-]{4,64}$/i.test(id)) {
		throw new HttpError(400, "Invalid bot ID");
	}
};

const handleUpgradeAction = async (id: string, body: Record<string, unknown>) => {
	const config = parseBotConfigFromBody(id, body);
	bots.set(id, config);
	if (!config.gitUrl) {
		throw new HttpError(400, "Only Git services can be upgraded");
	}
	const gitUrl = assertGitUrl(config.gitUrl);
	const sshKey = normalizeSshKey(config.sshKey) || null;
	const token = normalizeGitToken(config.gitToken) || null;
	const staging = path.join(botRoot(id), `app.next-${Date.now()}`);
	const backup = path.join(botRoot(id), `app.previous-${Date.now()}`);
	const current = botAppDir(id);

	await rotateLog(id);
	void appendSystemLog(id, `upgrading from ${gitUrl}`);
	const wasActive =
		config.desiredState === "running" ||
		config.status === "running" ||
		config.status === "starting";
	let stopped = false;

	try {
		await rm(staging, { recursive: true, force: true });
		await cloneRepo(
			gitUrl,
			config.gitBranch ?? undefined,
			staging,
			sshKey,
			180_000,
			token,
		);
		const branch = await readBranch(staging);
		const detection = await detectStartup(staging, config.runtime);
		let entrypoint = config.entrypoint;
		if (!existsSync(path.join(staging, entrypoint)) && detection.entrypoint) {
			entrypoint = detection.entrypoint;
		}
		const startCommand =
			config.startCommand ?? detection.startCommand ?? null;

		if (wasActive) {
			await stopAgentBot(id);
			stopped = true;
		}

		if (existsSync(current)) await rename(current, backup);
		try {
			await rename(staging, current);
			await chmod(current, 0o700).catch(() => {});
		} catch (err) {
			if (existsSync(backup)) await rename(backup, current).catch(() => {});
			throw err;
		}
		await rm(backup, { recursive: true, force: true }).catch(() => {});

		config.gitBranch = config.gitBranch ? config.gitBranch : (branch ?? null);
		config.entrypoint = entrypoint;
		config.startCommand = startCommand;
		void appendSystemLog(id, "upgrade complete");
		if (stopped) await startAgentBot(config);

		return {
			gitBranch: config.gitBranch,
			entrypoint: config.entrypoint,
			startCommand: config.startCommand,
			snapshot: snapshotBot(config),
		};
	} catch (error) {
		await rm(staging, { recursive: true, force: true }).catch(() => {});
		if (stopped && !deletingIds.has(id)) {
			await startAgentBot(config);
		}
		const msg = getRedactor(id)(
			error instanceof Error ? error.message : String(error),
		);
		void appendSystemLog(id, `upgrade failed: ${msg}`);
		throw error;
	}
};

const handleDeleteAction = async (id: string) => {
	deletingIds.add(id);
	clearPendingRestart(id);
	try {
		killExecsForBot(id);
		await stopAgentBot(id);
		await killBotProcesses(botRoot(id), id);
		await flushLogs(id);
		await killBotProcesses(botRoot(id), id);
	await shredRuntimeEnv(id).catch(() => {});
		await shredAndRemoveDir(botRoot(id));
		bots.delete(id);
	} finally {
		deletingIds.delete(id);
	}
	return { ok: true };
};

const spawnExecWithSink = (
	id: string,
	rawCommand: unknown,
	secretsRaw: Record<string, unknown>,
	onChunk: (text: string) => void,
	onClose: () => void,
	abortSignal?: AbortSignal,
) => {
	if (deletingIds.has(id)) {
		throw new HttpError(409, "This service is being deleted");
	}
	const command = String(rawCommand ?? "").trim();
	if (!command || command.length > 4000 || command.includes("\0")) {
		throw new HttpError(400, "Invalid command");
	}
	const directory = botAppDir(id);
	if (!existsSync(directory)) {
		throw new HttpError(400, "This service has no source files yet");
	}

	const envText = String(secretsRaw.envText ?? bots.get(id)?.envText ?? "");
	const redact = createRedactor({
		envText,
		sshKey: secretsRaw.sshKey
			? String(secretsRaw.sshKey)
			: bots.get(id)?.sshKey,
		gitToken: secretsRaw.gitToken
			? String(secretsRaw.gitToken)
			: bots.get(id)?.gitToken,
	});
	const safeCommand = redact(command);

	onChunk(`$ ${safeCommand}\n`);
	void appendSystemLog(id, `[terminal] $ ${safeCommand}`);

	const child = spawn("/bin/bash", ["-lc", command], {
		cwd: directory,
		env: buildEnvironment(id, envText),
		stdio: ["ignore", "pipe", "pipe"],
		detached: true,
	});
	trackBotPgid(id, child.pid);

	let set = activeExecs.get(id);
	if (!set) {
		set = new Set();
		activeExecs.set(id, set);
	}
	set.add(child);

	let finished = false;
	const write = (chunk: Buffer | string) => {
		if (finished) return;
		const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
		onChunk(redact(text));
	};
	const cleanup = () => {
		const cur = activeExecs.get(id);
		if (cur) {
			cur.delete(child);
			if (cur.size === 0) activeExecs.delete(id);
		}
	};
	const finish = (suffix: string) => {
		if (finished) return;
		finished = true;
		clearTimeout(timer);
		cleanup();
		onChunk(`\n${suffix}\n`);
		onClose();
	};

	const timer = setTimeout(() => {
		onChunk(
			`\n[dockyard-agent] command timed out after ${EXEC_TIMEOUT_MS / 1000}s\n`,
		);
		signalChild(child, "SIGKILL");
	}, EXEC_TIMEOUT_MS);
	timer.unref();

	child.stdout?.on("data", write);
	child.stderr?.on("data", write);
	child.on("error", (err) => finish(`[dockyard-agent] ${redact(err.message)}`));
	child.on("close", (code, signal) =>
		finish(signal ? `[exit: signal ${signal}]` : `[exit: ${code ?? "?"}]`),
	);
	abortSignal?.addEventListener("abort", () => {
		if (finished) return;
		finished = true;
		clearTimeout(timer);
		cleanup();
		signalChild(child, "SIGKILL");
		onClose();
	});
};

const routeAgent = async (
	req: IncomingMessage,
	res: ServerResponse,
	url: URL,
) => {
	verifyAgentAuth(req);

	const method = req.method ?? "GET";
	const segments = url.pathname
		.replace(/^\/agent\/?/, "")
		.split("/")
		.filter(Boolean);

	if (segments.length === 1 && segments[0] === "health" && method === "GET") {
		return sendJson(res, 200, healthPayload());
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

	if (segments.length === 1 && segments[0] === "bots" && method === "GET") {
		return sendJson(res, 200, { bots: snapshotAllBots() });
	}

	if (segments.length >= 2 && segments[0] === "bots") {
		const id = segments[1] ?? "";
		assertBotId(id);

		if (
			segments.length === 3 &&
			segments[2] === "prepare" &&
			method === "POST"
		) {
			const body = asRecord(await readJson(req));
			const runtime = String(body.runtime ?? "node") as Runtime;
			if (!RUNTIMES.includes(runtime)) throw new HttpError(400, "Invalid runtime");
			const source = body.source as SourceInput;
			return sendJson(res, 200, await prepareSource(id, source, runtime));
		}

		if (segments.length === 3 && segments[2] === "export" && method === "POST") {
			return sendJson(res, 200, {
				files: await exportWorkspaceFiles(botAppDir(id)),
			});
		}

		if (segments.length === 3 && segments[2] === "start" && method === "POST") {
			const body = asRecord(await readJson(req, 256 * 1024));
			const config = parseBotConfigFromBody(id, body);
			bots.set(id, config);
			await startAgentBot(config);
			return sendJson(res, 200, snapshotBot(config));
		}

		if (segments.length === 3 && segments[2] === "stop" && method === "POST") {
			await stopAgentBot(id);
			const bot = bots.get(id);
			return sendJson(
				res,
				200,
				bot
					? snapshotBot(bot)
					: {
							id,
							status: "stopped",
							desiredState: "stopped",
							exitCode: null,
							lastError: null,
							startedAt: null,
							restartCount: 0,
							pid: null,
							memoryBytes: null,
							autoRestartAt: null,
						},
			);
		}

		if (
			segments.length === 3 &&
			segments[2] === "restart" &&
			method === "POST"
		) {
			const body = asRecord(await readJson(req, 256 * 1024));
			await stopAgentBot(id);
			const config = parseBotConfigFromBody(id, body);
			bots.set(id, config);
			await startAgentBot(config);
			return sendJson(res, 200, snapshotBot(config));
		}

		if (
			segments.length === 3 &&
			segments[2] === "upgrade" &&
			method === "POST"
		) {
			const body = asRecord(await readJson(req, 256 * 1024));
			return sendJson(res, 200, await handleUpgradeAction(id, body));
		}

		if (segments.length === 2 && method === "DELETE") {
			return sendJson(res, 200, await handleDeleteAction(id));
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
				const prev = logQueues.get(id) ?? Promise.resolve();
				const next = prev.then(() => shredFile(logPath(id))).catch(() => {});
				logQueues.set(id, next);
				await next;
				return sendJson(res, 200, { ok: true });
			}
			throw methodNotAllowed();
		}

		if (segments.length === 3 && segments[2] === "exec" && method === "POST") {
			const body = asRecord(await readJson(req, 256 * 1024));
			const abort = new AbortController();
			req.on("close", () => abort.abort());

			res.writeHead(200, {
				"content-type": "text/plain; charset=utf-8",
				"cache-control": "no-store",
				"x-content-type-options": "nosniff",
			});

			spawnExecWithSink(
				id,
				body.command,
				asRecord(body.secrets),
				(text) => {
					if (!res.writableEnded) res.write(text);
				},
				() => {
					if (!res.writableEnded) res.end();
				},
				abort.signal,
			);
			return;
		}
	}

	throw new HttpError(404, "Not found");
};

/** Executes a job received over the outbound reverse-link poll and replies to the Main Panel. */
const executeReverseJob = async (job: ReverseJob) => {
	const panelFetch = (p: string, init: RequestInit) =>
		fetch(`${env.panelUrl}${p}`, {
			...init,
			headers: {
				authorization: `Bearer ${env.agentToken}`,
				...init.headers,
			},
		});

	const reply = async (payload: {
		jobId: string;
		ok: boolean;
		status?: number;
		data?: unknown;
		error?: string;
	}) => {
		await panelFetch("/api/agent-link/reply", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(payload),
		}).catch(() => {});
	};

	try {
		const body = asRecord(job.body);
		const id = job.botId ?? "";

		if (job.action === "inspect") {
			const data = await inspectRepo({
				url: String(body.url ?? "").trim(),
				branch: body.branch ? String(body.branch) : undefined,
				sshKey: body.sshKey ? String(body.sshKey) : undefined,
				token: body.token ? String(body.token) : undefined,
			});
			await reply({ jobId: job.jobId, ok: true, data });
			return;
		}

		assertBotId(id);

		if (job.action === "prepare") {
			const runtime = String(body.runtime ?? "node") as Runtime;
			if (!RUNTIMES.includes(runtime)) throw new HttpError(400, "Invalid runtime");
			const data = await prepareSource(
				id,
				body.source as SourceInput,
				runtime,
			);
			await reply({ jobId: job.jobId, ok: true, data });
			return;
		}

		if (job.action === "export") {
			const data = { files: await exportWorkspaceFiles(botAppDir(id)) };
			await reply({ jobId: job.jobId, ok: true, data });
			return;
		}

		if (job.action === "start") {
			const config = parseBotConfigFromBody(id, body);
			bots.set(id, config);
			await startAgentBot(config);
			await reply({ jobId: job.jobId, ok: true, data: snapshotBot(config) });
			return;
		}

		if (job.action === "stop") {
			await stopAgentBot(id);
			const bot = bots.get(id);
			await reply({
				jobId: job.jobId,
				ok: true,
				data: bot
					? snapshotBot(bot)
					: {
							id,
							status: "stopped",
							desiredState: "stopped",
							exitCode: null,
							lastError: null,
							startedAt: null,
							restartCount: 0,
							pid: null,
							memoryBytes: null,
							autoRestartAt: null,
						},
			});
			return;
		}

		if (job.action === "restart") {
			await stopAgentBot(id);
			const config = parseBotConfigFromBody(id, body);
			bots.set(id, config);
			await startAgentBot(config);
			await reply({ jobId: job.jobId, ok: true, data: snapshotBot(config) });
			return;
		}

		if (job.action === "upgrade") {
			const data = await handleUpgradeAction(id, body);
			await reply({ jobId: job.jobId, ok: true, data });
			return;
		}

		if (job.action === "delete") {
			const data = await handleDeleteAction(id);
			await reply({ jobId: job.jobId, ok: true, data });
			return;
		}

		if (job.action === "logs") {
			const cursor = typeof job.cursor === "number" ? job.cursor : 0;
			const data = await readLog(id, cursor);
			await reply({ jobId: job.jobId, ok: true, data });
			return;
		}

		if (job.action === "clearLogs") {
			const prev = logQueues.get(id) ?? Promise.resolve();
			const next = prev.then(() => shredFile(logPath(id))).catch(() => {});
			logQueues.set(id, next);
			await next;
			await reply({ jobId: job.jobId, ok: true, data: { ok: true } });
			return;
		}

		if (job.action === "exec") {
			const abort = new AbortController();
			const encoder = new TextEncoder();
			const stream = new ReadableStream<Uint8Array>({
				start(ctrl) {
					spawnExecWithSink(
						id,
						body.command,
						asRecord(body.secrets),
						(text) => {
							try {
								ctrl.enqueue(encoder.encode(text));
							} catch {}
						},
						() => {
							try {
								ctrl.close();
							} catch {}
						},
						abort.signal,
					);
				},
				cancel() {
					abort.abort();
				},
			});

			const streamInit: RequestInit & { duplex: "half" } = {
				method: "POST",
				headers: { "content-type": "text/plain; charset=utf-8" },
				body: stream,
				duplex: "half",
				signal: abort.signal,
			};
			try {
				await panelFetch(
					`/api/agent-link/exec-stream?jobId=${encodeURIComponent(job.jobId)}`,
					streamInit,
				);
			} catch (err) {
				abort.abort();
				throw err;
			}
			return;
		}

		throw new HttpError(400, "Unknown job action");
	} catch (error) {
		await reply({
			jobId: job.jobId,
			ok: false,
			status: error instanceof HttpError ? error.status : 500,
			error: error instanceof Error ? error.message : "Worker job failed",
		});
	}
};

const startReverseLinkLoop = (isStopped: () => boolean) => {
	let backoffMs = 1500;
	let registered = false;

	const run = async () => {
		console.log(
			`[dockyard-agent] connecting outbound to panel ${env.panelUrl}`,
		);
		while (!isStopped()) {
			try {
				if (!registered) {
					const regRes = await fetch(
						`${env.panelUrl}/api/agent-link/register`,
						{
							method: "POST",
							headers: {
								authorization: `Bearer ${env.agentToken}`,
								"content-type": "application/json",
							},
							body: JSON.stringify({
								...healthPayload(),
								bots: snapshotAllBots(),
							}),
						},
					);
					if (!regRes.ok) {
						throw new Error(`Register failed (HTTP ${regRes.status})`);
					}
					registered = true;
					reverseRegistered = true;
					backoffMs = 1500;
					console.log("[dockyard-agent] reverse link connected to panel");
				}

				const resources = getNodeResources(env.botsDir);
				const pollRes = await fetch(`${env.panelUrl}/api/agent-link/poll`, {
					method: "POST",
					headers: {
						authorization: `Bearer ${env.agentToken}`,
						"content-type": "application/json",
					},
					body: JSON.stringify({
						osInfo: resources.osInfo,
						resources,
						bots: snapshotAllBots(),
					}),
				});
				if (!pollRes.ok) {
					if (pollRes.status === 401) {
						registered = false;
						reverseRegistered = false;
					}
					throw new Error(`Poll failed (HTTP ${pollRes.status})`);
				}
				const payload = (await pollRes.json()) as { jobs?: ReverseJob[] };
				backoffMs = 1500;
				for (const job of payload.jobs ?? []) {
					void executeReverseJob(job);
				}
			} catch (error) {
				if (isStopped()) break;
				console.error(
					"[dockyard-agent] reverse link error:",
					error instanceof Error ? error.message : "disconnected",
				);
				await sleep(backoffMs);
				backoffMs = Math.min(backoffMs * 2, 10_000);
			}
		}
	};

	void run();
};

export const startAgentServer = async () => {
	await mkdir(env.botsDir, { recursive: true, mode: 0o700 });
	await chmod(env.botsDir, 0o700).catch(() => {});

	let stopped = false;

	const server = http.createServer(async (req, res) => {
		res.setHeader("X-Content-Type-Options", "nosniff");
		res.setHeader("Cache-Control", "no-store");
		try {
			const url = new URL(req.url ?? "/", "http://localhost");
			if (url.pathname === "/health" || url.pathname === "/") {
				return sendJson(res, 200, { ok: true, role: "agent" });
			}
			if (url.pathname === "/agent" || url.pathname.startsWith("/agent/")) {
				await routeAgent(req, res, url);
				return;
			}
			sendJson(res, 404, { error: "Not found" });
		} catch (error) {
			if (error instanceof HttpError) {
				return sendJson(res, error.status, { error: error.message });
			}
			console.error(
				"[dockyard-agent] error:",
				error instanceof Error ? error.message : "Unknown error",
			);
			if (!res.headersSent) {
				sendJson(res, 500, { error: "Internal server error" });
			}
		}
	});

	server.listen(env.port, env.host, () => {
		console.log(
			`[dockyard-agent] worker health/API listening on http://${env.host}:${env.port}`,
		);
		console.log(`[dockyard-agent] bot files live in ${env.botsDir}`);
	});

	if (env.panelUrl) {
		startReverseLinkLoop(() => stopped);
	}

	const bgMonitor = setInterval(() => {
		if (!stopped && reconcileBackgroundSessions()) {
			scheduleReverseSync();
		}
	}, 3000);
	bgMonitor.unref();

	const shutdown = async () => {
		stopped = true;
		clearInterval(bgMonitor);
		console.log("[dockyard-agent] shutting down...");
		server.close();
		for (const id of [...pendingRestarts.keys()]) clearPendingRestart(id);
		const running = [...sessions.entries()];
		for (const [id, session] of running) {
			session.stopping = true;
			session.shutdown = true;
			killExecsForBot(id);
			if (session.current) signalChild(session.current, "SIGTERM");
		}
		await sleep(1500);
		for (const [id, session] of running) {
			if (session.current) signalChild(session.current, "SIGKILL");
			await killBotProcesses(botRoot(id), id);
	await shredRuntimeEnv(id).catch(() => {});
		}
		process.exit(0);
	};

	process.on("SIGINT", () => void shutdown());
	process.on("SIGTERM", () => void shutdown());
};

if (env.role === "agent" && process.argv[1]?.endsWith("agent.mjs")) {
	startAgentServer().catch((error) => {
		console.error("[dockyard-agent] failed to start:", error);
		process.exit(1);
	});
}
