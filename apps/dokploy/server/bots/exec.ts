import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { HttpError } from "../http";
import { appendSystemLog, getRedactor, isBotDeleting } from "./log";
import { trackBotPgid } from "./process-cleanup";
import { buildEnvironment } from "./runner";
import { botAppDir } from "./source";
import { getBotEnvText } from "./store";
import type { Bot } from "./types";

const MAX_COMMAND_LENGTH = 4000;
const TIMEOUT_MS = 5 * 60 * 1000;

const activeExecs = new Map<string, Set<ChildProcess>>();

const killTree = (child: ChildProcess) => {
	if (!child.pid) return;
	try {
		process.kill(-child.pid, "SIGKILL");
	} catch {
		try {
			child.kill("SIGKILL");
		} catch {}
	}
};

export const killExecsForBot = (id: string) => {
	const set = activeExecs.get(id);
	if (!set) return;
	for (const child of set) {
		killTree(child);
	}
	activeExecs.delete(id);
};

export const execInBot = async (
	req: IncomingMessage,
	res: ServerResponse,
	bot: Bot,
	rawCommand: unknown,
) => {
	if (isBotDeleting(bot.id)) {
		throw new HttpError(409, "This service is being deleted");
	}
	const command = String(rawCommand ?? "").trim();
	if (!command) throw new HttpError(400, "Enter a command to run");
	if (command.length > MAX_COMMAND_LENGTH) {
		throw new HttpError(400, "Command is too long");
	}
	if (command.includes("\0")) {
		throw new HttpError(400, "Command contains invalid characters");
	}

	const directory = botAppDir(bot.id);
	if (!existsSync(directory)) {
		throw new HttpError(400, "This service has no source files yet");
	}

	const [envText, redactor] = await Promise.all([
		getBotEnvText(bot.id),
		getRedactor(bot.id),
	]);
	const safeCommand = redactor(command);

	res.writeHead(200, {
		"content-type": "text/plain; charset=utf-8",
		"cache-control": "no-store",
		"x-content-type-options": "nosniff",
	});
	res.write(`$ ${safeCommand}\n`);
	void appendSystemLog(bot.id, `[terminal] $ ${safeCommand}`);

	const child = spawn("/bin/bash", ["-lc", command], {
		cwd: directory,
		env: buildEnvironment(bot.id, envText),
		stdio: ["ignore", "pipe", "pipe"],
		detached: true,
	});
	trackBotPgid(bot.id, child.pid);

	let set = activeExecs.get(bot.id);
	if (!set) {
		set = new Set();
		activeExecs.set(bot.id, set);
	}
	set.add(child);

	let finished = false;
	const write = (chunk: Buffer | string) => {
		if (res.writableEnded) return;
		const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
		res.write(redactor(text));
	};
	const cleanup = () => {
		const current = activeExecs.get(bot.id);
		if (current) {
			current.delete(child);
			if (current.size === 0) activeExecs.delete(bot.id);
		}
	};
	const finish = (suffix: string) => {
		if (finished) return;
		finished = true;
		clearTimeout(timer);
		cleanup();
		write(`\n${suffix}\n`);
		if (!res.writableEnded) res.end();
	};

	const timer = setTimeout(() => {
		write(`\n[dockyard] command timed out after ${TIMEOUT_MS / 1000}s\n`);
		killTree(child);
	}, TIMEOUT_MS);
	timer.unref();

	child.stdout?.on("data", write);
	child.stderr?.on("data", write);
	child.on("error", (error) => finish(`[dockyard] ${redactor(error.message)}`));
	child.on("close", (code, signal) =>
		finish(signal ? `[exit: signal ${signal}]` : `[exit: ${code ?? "?"}]`),
	);

	res.on("close", () => {
		if (finished) return;
		finished = true;
		clearTimeout(timer);
		cleanup();
		killTree(child);
	});

	void req;
};
