import { mkdir, open, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { botRoot } from "./source";

const LOG_LIMIT_BYTES = 8 * 1024 * 1024;
const TRIM_TO_BYTES = 2 * 1024 * 1024;

const queues = new Map<string, Promise<void>>();

const logPath = (id: string) => path.join(botRoot(id), "bot.log");

const enqueue = (id: string, task: () => Promise<void>) => {
	const previous = queues.get(id) ?? Promise.resolve();
	const next = previous.then(task).catch((error) => {
		console.error(`[dockyard] log write failed for ${id}:`, error);
	});
	queues.set(id, next);
	return next;
};

export const botLogPath = logPath;

export const appendLog = (id: string, chunk: Buffer | string) => {
	const data = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
	return enqueue(id, async () => {
		await mkdir(botRoot(id), { recursive: true });
		const file = await open(logPath(id), "a");
		try {
			await file.write(data);
		} finally {
			await file.close();
		}
	});
};

export const appendSystemLog = (id: string, message: string) =>
	appendLog(id, `[dockyard ${new Date().toISOString()}] ${message}\n`);

export const flushLogs = async (id: string) => {
	await (queues.get(id) ?? Promise.resolve());
	queues.delete(id);
};

export const rotateLog = async (id: string) => {
	const target = logPath(id);
	try {
		const info = await stat(target);
		if (info.size <= LOG_LIMIT_BYTES) return;
		const content = await readFile(target);
		await writeFile(target, content.subarray(content.length - TRIM_TO_BYTES));
	} catch {
		// No log yet.
	}
};

export type LogPage = {
	content: string;
	cursor: number;
	size: number;
};

export const readLog = async (id: string, cursor: number): Promise<LogPage> => {
	const target = logPath(id);
	let size = 0;
	try {
		size = (await stat(target)).size;
	} catch {
		return { content: "", cursor: 0, size: 0 };
	}

	const start = cursor >= 0 && cursor <= size ? cursor : 0;
	const end = Math.min(size, start + 256 * 1024);
	if (end === start) {
		return { content: "", cursor: start, size };
	}

	const file = await open(target, "r");
	try {
		const buffer = Buffer.alloc(end - start);
		await file.read(buffer, 0, buffer.length, start);
		return { content: buffer.toString("utf8"), cursor: end, size };
	} finally {
		await file.close();
	}
};
