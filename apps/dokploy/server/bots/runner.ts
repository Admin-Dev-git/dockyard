import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { chmod, copyFile, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { env } from "../env";
import { HttpError } from "../http";
import * as serverStore from "../servers/store";
import { killExecsForBot } from "./exec";
import {
	findBotProcesses,
	killBotProcesses,
	sumProcessMemoryBytes,
	trackBotPgid,
} from "./process-cleanup";
import {
	getRemoteTelemetry,
	remoteCleanupWorkspace,
	remoteExportFiles,
	remotePrepareSource,
	remoteRemoveBot,
	remoteRestartBot,
	remoteStartBot,
	remoteStopBot,
} from "./remote";
import {
	appendLog,
	appendSystemLog,
	flushLogs,
	invalidateRedactor,
	isBotDeleting,
	markDeleting,
	rotateLog,
	unmarkDeleting,
} from "./log";
import {
	buildMergedDotenv,
	createRedactor,
	envEntriesToRecord,
	parseEnvEntries,
	type SecretRedactor,
	shredAndRemoveDir,
	shredFile,
} from "./secrets";
import {
	botAppDir,
	botRoot,
	exportWorkspaceFiles,
	prepareSource,
} from "./source";
import * as store from "./store";
import { type Bot, DEFAULT_ENTRYPOINT, type SourceInput } from "./types";

type Session = {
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
	consecutive: number;
};

class StopRequested extends Error {
	constructor() {
		super("stopped");
	}
}

const sessions = new Map<string, Session>();
const pendingRestarts = new Map<string, PendingRestart>();

const RESTART_BACKOFF_MS = [2000, 5000, 12_000, 25_000, 45_000];
const MAX_CONSECUTIVE_RAPID_FAILURES = 5;
const HEALTHY_UPTIME_RESET_MS = 30_000;

const sleep = (ms: number) =>
	new Promise((resolve) => setTimeout(resolve, ms));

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

export const enrichBotWithTelemetry = (
	bot: Bot,
	serverNames?: Map<string, string>,
): Bot => {
	const serverName = bot.serverId
		? (serverNames?.get(bot.serverId) ?? bot.serverName ?? "Worker")
		: null;
	if (bot.serverId) {
		const remote = getRemoteTelemetry(bot.id);
		return {
			...bot,
			serverName,
			pid: remote?.pid ?? null,
			memoryBytes: remote?.memoryBytes ?? null,
			autoRestartAt: remote?.autoRestartAt ?? null,
		};
	}
	const session = sessions.get(bot.id);
	const pending = pendingRestarts.get(bot.id);
	if (session?.background) {
		const alive = findBotProcesses(botRoot(bot.id), bot.id);
		session.backgroundPids = alive;
		const pid = alive[0] ?? null;
		return {
			...bot,
			status: alive.length > 0 ? ("running" as const) : bot.status,
			serverName: null,
			pid,
			memoryBytes: pid ? sumProcessMemoryBytes(alive) : null,
			autoRestartAt: pending?.at ?? null,
		};
	}
	const pid = session?.child?.pid ?? null;
	return {
		...bot,
		serverName: null,
		pid,
		memoryBytes: pid ? readProcessMemoryBytes(pid) : null,
		autoRestartAt: pending?.at ?? null,
	};
};

export const enrichBotsWithTelemetry = async (bots: Bot[]): Promise<Bot[]> => {
	const hasRemote = bots.some((b) => Boolean(b.serverId));
	let serverNames: Map<string, string> | undefined;
	if (hasRemote) {
		const servers = await serverStore.listServers();
		serverNames = new Map(servers.map((s) => [s.id, s.name]));
	}
	return bots.map((bot) => enrichBotWithTelemetry(bot, serverNames));
};

export const enrichSingleBotWithTelemetry = async (bot: Bot): Promise<Bot> => {
	if (!bot.serverId) return enrichBotWithTelemetry(bot);
	const server = await serverStore.getServer(bot.serverId);
	const map = server ? new Map([[server.id, server.name]]) : undefined;
	return enrichBotWithTelemetry(bot, map);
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

export const buildEnvironment = (botId: string, envText: string) => {
	const environment: Record<string, string> = {};
	for (const key of ENV_ALLOWLIST) {
		const value = process.env[key];
		if (value) environment[key] = value;
	}
	environment.HOME = botRoot(botId);
	environment.DOCKYARD_SERVICE_ID = botId;
	environment.NODE_ENV = "production";
	environment.PYTHONUNBUFFERED = "1";
	environment.PYTHONDONTWRITEBYTECODE = "1";
	const parsed = envEntriesToRecord(parseEnvEntries(envText));
	return { ...environment, ...parsed };
};

const runLogged = (
	bot: Bot,
	session: Session,
	command: string,
	args: string[],
	cwd: string,
	environment: Record<string, string>,
) =>
	new Promise<number>((resolve, reject) => {
		if (session.stopping || isBotDeleting(bot.id)) {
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

const prepare = async (
	bot: Bot,
	session: Session,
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

const buildRunCommand = (bot: Bot, entrypoint: string, directory: string) => {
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

const finalStatus = (
	session: Session,
	code: number | null,
	signal: NodeJS.Signals | null,
) => ({
	status:
		session.stopping || code === 0 ? ("stopped" as const) : ("error" as const),
	exit_code: code,
	last_error:
		session.stopping || code === 0
			? null
			: signal
				? `Killed by signal ${signal}`
				: `Exited with code ${code ?? "?"}`,
	started_at: null,
	...(session.stopping && !session.shutdown
		? { desired_state: "stopped" as const }
		: {}),
});

const scheduleAutoRestart = async (
	botId: string,
	code: number | null,
	session: Session,
) => {
	if (session.stopping || session.shutdown || isBotDeleting(botId)) return;
	const fresh = await store.getBot(botId);
	if (!fresh || fresh.desiredState !== "running") return;

	const shouldRestart =
		fresh.restartPolicy === "always" ||
		(fresh.restartPolicy === "on-failure" && code !== 0);
	if (!shouldRestart) return;

	const ranMs = session.spawnedAt ? Date.now() - session.spawnedAt : 0;
	const nextConsecutive =
		ranMs >= HEALTHY_UPTIME_RESET_MS ? 1 : session.consecutiveFailures + 1;

	if (nextConsecutive > MAX_CONSECUTIVE_RAPID_FAILURES) {
		void appendSystemLog(
			botId,
			`[runner] auto-restart paused after ${MAX_CONSECUTIVE_RAPID_FAILURES} rapid exits; fix the error and start manually`,
		);
		return;
	}

	const delayMs =
		RESTART_BACKOFF_MS[
			Math.min(nextConsecutive - 1, RESTART_BACKOFF_MS.length - 1)
		] ?? 5000;
	const at = new Date(Date.now() + delayMs).toISOString();

	clearPendingRestart(botId);
	void appendSystemLog(
		botId,
		`[runner] policy "${fresh.restartPolicy}": scheduling restart #${fresh.restartCount + 1} in ${Math.round(delayMs / 1000)}s`,
	);

	const timer = setTimeout(() => {
		pendingRestarts.delete(botId);
		void (async () => {
			if (isBotDeleting(botId)) return;
			const latest = await store.getBot(botId);
			if (!latest || latest.desiredState !== "running") return;
			await store.updateBotStatus(botId, {
				restart_count: latest.restartCount + 1,
			});
			await startBot(latest, nextConsecutive);
		})();
	}, delayMs);
	timer.unref();

	pendingRestarts.set(botId, {
		timer,
		at,
		consecutive: nextConsecutive,
	});
};

const envManagedMarker = (id: string) =>
	path.join(botRoot(id), ".dockyard-env-managed");
const envBackupPath = (id: string) =>
	path.join(botRoot(id), ".env.repo-backup");

/**
 * Materializes an ephemeral mode-0600 app/.env while the bot is running so code
 * using dotenv_values('.env') or load_dotenv(override=True) receives Vault secrets.
 * Shredded immediately on stop, exit, or delete.
 */
const materializeRuntimeEnv = async (
	bot: Bot,
	vaultEnvText: string,
	directory: string,
) => {
	if (!bot.syncEnvFile || !vaultEnvText.trim()) return;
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

	const merged = buildMergedDotenv(existingDotenv, vaultEnvText);
	if (!merged) return;
	await writeFile(marker, "1\n", { mode: 0o600 });
	await writeFile(envFile, `${merged}\n`, { mode: 0o600 });
	await chmod(envFile, 0o600).catch(() => {});
};

/** Zero-shreds the ephemeral runtime app/.env file and restores any original repo template. */
export const shredRuntimeEnv = async (id: string) => {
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

const launch = async (bot: Bot, session: Session) => {
	let redact: SecretRedactor = createRedactor();
	try {
		if (isBotDeleting(bot.id) || session.stopping) throw new StopRequested();
		const secrets = await store.getBotSecrets(bot.id);
		redact = createRedactor(secrets);

		await chmod(botRoot(bot.id), 0o700).catch(() => {});
		await rotateLog(bot.id);
		const entrypoint = bot.entrypoint || DEFAULT_ENTRYPOINT[bot.runtime];
		void appendSystemLog(
			bot.id,
			`starting "${bot.name}" (${bot.runtime}, ${
				bot.startCommand
					? `command ${bot.startCommand}`
					: `entrypoint ${entrypoint}`
			})`,
		);

		const directory = botAppDir(bot.id);
		if (!existsSync(directory)) {
			throw new Error("source directory is missing; delete and recreate the bot");
		}
		await chmod(directory, 0o700).catch(() => {});
		if (!bot.startCommand && !existsSync(path.join(directory, entrypoint))) {
			throw new Error(`entrypoint "${entrypoint}" was not found in the source`);
		}

		const environment = buildEnvironment(bot.id, secrets.envText);
		await materializeRuntimeEnv(bot, secrets.envText, directory);
		await prepare(bot, session, directory, environment, entrypoint);
		if (session.stopping || isBotDeleting(bot.id)) throw new StopRequested();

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
			if (!isBotDeleting(bot.id)) {
				void store.updateBotStatus(bot.id, {
					status: "running",
					last_error: null,
					exit_code: null,
					started_at: new Date(),
				});
			}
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
				if (!isBotDeleting(bot.id)) {
					void store
						.updateBotStatus(bot.id, {
							status: "error",
							last_error: `Could not start the bot: ${safeMessage}`,
							exit_code: null,
							started_at: null,
						})
						.then(() => scheduleAutoRestart(bot.id, 1, session));
				}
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
					!isBotDeleting(bot.id) &&
					code === 0
						? findBotProcesses(botRoot(bot.id), bot.id)
						: [];
				if (bgPids.length > 0) {
					session.background = true;
					session.backgroundPids = bgPids;
					void appendSystemLog(
						bot.id,
						`wrapper exited (code 0); monitoring background process(es) pid ${bgPids.join(", ")}`,
					);
					if (!isBotDeleting(bot.id)) {
						void store.updateBotStatus(bot.id, {
							status: "running",
							last_error: null,
							exit_code: null,
						});
					}
					return;
				}
				sessions.delete(bot.id);
				void shredRuntimeEnv(bot.id);
				if (!isBotDeleting(bot.id)) {
					void store
						.updateBotStatus(bot.id, finalStatus(session, code, signal))
						.then(() => scheduleAutoRestart(bot.id, code, session));
				}
			}
		});
	} catch (error) {
		const rawMessage = error instanceof Error ? error.message : String(error);
		const safeMessage = redact(rawMessage);
		session.starting = false;
		if (sessions.get(bot.id) === session) sessions.delete(bot.id);
		await shredRuntimeEnv(bot.id).catch(() => {});
		if (
			error instanceof StopRequested ||
			session.stopping ||
			isBotDeleting(bot.id)
		) {
			void appendSystemLog(bot.id, "bot stopped before it started");
			if (!isBotDeleting(bot.id)) {
				await store.updateBotStatus(bot.id, {
					status: "stopped",
					desired_state: "stopped",
					last_error: null,
					exit_code: null,
					started_at: null,
				});
			}
			return;
		}
		void appendSystemLog(bot.id, `start failed: ${safeMessage}`);
		await store.updateBotStatus(bot.id, {
			status: "error",
			last_error: safeMessage,
			started_at: null,
		});
		await scheduleAutoRestart(bot.id, 1, session);
	}
};

export const startBot = async (bot: Bot, consecutiveFailures = 0) => {
	if (bot.serverId) {
		await remoteStartBot(bot);
		return;
	}
	if (isBotDeleting(bot.id)) return;
	clearPendingRestart(bot.id);
	const existing = sessions.get(bot.id);
	if (
		existing &&
		(existing.child ||
			existing.starting ||
			(existing.background &&
				findBotProcesses(botRoot(bot.id), bot.id).length > 0))
	) {
		return;
	}

	const session: Session = {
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
	await store.updateBotStatus(bot.id, {
		status: "starting",
		desired_state: "running",
		last_error: null,
		exit_code: null,
		started_at: null,
	});
	void launch(bot, session);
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
		killTimer = setTimeout(() => {
			signalChild(child, "SIGKILL");
		}, 5000);
		bailTimer = setTimeout(done, 6500);
		killTimer.unref();
		bailTimer.unref();
	});
};

export const stopBot = async (id: string) => {
	if (!isBotDeleting(id)) {
		const existing = await store.getBot(id);
		if (existing?.serverId) {
			await remoteStopBot(existing);
			return;
		}
	}
	clearPendingRestart(id);
	const session = sessions.get(id);
	killExecsForBot(id);

	if (!isBotDeleting(id)) {
		await store.updateBotStatus(id, { desired_state: "stopped" });
	}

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

	if (!isBotDeleting(id)) {
		await store.updateBotStatus(id, {
			status: "stopped",
			desired_state: "stopped",
			exit_code: null,
			last_error: null,
			started_at: null,
		});
		void appendSystemLog(id, "bot stopped");
	}
};

export const restartBot = async (bot: Bot) => {
	if (bot.serverId) {
		await remoteRestartBot(bot);
		return;
	}
	await stopBot(bot.id);
	const fresh = await store.getBot(bot.id);
	if (fresh) await startBot(fresh);
};

export const startAllBots = async () => {
	const bots = await store.listBots();
	let started = 0;
	for (const bot of bots) {
		if (bot.status === "stopped" || bot.status === "error") {
			await startBot(bot);
			started += 1;
		}
	}
	return { total: bots.length, started };
};

export const stopAllRunningBots = async () => {
	const bots = await store.listBots();
	let stopped = 0;
	for (const bot of bots) {
		if (
			bot.status === "running" ||
			bot.status === "starting" ||
			pendingRestarts.has(bot.id)
		) {
			await stopBot(bot.id);
			stopped += 1;
		}
	}
	return { total: bots.length, stopped };
};

export const restartAllRunningBots = async () => {
	const bots = await store.listBots();
	let restarted = 0;
	for (const bot of bots) {
		if (bot.status === "running" || bot.status === "starting") {
			await restartBot(bot);
			restarted += 1;
		}
	}
	return { total: bots.length, restarted };
};

export const removeBot = async (id: string) => {
	const existing = await store.getBot(id);
	if (existing?.serverId) {
		await remoteRemoveBot(existing);
		return;
	}
	markDeleting(id);
	clearPendingRestart(id);
	try {
		killExecsForBot(id);
		await stopBot(id);
		await flushLogs(id);
		invalidateRedactor(id);
		await shredAndRemoveDir(botRoot(id));
		await store.deleteBotRow(id);
	} finally {
		unmarkDeleting(id);
	}
};

/** Shreds and removes any orphaned service directories on disk not present in PostgreSQL. */
export const sweepOrphanedBotDirs = async () => {
	try {
		const validIds = new Set(await store.listBotIds());
		const entries = await readdir(env.botsDir, { withFileTypes: true }).catch(
			() => [],
		);
		for (const entry of entries) {
			if (!entry.isDirectory()) continue;
			if (!validIds.has(entry.name)) {
				const dir = path.join(env.botsDir, entry.name);
				await killBotProcesses(dir, entry.name).catch(() => {});
				await shredAndRemoveDir(dir).catch(() => {});
			}
		}
	} catch (error) {
		console.error("[dockyard] orphan cleanup failed:", error);
	}
};

export const resumeBots = async () => {
	const bots = await store.listBots();
	for (const bot of bots) {
		if (!bot.serverId && bot.desiredState !== "running") {
			await shredRuntimeEnv(bot.id).catch(() => {});
		}
	}
	const wanted = bots.filter(
		(bot) => !bot.serverId && bot.desiredState === "running",
	);
	if (wanted.length === 0) return;
	console.log(`[dockyard] resuming ${wanted.length} local bot(s)`);
	for (const bot of wanted) {
		await startBot(bot);
	}
};

export const stopAllBots = async () => {
	for (const id of [...pendingRestarts.keys()]) {
		clearPendingRestart(id);
	}
	const running = [...sessions.entries()];
	for (const [id, session] of running) {
		session.stopping = true;
		session.shutdown = true;
		killExecsForBot(id);
		if (session.current) signalChild(session.current, "SIGTERM");
		console.log(`[dockyard] stopping bot ${id}`);
	}
	await sleep(1500);
	for (const [id, session] of running) {
		if (session.current) signalChild(session.current, "SIGKILL");
		await killBotProcesses(botRoot(id), id);
		await shredRuntimeEnv(id).catch(() => {});
	}
};

export const startLocalMonitorLoop = () => {
	const reconcile = async () => {
		try {
			const bots = await store.listBots();
			for (const bot of bots) {
				if (bot.serverId || isBotDeleting(bot.id)) continue;
				const session = sessions.get(bot.id);
				if (session?.background) {
					const alive = findBotProcesses(botRoot(bot.id), bot.id);
					if (alive.length > 0) {
						session.backgroundPids = alive;
						if (bot.status !== "running") {
							await store.updateBotStatus(bot.id, {
								status: "running",
								last_error: null,
								exit_code: null,
							});
						}
					} else {
						sessions.delete(bot.id);
						await shredRuntimeEnv(bot.id).catch(() => {});
						void appendSystemLog(bot.id, "background process(es) exited");
						if (!session.stopping && !session.shutdown) {
							await store.updateBotStatus(
								bot.id,
								finalStatus(session, 0, null),
							);
							await scheduleAutoRestart(bot.id, 0, session);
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
						await store.updateBotStatus(bot.id, {
							status: "running",
							desired_state: "running",
							last_error: null,
							exit_code: null,
							started_at: bot.startedAt ? new Date(bot.startedAt) : new Date(),
						});
					}
				}
			}
		} catch {
			// transient DB error handled cleanly
		}
	};

	const timer = setInterval(() => {
		void reconcile();
	}, 3000);
	timer.unref();
	return () => clearInterval(timer);
};

export const moveBot = async (
	bot: Bot,
	targetServerId: string | null,
): Promise<Bot> => {
	const currentServerId = bot.serverId ?? null;
	const nextServerId = targetServerId ? targetServerId.trim() : null;
	if (currentServerId === nextServerId) {
		throw new HttpError(400, "Service is already on this server");
	}
	if (nextServerId) {
		const targetServer = await serverStore.getServer(nextServerId);
		if (!targetServer) {
			throw new HttpError(404, "Target server not found");
		}
		if (targetServer.status !== "online") {
			throw new HttpError(
				502,
				`Target server "${targetServer.name}" is currently ${targetServer.status}`,
			);
		}
	}

	const wasRunning =
		bot.status === "running" ||
		bot.status === "starting" ||
		bot.desiredState === "running";

	await stopBot(bot.id);

	let sourceInput: SourceInput;
	if (bot.sourceType === "git" && bot.gitUrl) {
		const secrets = await store.getBotSecrets(bot.id);
		sourceInput = {
			type: "git",
			url: bot.gitUrl,
			branch: bot.gitBranch ?? undefined,
			sshKey: secrets.sshKey ?? undefined,
			token: secrets.gitToken ?? undefined,
		};
	} else {
		const files = currentServerId
			? await remoteExportFiles(currentServerId, bot.id)
			: await exportWorkspaceFiles(botAppDir(bot.id));
		sourceInput = { type: "files", files };
	}

	if (nextServerId) {
		await remotePrepareSource(nextServerId, bot.id, sourceInput, bot.runtime);
	} else {
		await prepareSource(bot.id, sourceInput, bot.runtime);
	}

	const updated = await store.updateBotServer(bot.id, nextServerId);
	if (!updated) throw new HttpError(404, "Service not found");

	if (currentServerId) {
		await remoteCleanupWorkspace(currentServerId, bot.id);
	} else {
		invalidateRedactor(bot.id);
		await shredAndRemoveDir(botRoot(bot.id)).catch(() => {});
	}

	if (wasRunning) {
		await startBot(updated);
	}

	const fresh = await store.getBot(bot.id);
	return enrichSingleBotWithTelemetry(fresh ?? updated);
};
