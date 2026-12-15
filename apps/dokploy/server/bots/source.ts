import { spawn } from "node:child_process";
import {
	chmod,
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	rm,
	stat,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { env } from "../env";
import { HttpError } from "../http";
import type { Runtime, SourceInput } from "./types";

const MAX_FILES = 200;
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_TOTAL_BYTES = 10 * 1024 * 1024;
const MAX_SSH_KEY_BYTES = 32 * 1024;

export const botRoot = (id: string) => path.join(env.botsDir, id);
export const botAppDir = (id: string) => path.join(botRoot(id), "app");

const safeRelativePath = (raw: string) => {
	const value = String(raw ?? "").trim();
	if (!value || value.length > 240) {
		throw new HttpError(400, "Every file needs a valid relative path");
	}
	if (value.includes("\\") || value.startsWith("/") || value.includes("\0")) {
		throw new HttpError(400, `Unsafe file path: ${value}`);
	}
	const segments = value.split("/");
	for (const segment of segments) {
		if (segment === "" || segment === "." || segment === "..") {
			throw new HttpError(400, `Unsafe file path: ${value}`);
		}
	}
	return segments.join("/");
};

const scpLike = /^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:[^\s]+$/;

export const isSshUrl = (raw: string) =>
	/^(?:git\+)?ssh:\/\/[^\s]+$/i.test(raw) || scpLike.test(raw);

export const assertGitUrl = (raw: string) => {
	const url = String(raw ?? "").trim();
	const https = /^https:\/\/[^\s]+$/i.test(url);
	const ssh = isSshUrl(url);
	if (!https && !ssh) {
		throw new HttpError(
			400,
			"Git URL must start with https://, ssh:// or use user@host:owner/repo",
		);
	}
	if (url.length > 500) throw new HttpError(400, "Git URL is too long");
	return url;
};

export const normalizeSshKey = (raw: unknown) => {
	const key = String(raw ?? "").replace(/\r\n/g, "\n").trim();
	if (!key) return "";
	if (key.length > MAX_SSH_KEY_BYTES) {
		throw new HttpError(400, "SSH private key is too large (max 32 KB)");
	}
	if (key.includes("\0")) {
		throw new HttpError(400, "SSH private key contains invalid characters");
	}
	if (!/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(key)) {
		throw new HttpError(
			400,
			"SSH key must be an unencrypted private key in PEM or OpenSSH format",
		);
	}
	if (/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*ENCRYPTION/.test(key)) {
		throw new HttpError(
			400,
			"The SSH key appears to be passphrase-protected; use an unencrypted deploy key",
		);
	}
	return `${key}\n`;
};

type SshContext = { directory: string; environment: Record<string, string> };

const createSshContext = async (key: string): Promise<SshContext> => {
	const directory = await mkdtemp(path.join(tmpdir(), "dockyard-git-"));
	const keyFile = path.join(directory, "id_key");
	const knownHosts = path.join(directory, "known_hosts");
	await writeFile(keyFile, key, { mode: 0o600 });
	await chmod(keyFile, 0o600);
	await writeFile(knownHosts, "");
	const command = [
		"ssh",
		"-i",
		`'${keyFile}'`,
		"-o",
		"IdentitiesOnly=yes",
		"-o",
		"BatchMode=yes",
		"-o",
		"StrictHostKeyChecking=accept-new",
		"-o",
		`UserKnownHostsFile='${knownHosts}'`,
		"-o",
		"ConnectTimeout=20",
	].join(" ");
	return {
		directory,
		environment: {
			HOME: directory,
			GIT_SSH_COMMAND: command,
		},
	};
};

const cleanupSshContext = async (context: SshContext | null) => {
	if (!context) return;
	await rm(context.directory, { recursive: true, force: true }).catch(() => {});
};

export const cloneRepo = async (
	url: string,
	branch: string | undefined,
	destination: string,
	sshKey?: string | null,
) => {
	const context = sshKey ? await createSshContext(sshKey) : null;
	try {
		await new Promise<void>((resolve, reject) => {
			const args = ["clone", "--depth", "1", "--single-branch"];
			if (branch) args.push("--branch", branch);
			args.push("--", url, destination);

			const child = spawn("git", args, {
				stdio: ["ignore", "pipe", "pipe"],
				env: {
					...process.env,
					GIT_TERMINAL_PROMPT: "0",
					HOME: context?.environment.HOME ?? env.botsDir,
					...(context ? { GIT_SSH_COMMAND: context.environment.GIT_SSH_COMMAND } : {}),
				},
			});

			let output = "";
			const collect = (chunk: Buffer) => {
				output = (output + chunk.toString()).slice(-4000);
			};
			child.stdout.on("data", collect);
			child.stderr.on("data", collect);

			const timer = setTimeout(() => child.kill("SIGKILL"), 180_000);
			child.on("error", (error) => {
				clearTimeout(timer);
				reject(error);
			});
			child.on("exit", (code) => {
				clearTimeout(timer);
				if (code === 0) resolve();
				else {
					reject(
						new HttpError(
							400,
							`git clone failed: ${output.trim().split("\n").slice(-3).join(" ")}`,
						),
					);
				}
			});
		});
	} finally {
		await cleanupSshContext(context);
	}
};

export const readBranch = async (directory: string): Promise<string | null> => {
	try {
		const head = await readFile(path.join(directory, ".git", "HEAD"), "utf8");
		const match = head.match(/^ref:\s+refs\/heads\/(.+)\s*$/m);
		return match?.[1]?.trim() ?? null;
	} catch {
		return null;
	}
};

const fileExists = async (target: string) => {
	try {
		return (await stat(target)).isFile();
	} catch {
		return false;
	}
};

const firstExisting = async (directory: string, candidates: string[]) => {
	for (const candidate of candidates) {
		if (await fileExists(path.join(directory, candidate))) return candidate;
	}
	return null;
};

export type StartupDetection = {
	entrypoint: string | null;
	startCommand: string | null;
};

export const detectStartup = async (
	directory: string,
	runtime: Runtime,
): Promise<StartupDetection> => {
	if (runtime === "python") {
		let entrypoint = await firstExisting(directory, [
			"main.py",
			"bot.py",
			"app.py",
			"__main__.py",
		]);
		if (!entrypoint) {
			const entries = await readdir(directory, { withFileTypes: true }).catch(
				() => [],
			);
			entrypoint =
				entries
					.filter(
						(entry) =>
							entry.isFile() &&
							entry.name.endsWith(".py") &&
							!["setup.py", "conftest.py"].includes(entry.name),
					)
					.map((entry) => entry.name)
					.sort()[0] ?? null;
		}
		return { entrypoint, startCommand: null };
	}

	if (runtime === "node") {
		let main: string | null = null;
		let startCommand: string | null = null;
		try {
			const parsed = JSON.parse(
				await readFile(path.join(directory, "package.json"), "utf8"),
			) as { main?: unknown; scripts?: { start?: unknown } };
			if (typeof parsed.scripts?.start === "string" && parsed.scripts.start.trim()) {
				startCommand = "npm start";
			}
			if (typeof parsed.main === "string" && parsed.main.trim()) {
				try {
					main = safeRelativePath(parsed.main);
				} catch {
					main = null;
				}
			}
		} catch {
			// No package.json or invalid JSON; fall back to file candidates.
		}
		let entrypoint: string | null = null;
		if (main && (await fileExists(path.join(directory, main)))) {
			entrypoint = main;
		}
		if (!entrypoint) {
			entrypoint = await firstExisting(directory, [
				"index.js",
				"server.js",
				"bot.js",
				"app.js",
				"src/index.js",
				"src/server.js",
				"dist/index.js",
			]);
		}
		return { entrypoint, startCommand };
	}

	if (await fileExists(path.join(directory, "go.mod"))) {
		const entrypoint = await firstExisting(directory, [
			"main.go",
			"cmd/bot/main.go",
			"cmd/main.go",
			"cmd/server/main.go",
		]);
		return {
			entrypoint,
			startCommand: entrypoint ? "./.dockyard-bot" : null,
		};
	}
	return { entrypoint: null, startCommand: null };
};

const prepareFiles = (source: SourceInput & { type: "files" }) => {
	if (!Array.isArray(source.files) || source.files.length === 0) {
		throw new HttpError(400, "Upload at least one file");
	}
	if (source.files.length > MAX_FILES) {
		throw new HttpError(400, `At most ${MAX_FILES} files are allowed`);
	}

	const prepared: { relative: string; data: Buffer }[] = [];
	let total = 0;
	for (const file of source.files) {
		const relative = safeRelativePath(file.path);
		const encoding = file.encoding === "base64" ? "base64" : "utf8";
		const data = Buffer.from(String(file.content ?? ""), encoding);
		if (data.length > MAX_FILE_BYTES) {
			throw new HttpError(400, `File ${relative} is larger than 5 MB`);
		}
		total += data.length;
		if (total > MAX_TOTAL_BYTES) {
			throw new HttpError(400, "Upload is larger than 10 MB");
		}
		prepared.push({ relative, data });
	}
	return prepared;
};

export type PreparedSource = {
	branch: string | null;
	entrypoint: string | null;
	startCommand: string | null;
};

export const prepareSource = async (
	id: string,
	source: SourceInput,
	runtime: Runtime,
): Promise<PreparedSource> => {
	const directory = botAppDir(id);
	await rm(directory, { recursive: true, force: true });

	if (source.type === "git") {
		const url = assertGitUrl(source.url);
		const branch = source.branch?.trim() || undefined;
		if (branch && branch.length > 120) {
			throw new HttpError(400, "Git branch name is too long");
		}
		const sshKey = normalizeSshKey(source.sshKey) || null;
		await cloneRepo(url, branch, directory, sshKey);
		const detection = await detectStartup(directory, runtime);
		return {
			branch: (await readBranch(directory)) ?? branch ?? null,
			...detection,
		};
	}

	const files = prepareFiles(source);
	await mkdir(directory, { recursive: true });
	for (const file of files) {
		const target = path.join(directory, file.relative);
		await mkdir(path.dirname(target), { recursive: true });
		await writeFile(target, file.data);
	}
	const detection = await detectStartup(directory, runtime);
	return { branch: null, ...detection };
};
