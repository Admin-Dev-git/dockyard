import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { HttpError } from "../http";
import { appendSystemLog } from "./log";
import { buildEnvironment } from "./runner";
import { botAppDir } from "./source";
import type { Bot } from "./types";

const MAX_COMMAND_LENGTH = 4000;
const TIMEOUT_MS = 5 * 60 * 1000;

const killTree = (child: ReturnType<typeof spawn>) => {
	if (!child.pid) return;
	try {
		process.kill(-child.pid, "SIGKILL");
	} catch {
		try {
			child.kill("SIGKILL");
		} catch {}
	}
};

export const execInBot = (
	req: IncomingMessage,
	res: ServerResponse,
	bot: Bot,
	rawCommand: unknown,
) => {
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

	res.writeHead(200, {
		"content-type": "text/plain; charset=utf-8",
		"cache-control": "no-store",
		"x-content-type-options": "nosniff",
	});
	res.write(`$ ${command}\n`);
	appendSystemLog(bot.id, `[terminal] $ ${command}`);

	const child = spawn("/bin/bash", ["-lc", command], {
		cwd: directory,
		env: buildEnvironment(bot),
		stdio: ["ignore", "pipe", "pipe"],
		detached: true,
	});

	let finished = false;
	const write = (chunk: Buffer | string) => {
		if (!res.writableEnded) res.write(chunk);
	};
	const finish = (suffix: string) => {
		if (finished) return;
		finished = true;
		clearTimeout(timer);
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
	child.on("error", (error) => finish(`[dockyard] ${error.message}`));
	child.on("close", (code, signal) =>
		finish(signal ? `[exit: signal ${signal}]` : `[exit: ${code ?? "?"}]`),
	);

	res.on("close", () => {
		if (finished) return;
		finished = true;
		clearTimeout(timer);
		killTree(child);
	});

	void req;
};
