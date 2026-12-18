import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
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
import { createRedactor, shredFile } from "./secrets";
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
	let url = String(raw ?? "").trim();
	if (/^git\+ssh:\/\//i.test(url)) {
		url = url.replace(/^git\+ssh:\/\//i, "ssh://");
	}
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

/** Strips any embedded user/token credentials from an HTTPS git URL so secrets are never persisted in git_url. */
export const extractGitCredentialsFromUrl = (rawUrl: string) => {
	if (!/^https:\/\//i.test(rawUrl)) {
		return { cleanUrl: rawUrl, embeddedToken: null as string | null };
	}
	try {
		const parsed = new URL(rawUrl);
		const embedded = parsed.password || parsed.username || "";
		if (!embedded) {
			return { cleanUrl: rawUrl, embeddedToken: null as string | null };
		}
		parsed.username = "";
		parsed.password = "";
		return {
			cleanUrl: parsed.toString(),
			embeddedToken: decodeURIComponent(embedded),
		};
	} catch {
		return { cleanUrl: rawUrl, embeddedToken: null as string | null };
	}
};

export const normalizeGitToken = (raw: unknown) => {
	const token = String(raw ?? "").trim();
	if (!token) return "";
	if (token.length > 4096) {
		throw new HttpError(400, "Access token is too long");
	}
	if (/[\r\n\0]/.test(token)) {
		throw new HttpError(400, "Access token contains invalid characters");
	}
	return token;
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
	if (
		/-----BEGIN ENCRYPTED PRIVATE KEY-----/.test(key) ||
		/Proc-Type:\s*4,ENCRYPTED/i.test(key)
	) {
		throw new HttpError(
			400,
			"The SSH key appears to be passphrase-protected; use an unencrypted deploy key",
		);
	}
	return `${key}\n`;
};

type GitAuthContext = { directory: string; environment: Record<string, string> };

const createGitAuthContext = async (options: {
	sshKey?: string | null;
	token?: string | null;
}): Promise<GitAuthContext | null> => {
	const sshKey = options.sshKey || null;
	const token = options.token || null;
	if (!sshKey && !token) return null;

	const directory = await mkdtemp(path.join(tmpdir(), "dockyard-git-"));
	await chmod(directory, 0o700).catch(() => {});
	const environment: Record<string, string> = {
		HOME: directory,
	};

	if (sshKey) {
		const keyFile = path.join(directory, "id_key");
		const knownHosts = path.join(directory, "known_hosts");
		await writeFile(keyFile, sshKey, { mode: 0o600 });
		await chmod(keyFile, 0o600);
		await writeFile(knownHosts, "", { mode: 0o600 });
		environment.GIT_SSH_COMMAND = [
			"ssh",
			"-F",
			"/dev/null",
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
	}

	if (token) {
		const askpassFile = path.join(directory, "askpass.sh");
		const script = [
			"#!/bin/sh",
			'case "$1" in',
			'  *Username*|*username*) printf "%s\\n" "x-access-token" ;;',
			'  *) printf "%s\\n" "$DOCKYARD_GIT_ASKPASS_TOKEN" ;;',
			"esac",
			"",
		].join("\n");
		await writeFile(askpassFile, script, { mode: 0o700 });
		await chmod(askpassFile, 0o700);
		environment.GIT_ASKPASS = askpassFile;
		environment.DOCKYARD_GIT_ASKPASS_TOKEN = token;
	}

	return { directory, environment };
};

const cleanupGitAuthContext = async (context: GitAuthContext | null) => {
	if (!context) return;
	await shredFile(path.join(context.directory, "id_key")).catch(() => {});
	await shredFile(path.join(context.directory, "askpass.sh")).catch(() => {});
	await rm(context.directory, { recursive: true, force: true }).catch(() => {});
};

export const cloneRepo = async (
	url: string,
	branch: string | undefined,
	destination: string,
	sshKey?: string | null,
	timeoutMs = 180_000,
	token?: string | null,
) => {
	const { cleanUrl, embeddedToken } = extractGitCredentialsFromUrl(url);
	const effectiveToken = token || embeddedToken || null;
	const context = await createGitAuthContext({
		sshKey,
		token: effectiveToken,
	});
	try {
		await new Promise<void>((resolve, reject) => {
			const args = ["clone", "--depth", "1", "--single-branch"];
			if (branch) args.push("--branch", branch);
			args.push("--", cleanUrl, destination);

			const child = spawn("git", args, {
				stdio: ["ignore", "pipe", "pipe"],
				env: {
					...process.env,
					GIT_TERMINAL_PROMPT: "0",
					HOME: context?.environment.HOME ?? env.botsDir,
					...(context?.environment ?? {}),
				},
			});

			let output = "";
			let timedOut = false;
			const collect = (chunk: Buffer) => {
				output = (output + chunk.toString()).slice(-4000);
			};
			child.stdout.on("data", collect);
			child.stderr.on("data", collect);

			const timer = setTimeout(() => {
				timedOut = true;
				child.kill("SIGKILL");
			}, timeoutMs);
			child.on("error", (error) => {
				clearTimeout(timer);
				reject(error);
			});
			child.on("exit", (code) => {
				clearTimeout(timer);
				if (code === 0) resolve();
				else {
					const redact = createRedactor({ sshKey, gitToken: effectiveToken });
					const detail = timedOut
						? `timed out after ${Math.round(timeoutMs / 1000)}s`
						: redact(output.trim().split("\n").slice(-3).join(" ")) ||
							"unknown error";
					reject(new HttpError(400, `git clone failed: ${detail}`));
				}
			});
		});
	} finally {
		await cleanupGitAuthContext(context);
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

const SKIP_DIRECTORY_NAMES = new Set([
	".git",
	".next",
	".mypy_cache",
	".pytest_cache",
	".tox",
	".venv",
	"__pycache__",
	"build",
	"dist",
	"node_modules",
	"venv",
]);

const shellQuote = (value: string) =>
	/^[A-Za-z0-9_./:@%+=,-]+$/.test(value)
		? value
		: `'${value.replaceAll("'", `'\\''`)}'`;

const listFiles = async (directory: string, maxDepth = 2) => {
	const files: string[] = [];
	const walk = async (relative: string, depth: number) => {
		const entries = await readdir(path.join(directory, relative), {
			withFileTypes: true,
		}).catch(() => []);
		for (const entry of entries) {
			const next = relative ? `${relative}/${entry.name}` : entry.name;
			if (entry.isDirectory()) {
				if (
					depth >= maxDepth ||
					SKIP_DIRECTORY_NAMES.has(entry.name) ||
					entry.name.startsWith(".")
				) {
					continue;
				}
				await walk(next, depth + 1);
			} else if (entry.isFile()) {
				files.push(next);
			}
		}
	};
	await walk("", 0);
	return files.sort();
};

const isTestPath = (file: string) =>
	file.split("/").some((part) => part === "test" || part === "tests");

const commandForScript = async (directory: string, script: string) => {
	const firstLine =
		(
			await readFile(path.join(directory, script), "utf8").catch(() => "")
		).split(/\r?\n/, 1)[0] ?? "";
	if (/python/i.test(firstLine)) return `python3 ${shellQuote(script)}`;
	if (/\bnode\b/i.test(firstLine)) return `node ${shellQuote(script)}`;
	return `${/bash/i.test(firstLine) ? "bash" : "sh"} ${shellQuote(script)}`;
};

const detectStartScript = async (directory: string) => {
	for (const script of ["start.sh", "run.sh", "bot.sh", "entrypoint.sh"]) {
		if (await fileExists(path.join(directory, script))) {
			return commandForScript(directory, script);
		}
	}
	return null;
};

const detectProcfile = async (directory: string) => {
	const file = path.join(directory, "Procfile");
	if (!(await fileExists(file))) return null;
	const text = await readFile(file, "utf8").catch(() => "");
	for (const line of text.split(/\r?\n/)) {
		const match = line.match(/^\s*web:\s*(.+?)\s*$/);
		const command = match?.[1];
		if (command) return command;
	}
	return null;
};

export const detectStartup = async (
	directory: string,
	runtime: Runtime,
): Promise<StartupDetection> => {
	const procfile = await detectProcfile(directory);
	const script = await detectStartScript(directory);

	if (runtime === "python") {
		let entrypoint = await firstExisting(directory, [
			"main.py",
			"bot.py",
			"app.py",
			"__main__.py",
			"src/main.py",
			"src/bot.py",
			"src/app.py",
			"app/main.py",
			"bot/main.py",
		]);
		if (!entrypoint) {
			const files = await listFiles(directory, 3);
			const packageMain = files
				.filter((file) => file.endsWith("/__main__.py") && !isTestPath(file))
				.sort(
					(a, b) =>
						a.split("/").length - b.split("/").length || a.localeCompare(b),
				)[0];
			if (packageMain) entrypoint = packageMain;
		}
		if (!entrypoint) {
			const files = await listFiles(directory, 3);
			entrypoint =
				files.find(
					(file) =>
						file.endsWith(".py") &&
						!["setup.py", "conftest.py"].includes(path.posix.basename(file)) &&
						!isTestPath(file),
				) ?? null;
		}

		let defaultCommand: string | null = null;
		if (entrypoint) {
			const directoryPart = path.posix.dirname(entrypoint);
			const moduleName = entrypoint.endsWith("/__main__.py")
				? directoryPart.replaceAll("/", ".")
				: "";
			if (
				moduleName &&
				/^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/.test(moduleName)
			) {
				defaultCommand = `python3 -u -m ${moduleName}`;
			} else {
				defaultCommand = `python3 -u ${shellQuote(entrypoint)}`;
			}
		}
		return {
			entrypoint,
			startCommand: procfile ?? script ?? defaultCommand,
		};
	}

	if (runtime === "node") {
		let main: string | null = null;
		let packageStart: string | null = null;
		try {
			const parsed = JSON.parse(
				await readFile(path.join(directory, "package.json"), "utf8"),
			) as { main?: unknown; scripts?: { start?: unknown } };
			if (
				typeof parsed.scripts?.start === "string" &&
				parsed.scripts.start.trim()
			) {
				packageStart = "npm start";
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
				"src/bot.js",
				"src/app.js",
				"dist/index.js",
			]);
		}
		return {
			entrypoint,
			startCommand:
				procfile ??
				packageStart ??
				script ??
				(entrypoint ? `node ${shellQuote(entrypoint)}` : null),
		};
	}

	if (await fileExists(path.join(directory, "go.mod"))) {
		let entrypoint = await firstExisting(directory, [
			"main.go",
			"cmd/bot/main.go",
			"cmd/main.go",
			"cmd/server/main.go",
		]);
		if (!entrypoint) {
			const files = await listFiles(directory, 3);
			entrypoint =
				files.find((file) => /^cmd\/[^/]+\/main\.go$/.test(file)) ?? null;
		}
		return {
			entrypoint,
			startCommand:
				procfile ?? (entrypoint ? "./.dockyard-bot" : script),
		};
	}
	const mainGo = await firstExisting(directory, ["main.go"]);
	return {
		entrypoint: mainGo,
		startCommand:
			procfile ?? script ?? (mainGo ? `go run ${shellQuote(mainGo)}` : null),
	};
};

const detectRepoRuntime = async (
	directory: string,
	runtimes: Record<Runtime, StartupDetection>,
): Promise<Runtime | null> => {
	const top = new Set(
		(await readdir(directory, { withFileTypes: true }).catch(() => [])).map(
			(entry) => entry.name,
		),
	);
	let python = 0;
	let node = 0;
	let go = 0;

	if (top.has("go.mod")) go += 5;
	if (runtimes.go.entrypoint) go += 1;

	if (top.has("package.json")) {
		node += 2;
		try {
			const parsed = JSON.parse(
				await readFile(path.join(directory, "package.json"), "utf8"),
			) as { scripts?: { start?: unknown } };
			if (
				typeof parsed.scripts?.start === "string" &&
				parsed.scripts.start.trim()
			) {
				node += 1;
			}
		} catch {
			// ignore malformed package.json
		}
	}
	if (runtimes.node.entrypoint) node += 1;

	if (top.has("requirements.txt")) python += 3;
	if (top.has("pyproject.toml") || top.has("Pipfile")) python += 2;
	if (runtimes.python.entrypoint) python += 2;
	if (runtimes.python.startCommand?.startsWith("python")) python += 1;

	if (go === 0 && node === 0 && python === 0) return null;
	if (go >= node && go >= python) return "go";
	if (node >= python) return "node";
	return "python";
};

export type RepoInspection = {
	branch: string | null;
	runtime: Runtime | null;
	entrypoint: string | null;
	startCommand: string | null;
	runtimes: Record<Runtime, StartupDetection>;
};

export const inspectRepo = async ({
	url,
	branch,
	sshKey,
	token,
}: {
	url: string;
	branch?: string;
	sshKey?: string | null;
	token?: string | null;
}): Promise<RepoInspection> => {
	const repoUrl = assertGitUrl(url);
	const requestedBranch = branch?.trim() || undefined;
	if (requestedBranch && requestedBranch.length > 120) {
		throw new HttpError(400, "Git branch name is too long");
	}
	const key = normalizeSshKey(sshKey) || null;
	const gitToken = normalizeGitToken(token) || null;
	const scratch = await mkdtemp(path.join(tmpdir(), "dockyard-inspect-"));
	const directory = path.join(scratch, "repo");
	try {
		await cloneRepo(repoUrl, requestedBranch, directory, key, 60_000, gitToken);
		const runtimes: Record<Runtime, StartupDetection> = {
			python: await detectStartup(directory, "python"),
			go: await detectStartup(directory, "go"),
			node: await detectStartup(directory, "node"),
		};
		const runtime = await detectRepoRuntime(directory, runtimes);
		const detected = runtime ? runtimes[runtime] : runtimes.python;
		return {
			branch: (await readBranch(directory)) ?? requestedBranch ?? null,
			runtime,
			entrypoint: detected.entrypoint,
			startCommand: detected.startCommand,
			runtimes,
		};
	} finally {
		await rm(scratch, { recursive: true, force: true }).catch(() => {});
	}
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
	cleanUrl?: string;
	effectiveToken?: string | null;
};

export const prepareSource = async (
	id: string,
	source: SourceInput,
	runtime: Runtime,
): Promise<PreparedSource> => {
	const root = botRoot(id);
	const directory = botAppDir(id);
	await mkdir(root, { recursive: true, mode: 0o700 });
	await chmod(root, 0o700).catch(() => {});
	await rm(directory, { recursive: true, force: true });

	if (source.type === "git") {
		const rawUrl = assertGitUrl(source.url);
		const { cleanUrl, embeddedToken } = extractGitCredentialsFromUrl(rawUrl);
		const branch = source.branch?.trim() || undefined;
		if (branch && branch.length > 120) {
			throw new HttpError(400, "Git branch name is too long");
		}
		const sshKey = normalizeSshKey(source.sshKey) || null;
		const gitToken = normalizeGitToken(source.token) || embeddedToken || null;
		await cloneRepo(cleanUrl, branch, directory, sshKey, 180_000, gitToken);
		await chmod(directory, 0o700).catch(() => {});
		const detection = await detectStartup(directory, runtime);
		return {
			branch: (await readBranch(directory)) ?? branch ?? null,
			cleanUrl,
			effectiveToken: gitToken,
			...detection,
		};
	}

	const files = prepareFiles(source);
	await mkdir(directory, { recursive: true, mode: 0o700 });
	await chmod(directory, 0o700).catch(() => {});
	for (const file of files) {
		const target = path.join(directory, file.relative);
		await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
		await writeFile(target, file.data, { mode: 0o600 });
	}
	const detection = await detectStartup(directory, runtime);
	return { branch: null, ...detection };
};

const SKIP_EXPORT_DIRS = new Set([
	".git",
	"node_modules",
	".venv",
	"venv",
	"__pycache__",
]);

const SKIP_EXPORT_FILES = new Set([
	".env",
	".dockyard-bot",
	".dockyard-env-managed",
	".dockyard-env.bak",
]);

/**
 * Exports uploaded workspace source files (excluding generated dependencies,
 * git internals, and ephemeral runtime secrets) for server-to-server moves.
 */
export const exportWorkspaceFiles = async (
	directory: string,
): Promise<
	{ path: string; content: string; encoding: "utf8" | "base64" }[]
> => {
	if (!existsSync(directory)) {
		throw new HttpError(404, "Service source directory is missing");
	}
	const out: { path: string; content: string; encoding: "utf8" | "base64" }[] =
		[];
	let totalBytes = 0;

	const walk = async (dir: string, relBase: string) => {
		const entries = await readdir(dir, { withFileTypes: true });
		for (const entry of entries) {
			if (entry.isSymbolicLink()) continue;
			const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
			const full = path.join(dir, entry.name);
			if (entry.isDirectory()) {
				if (SKIP_EXPORT_DIRS.has(entry.name)) continue;
				await walk(full, rel);
				continue;
			}
			if (!entry.isFile() || SKIP_EXPORT_FILES.has(entry.name)) continue;
			const data = await readFile(full);
			if (data.length > MAX_FILE_BYTES) {
				throw new HttpError(
					413,
					`File "${rel}" exceeds 5 MB transfer limit`,
				);
			}
			totalBytes += data.length;
			if (totalBytes > MAX_TOTAL_BYTES) {
				throw new HttpError(
					413,
					"Workspace exceeds 10 MB transfer limit",
				);
			}
			out.push({
				path: rel,
				content: data.toString("base64"),
				encoding: "base64",
			});
			if (out.length > MAX_FILES) {
				throw new HttpError(
					413,
					`Workspace has more than ${MAX_FILES} files`,
				);
			}
		}
	};

	await walk(directory, "");
	return out;
};
