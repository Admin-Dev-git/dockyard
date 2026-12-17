import {
	createCipheriv,
	createDecipheriv,
	createHash,
	hkdfSync,
	randomBytes,
} from "node:crypto";
import { open, readdir, rm, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { env } from "../env";

const ENC_PREFIX = "enc:v1:";
const KEY_INFO = Buffer.from("dockyard-service-vault-v1", "utf8");
const KEY_SALT = Buffer.from("dockyard-vault-salt-v1", "utf8");
const REDACTED = "[REDACTED]";
const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

export type EnvEntry = { key: string; value: string };
export type MaskedEnvVar = { key: string; masked: string; length: number };

const masterMaterial =
	env.encryptionKey ||
	env.secret ||
	env.agentToken ||
	createHash("sha256")
		.update(`dockyard-vault-master:${env.postgresUrl || env.botsDir}`)
		.digest("hex");

const VAULT_KEY = Buffer.from(
	hkdfSync("sha256", Buffer.from(masterMaterial, "utf8"), KEY_SALT, KEY_INFO, 32),
);

export const hasExplicitEncryptionKey = () =>
	Boolean(env.encryptionKey || env.secret);

export const isEncrypted = (value: string | null | undefined): boolean =>
	Boolean(value && value.startsWith(ENC_PREFIX));

/** Encrypts a sensitive string at rest using AES-256-GCM. */
export const encryptSecret = (plaintext: string): string => {
	if (!plaintext) return "";
	if (isEncrypted(plaintext)) return plaintext;
	const iv = randomBytes(12);
	const cipher = createCipheriv("aes-256-gcm", VAULT_KEY, iv);
	const encrypted = Buffer.concat([
		cipher.update(plaintext, "utf8"),
		cipher.final(),
	]);
	const tag = cipher.getAuthTag();
	return `${ENC_PREFIX}${iv.toString("base64url")}:${tag.toString("base64url")}:${encrypted.toString("base64url")}`;
};

/** Decrypts an AES-256-GCM encrypted string, falling back to legacy plaintext. */
export const decryptSecret = (stored: string | null | undefined): string => {
	if (!stored) return "";
	if (!stored.startsWith(ENC_PREFIX)) return stored;
	const parts = stored.slice(ENC_PREFIX.length).split(":");
	if (parts.length !== 3) {
		throw new Error("Encrypted secret payload is malformed");
	}
	const [ivB64, tagB64, dataB64] = parts as [string, string, string];
	const iv = Buffer.from(ivB64, "base64url");
	const tag = Buffer.from(tagB64, "base64url");
	const data = Buffer.from(dataB64, "base64url");
	const decipher = createDecipheriv("aes-256-gcm", VAULT_KEY, iv);
	decipher.setAuthTag(tag);
	return Buffer.concat([decipher.update(data), decipher.final()]).toString(
		"utf8",
	);
};

export const isValidEnvKey = (key: string) => ENV_KEY_PATTERN.test(key);

/** Parses dotenv-formatted text into deduplicated KEY/value pairs. */
export const parseEnvEntries = (text: string): EnvEntry[] => {
	const map = new Map<string, string>();
	const normalized = text.replace(/^\uFEFF/, "");
	for (const rawLine of normalized.split(/\r?\n/)) {
		let line = rawLine.replace(/^\uFEFF/, "").trim();
		if (!line || line.startsWith("#")) continue;
		if (line.startsWith("export ")) {
			line = line.slice(7).trim();
		}
		const index = line.indexOf("=");
		if (index <= 0) continue;
		const key = line.slice(0, index).trim();
		if (!ENV_KEY_PATTERN.test(key)) continue;
		let value = line.slice(index + 1).trim();
		if (
			value.length >= 2 &&
			value.startsWith('"') &&
			value.endsWith('"')
		) {
			try {
				const parsed = JSON.parse(value);
				if (typeof parsed === "string") value = parsed;
			} catch {
				value = value.slice(1, -1);
			}
		} else if (
			value.length >= 2 &&
			value.startsWith("'") &&
			value.endsWith("'")
		) {
			value = value.slice(1, -1);
		}
		map.set(key, value);
	}
	return [...map.entries()].map(([key, value]) => ({ key, value }));
};

export const envEntriesToRecord = (entries: EnvEntry[]): Record<string, string> => {
	const record: Record<string, string> = {};
	for (const entry of entries) {
		record[entry.key] = entry.value;
	}
	return record;
};

/** Serializes KEY/value entries safely so multi-line or spaced values round-trip cleanly. */
export const serializeEnvEntries = (entries: EnvEntry[]): string => {
	const deduped = new Map<string, string>();
	for (const entry of entries) {
		const key = entry.key.trim();
		if (!key) continue;
		if (!ENV_KEY_PATTERN.test(key)) {
			throw new Error(
				`Invalid environment variable name "${key}". Use letters, numbers and underscores only.`,
			);
		}
		deduped.set(key, String(entry.value ?? ""));
	}
	return [...deduped.entries()]
		.map(([key, value]) => {
			if (/[\s"'#\\$\r\n]/.test(value) || value === "") {
				return `${key}=${JSON.stringify(value)}`;
			}
			return `${key}=${value}`;
		})
		.join("\n");
};

export const maskSecretValue = (value: string): string => {
	const length = Math.min(Math.max(value.length, 6), 14);
	return "•".repeat(length);
};

export const maskEnvEntries = (entries: EnvEntry[]): MaskedEnvVar[] =>
	entries.map(({ key, value }) => ({
		key,
		masked: maskSecretValue(value),
		length: value.length,
	}));

/** Merges any non-empty template entries from a repo .env with Vault entries (Vault wins). */
export const buildMergedDotenv = (
	existingDotenv: string | null,
	vaultEnvText: string,
): string => {
	const merged = new Map<string, string>();
	if (existingDotenv) {
		for (const entry of parseEnvEntries(existingDotenv)) {
			if (entry.value !== "") {
				merged.set(entry.key, entry.value);
			}
		}
	}
	for (const entry of parseEnvEntries(vaultEnvText)) {
		merged.set(entry.key, entry.value);
	}
	return serializeEnvEntries(
		[...merged.entries()].map(([key, value]) => ({ key, value })),
	);
};

const extraRuntimeSecrets = new Set<string>();

export const registerRuntimeSecret = (raw: string) => {
	if (!raw) return;
	if (raw.length >= 4) extraRuntimeSecrets.add(raw);
	try {
		const parsed = new URL(raw);
		if (parsed.password && parsed.password.length >= 3) {
			extraRuntimeSecrets.add(parsed.password);
			extraRuntimeSecrets.add(decodeURIComponent(parsed.password));
		}
	} catch {
		// ignore unparseable URL
	}
};

const hostSecrets = (() => {
	const list = new Set<string>();
	for (const candidate of [
		env.password,
		env.postgresUrl,
		env.backupPostgresUrl,
		env.secret,
		env.encryptionKey,
		env.agentToken,
	]) {
		if (candidate && candidate.length >= 4) list.add(candidate);
	}
	for (const urlCandidate of [env.postgresUrl, env.backupPostgresUrl]) {
		if (!urlCandidate) continue;
		try {
			const parsed = new URL(urlCandidate);
			if (parsed.password && parsed.password.length >= 3) {
				list.add(parsed.password);
				list.add(decodeURIComponent(parsed.password));
			}
		} catch {
			// ignore unparseable postgres URL
		}
	}
	return [...list];
})();

const escapeRegex = (value: string) =>
	value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export type SecretRedactor = (text: string) => string;

/**
 * Builds a deterministic redactor for a bot's environment variables, SSH key,
 * and host credentials so secrets never appear in logs, crash errors, or terminal output.
 */
export const createRedactor = (options?: {
	envText?: string;
	sshKey?: string | null;
	gitToken?: string | null;
	extraSecrets?: string[];
}): SecretRedactor => {
	const entries = options?.envText ? parseEnvEntries(options.envText) : [];
	const exactSecrets = new Set<string>([...hostSecrets, ...extraRuntimeSecrets]);
	const keys = new Set<string>();

	for (const entry of entries) {
		keys.add(entry.key);
		if (entry.value.length >= 4) {
			exactSecrets.add(entry.value);
			const encoded = encodeURIComponent(entry.value);
			if (encoded.length >= 6) exactSecrets.add(encoded);
			if (entry.value.includes("\n")) {
				for (const line of entry.value.split(/\r?\n/)) {
					if (line.trim().length >= 8) exactSecrets.add(line.trim());
				}
			}
		}
	}

	if (options?.sshKey) {
		exactSecrets.add(options.sshKey.trim());
		for (const line of options.sshKey.split(/\r?\n/)) {
			const trimmed = line.trim();
			if (trimmed.length >= 16 && !trimmed.startsWith("-----")) {
				exactSecrets.add(trimmed);
			}
		}
	}

	if (options?.gitToken && options.gitToken.trim().length >= 4) {
		const token = options.gitToken.trim();
		exactSecrets.add(token);
		exactSecrets.add(encodeURIComponent(token));
	}

	for (const extra of options?.extraSecrets ?? []) {
		if (extra && extra.length >= 4) exactSecrets.add(extra);
	}

	const sortedSecrets = [...exactSecrets]
		.filter((s) => s.length >= 4)
		.sort((a, b) => b.length - a.length);

	const exactRegex =
		sortedSecrets.length > 0
			? new RegExp(sortedSecrets.map(escapeRegex).join("|"), "g")
			: null;

	const keyPattern =
		keys.size > 0
			? new RegExp(
					`((?:["']?)(?:${[...keys].map(escapeRegex).join("|")})(?:["']?)\\s*(?:=|:)\\s*)(?:"[^"\\r\\n]*"|'[^'\\r\\n]*'|[^\\s,;\\r\\n]+)`,
					"g",
				)
			: null;

	const sshBlockRegex =
		/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g;
	const urlCredsRegex = /(https?:\/\/[^:\s/]+:)([^@\s/]+)(@)/gi;

	return (input: string) => {
		if (!input) return input;
		let output = input.replace(sshBlockRegex, REDACTED);
		output = output.replace(urlCredsRegex, `$1${REDACTED}$3`);
		if (exactRegex) {
			output = output.replace(exactRegex, REDACTED);
		}
		if (keyPattern) {
			output = output.replace(keyPattern, `$1${REDACTED}`);
		}
		return output;
	};
};

const ZERO_CHUNK = Buffer.alloc(64 * 1024, 0);
const MAX_SHRED_BYTES = 32 * 1024 * 1024;

/** Overwrites a file with zeros before unlinking so .env/logs cannot linger on disk. */
export const shredFile = async (filePath: string): Promise<void> => {
	try {
		const info = await stat(filePath);
		if (!info.isFile()) return;
		const limit = Math.min(info.size, MAX_SHRED_BYTES);
		if (limit > 0) {
			const handle = await open(filePath, "r+");
			try {
				let offset = 0;
				while (offset < limit) {
					const chunk = ZERO_CHUNK.subarray(
						0,
						Math.min(ZERO_CHUNK.length, limit - offset),
					);
					await handle.write(chunk, 0, chunk.length, offset);
					offset += chunk.length;
				}
				await handle.datasync().catch(() => {});
			} finally {
				await handle.close();
			}
		}
		await unlink(filePath);
	} catch {
		await unlink(filePath).catch(() => {});
	}
};

const isSensitiveFile = (name: string) =>
	name === ".env" ||
	name.startsWith(".env.") ||
	name === "bot.log" ||
	name.endsWith(".pem") ||
	name.endsWith(".key") ||
	name.startsWith("id_");

/**
 * Recursively shreds sensitive files (.env*, keys, logs) and removes a bot
 * directory tree cleanly so no secrets remain on disk.
 */
export const shredAndRemoveDir = async (dirPath: string): Promise<void> => {
	const walkAndShred = async (current: string) => {
		const entries = await readdir(current, { withFileTypes: true }).catch(
			() => [],
		);
		for (const entry of entries) {
			const full = path.join(current, entry.name);
			if (entry.isDirectory()) {
				await walkAndShred(full);
			} else if (entry.isFile() && isSensitiveFile(entry.name)) {
				await shredFile(full);
			}
		}
	};

	await walkAndShred(dirPath);
	await rm(dirPath, {
		recursive: true,
		force: true,
		maxRetries: 10,
		retryDelay: 150,
	});
};
