import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import path from "node:path";
import { env } from "../env";
import { appendLog, appendSystemLog, flushLogs, rotateLog } from "./log";
import { botAppDir, botRoot } from "./source";
import * as store from "./store";
import {
	type Bot,
	DEFAULT_ENTRYPOINT,
	type Runtime,
} from "./types";

type Session = {
	child: ChildProcess | null;
	current: ChildProcess | null;
	stopping: boolean;
	starting: boolean;
	shutdown: boolean;
};

class StopRequested extends Error {
	constructor() {
		super("stopped");
	}
}

const sessions = new Map<string, Session>();

const sleep = (ms: number) =>
	new Promise((resolve) => setTimeout(resolve, ms));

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

const parseEnv = (text: string) => {
	const values: Record<string, string> = {};
	for (const line of text.split("\n")) {
		const trimmed = line.trim();
		if (!trimmed || trimmed.startsWith("#")) continue;
		const index = trimmed.indexOf("=");
		if (index <= 0) continue;
		const key = trimmed.slice(0, index).trim();
		if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
		let value = trimmed.slice(index + 1).trim();
		const quote = value[0];
		if (quote && (quote === "\"" || quote === "'") && value.endsWith(quote)) {
			value = value.slice(1, -1);
		}
		values[key] = value;
	}
	return values;
};

