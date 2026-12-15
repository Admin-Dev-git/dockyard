import { chmod, mkdir, open, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { createRedactor, shredFile, type SecretRedactor } from "./secrets";
import { botRoot } from "./source";
import { getBotSecrets } from "./store";

const LOG_LIMIT_BYTES = 8 * 1024 * 1024;
const TRIM_TO_BYTES = 2 * 1024 * 1024;

const queues = new Map<string, Promise<void>>();
const deletingIds = new Set<string>();
const redactorCache = new Map<string, SecretRedactor>();

const logPath = (id: string) => path.join(botRoot(id), "bot.log");

export const markDeleting = (id: string) => {
	deletingIds.add(id);
	redactorCache.delete(id);
};

export const unmarkDeleting = (id: string) => {
	deletingIds.delete(id);
	redactorCache.delete(id);
};

export const isBotDeleting = (id: string) => deletingIds.has(id);

export const invalidateRedactor = (id: string) => {
	redactorCache.delete(id);
};

export const getRedactor = async (id: string): Promise<SecretRedactor> => {
	const cached = redactorCache.get(id);
	if (cached) return cached;
	try {
		const secrets = await getBotSecrets(id);
		const redactor = createRedactor(secrets);
		redactorCache.set(id, redactor);
		return redactor;
	} catch {
		return createRedactor();
	}
};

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
	if (deletingIds.has(id)) return Promise.resolve();
	const rawText = typeof chunk === "string" ? chunk : chunk.toString("utf8");
	return enqueue(id, async () => {
		if (deletingIds.has(id)) return;
		const redactor = await getRedactor(id);
		const safeText = redactor(rawText);
		if (deletingIds.has(id)) return;
		await mkdir(botRoot(id), { recursive: true, mode: 0o700 });
		await chmod(botRoot(id), 0o700).catch(() => {});
		const file = await open(logPath(id), "a", 0o600);
		try {
			await file.write(Buffer.from(safeText, "utf8"));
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

export const clearLog = async (id: string) => {
	if (deletingIds.has(id)) return;
	await enqueue(id, async () => {
		if (deletingIds.has(id)) return;
		await shredFile(logPath(id));
	});
};

export const rotateLog = async (id: string) => {
	if (deletingIds.has(id)) return;
	const target = logPath(id);
	try {
		const info = await stat(target);
		if (info.size <= LOG_LIMIT_BYTES) return;
		const content = await readFile(target);
		await writeFile(target, content.subarray(content.length - TRIM_TO_BYTES), {
			mode: 0o600,
		});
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
		const redactor = await getRedactor(id);
		return {
			content: redactor(buffer.toString("utf8")),
			cursor: end,
			size,
		};
	} finally {
		await file.close();
	}
};