export const buildEnvironment = (bot: Bot) => {
	const environment: Record<string, string> = {};
	for (const key of ENV_ALLOWLIST) {
		const value = process.env[key];
		if (value) environment[key] = value;
	}
	environment.HOME = botRoot(bot.id);
	environment.NODE_ENV = "production";
	environment.PYTHONUNBUFFERED = "1";
	environment.PYTHONDONTWRITEBYTECODE = "1";
	return { ...environment, ...parseEnv(bot.env) };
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
		if (session.stopping) {
			resolve(-1);
			return;
		}
		appendSystemLog(bot.id, `$ ${path.basename(command)} ${args.join(" ")}`);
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
			appendSystemLog(bot.id, "creating Python virtual environment");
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
			appendSystemLog(bot.id, "installing requirements.txt");
			const installed = await runLogged(
				bot,
				session,
				path.join(virtualenv, "bin", "python"),
				["-m", "pip", "install", "--disable-pip-version-check", "-q", "-r", "requirements.txt"],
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
			appendSystemLog(bot.id, "installing npm dependencies");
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
		appendSystemLog(bot.id, `building Go bot (${buildTarget})`);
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
		return { command: python, args: ["-u", entrypoint], display: `python -u ${entrypoint}` };
	}
	if (bot.runtime === "node") {
		return { command: env.nodeBin, args: [entrypoint], display: `node ${entrypoint}` };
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
	status: session.stopping || code === 0 ? ("stopped" as const) : ("error" as const),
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

const launch = async (bot: Bot, session: Session) => {
	try {
		await rotateLog(bot.id);
		const entrypoint = bot.entrypoint || DEFAULT_ENTRYPOINT[bot.runtime];
		appendSystemLog(
			bot.id,
			`starting "${bot.name}" (${bot.runtime}, ${
				bot.startCommand ? `command ${bot.startCommand}` : `entrypoint ${entrypoint}`
			})`,
		);

		const directory = botAppDir(bot.id);
		if (!existsSync(directory)) {
			throw new Error("source directory is missing; delete and recreate the bot");
		}
		if (!bot.startCommand && !existsSync(path.join(directory, entrypoint))) {
			throw new Error(`entrypoint "${entrypoint}" was not found in the source`);
		}

		const environment = buildEnvironment(bot);
		await prepare(bot, session, directory, environment, entrypoint);
		if (session.stopping) throw new StopRequested();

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
		appendSystemLog(bot.id, `$ ${run.display}`);
		const child = spawn(run.command, run.args, {
			cwd: directory,
			env: environment,
			stdio: ["ignore", "pipe", "pipe"],
			detached: true,
		});
		session.child = child;
		session.current = child;

		child.stdout?.on("data", (chunk: Buffer) => void appendLog(bot.id, chunk));
		child.stderr?.on("data", (chunk: Buffer) => void appendLog(bot.id, chunk));
		child.once("spawn", () => {
			if (sessions.get(bot.id) !== session) return;
			session.starting = false;
			void store.updateBotStatus(bot.id, {
				status: "running",
				last_error: null,
				exit_code: null,
				started_at: new Date(),
			});
		});
		child.on("error", (error) => {
			if (session.current === child) session.current = null;
			if (session.child === child) session.child = null;
			session.starting = false;
			void appendSystemLog(bot.id, `process error: ${error.message}`);
			if (sessions.get(bot.id) === session) {
				sessions.delete(bot.id);
				void store.updateBotStatus(bot.id, {
					status: "error",
					last_error: `Could not start the bot: ${error.message}`,
					exit_code: null,
					started_at: null,
				});
			}
		});
		child.on("exit", (code, signal) => {
			child.stdout?.removeAllListeners("data");
			child.stderr?.removeAllListeners("data");
			if (session.current === child) session.current = null;
			if (session.child === child) session.child = null;
			session.starting = false;
			appendSystemLog(
				bot.id,
				`process exited (${signal ? `signal ${signal}` : `code ${code}`})`,
			);
			if (sessions.get(bot.id) === session) {
				sessions.delete(bot.id);
				void store.updateBotStatus(bot.id, finalStatus(session, code, signal));
			}
		});
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		session.starting = false;
		if (sessions.get(bot.id) === session) sessions.delete(bot.id);
		if (error instanceof StopRequested || session.stopping) {
			appendSystemLog(bot.id, "bot stopped before it started");
			await store.updateBotStatus(bot.id, {
				status: "stopped",
				desired_state: "stopped",
				last_error: null,
				exit_code: null,
				started_at: null,
			});
			return;
		}
		appendSystemLog(bot.id, `start failed: ${message}`);
		await store.updateBotStatus(bot.id, {
			status: "error",
			last_error: message,
			started_at: null,
		});
	}
};

export const startBot = async (bot: Bot) => {
	const existing = sessions.get(bot.id);
	if (existing && (existing.child || existing.starting)) return;

	const session: Session = {
		child: null,
		current: null,
		stopping: false,
		starting: true,
		shutdown: false,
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
	const session = sessions.get(id);
	await store.updateBotStatus(id, { desired_state: "stopped" });

	if (session) {
		session.stopping = true;
		const current = session.current;
		if (current) {
			await terminate(current);
		} else {
			await sleep(200);
		}
		if (sessions.get(id) === session && !session.child && !session.starting) {
			sessions.delete(id);
		}
	}
	await store.updateBotStatus(id, {
		status: "stopped",
		desired_state: "stopped",
		exit_code: null,
		last_error: null,
		started_at: null,
	});
	appendSystemLog(id, "bot stopped");
};

export const restartBot = async (bot: Bot) => {
	await stopBot(bot.id);
	const fresh = await store.getBot(bot.id);
	if (fresh) await startBot(fresh);
};

export const removeBot = async (id: string) => {
	await stopBot(id);
	await flushLogs(id);
	await rm(botRoot(id), {
		recursive: true,
		force: true,
		maxRetries: 5,
		retryDelay: 100,
	});
	await store.deleteBotRow(id);
};

export const resumeBots = async () => {
	const bots = await store.listBots();
	const wanted = bots.filter((bot) => bot.desiredState === "running");
	if (wanted.length === 0) return;
	console.log(`[dockyard] resuming ${wanted.length} bot(s)`);
	for (const bot of wanted) {
		await startBot(bot);
	}
};

export const stopAllBots = async () => {
	const running = [...sessions.entries()];
	for (const [id, session] of running) {
		session.stopping = true;
		session.shutdown = true;
		if (session.current) signalChild(session.current, "SIGTERM");
		console.log(`[dockyard] stopping bot ${id}`);
	}
	await sleep(1500);
	for (const [, session] of running) {
		if (session.current) signalChild(session.current, "SIGKILL");
	}
};
