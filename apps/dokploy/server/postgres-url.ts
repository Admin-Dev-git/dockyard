const SUPPORTED_PG_QUERY_KEYS = new Set([
	"sslmode",
	"ssl",
	"sslrootcert",
	"connect_timeout",
	"idle_timeout",
	"max_lifetime",
	"target_session_attrs",
	"application_name",
	"options",
]);

const stripQuotes = (raw: string) => {
	const trimmed = raw.trim();
	if (
		(trimmed.startsWith('"') && trimmed.endsWith('"')) ||
		(trimmed.startsWith("'") && trimmed.endsWith("'"))
	) {
		return trimmed.slice(1, -1).trim();
	}
	return trimmed;
};

/**
 * Normalizes a PostgreSQL TCP URL pasted from .env or managed DB dashboards
 * (supports tcp://, postgresql://, quotes, unencoded password symbols, and strips
 * query params that cause Postgres StartupMessage errors like ?channel_binding=require).
 */
export const sanitizePostgresUrl = (raw: string): string => {
	let text = stripQuotes(raw);
	if (!text) return "";

	const envPrefixMatch = text.match(
		/^(?:POSTGRES_URL|DATABASE_URL|BACKUP_POSTGRES_URL|BACKUP_DATABASE_URL)\s*=\s*(.+)$/i,
	);
	if (envPrefixMatch?.[1]) {
		text = stripQuotes(envPrefixMatch[1]);
	}

	// Normalize common schemes (Railway/Aiven/Prisma sometimes show tcp:// or postgresql://)
	if (/^tcp:\/\//i.test(text)) {
		text = `postgres://${text.slice(6)}`;
	} else if (/^postgresql:\/\//i.test(text)) {
		text = `postgres://${text.slice(13)}`;
	} else if (
		!text.includes("://") &&
		/^[A-Za-z0-9_.-]+(?::\d+)?(?:\/|$)/.test(text)
	) {
		text = `postgres://${text}`;
	}

	let parsed: URL;
	try {
		parsed = new URL(text);
	} catch {
		// Re-encode credentials if password contains unencoded @, #, :, /, %
		const match = text.match(/^([a-z0-9+.-]+:\/\/)([^@]+)@([^/]+)(\/.*)?$/i);
		if (!match) return text;
		const [, scheme, creds, hostPart, rest = ""] = match;
		if (!scheme || !creds || !hostPart) return text;
		const colonIdx = creds.indexOf(":");
		const encodedCreds =
			colonIdx === -1
				? encodeURIComponent(creds)
				: `${encodeURIComponent(creds.slice(0, colonIdx))}:${encodeURIComponent(creds.slice(colonIdx + 1))}`;
		const candidate = `${scheme}${encodedCreds}@${hostPart}${rest}`;
		try {
			parsed = new URL(candidate);
		} catch {
			return text;
		}
	}

	if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
		return text;
	}

	const keptParams = new URLSearchParams();
	for (const [key, value] of parsed.searchParams.entries()) {
		if (SUPPORTED_PG_QUERY_KEYS.has(key.toLowerCase())) {
			keptParams.set(key.toLowerCase(), value);
		}
	}
	parsed.search = keptParams.toString();
	return parsed.toString();
};

export const validatePostgresUrl = (raw: string): string => {
	const clean = sanitizePostgresUrl(raw);
	if (!clean) {
		throw new Error("Database TCP URL cannot be empty");
	}
	let parsed: URL;
	try {
		parsed = new URL(clean);
	} catch {
		throw new Error(
			"Invalid PostgreSQL TCP URL format (expected postgres://user:pass@host:port/db)",
		);
	}
	if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
		throw new Error("Database URL must use postgres://, postgresql://, or tcp://");
	}
	if (!parsed.hostname) {
		throw new Error("Database URL is missing a hostname");
	}
	return clean;
};

export const resolvePostgresSsl = (
	cleanUrl: string,
): false | "prefer" | "require" | "verify-full" => {
	try {
		const parsed = new URL(cleanUrl);
		const sslmode = (
			parsed.searchParams.get("sslmode") ??
			parsed.searchParams.get("ssl") ??
			""
		)
			.trim()
			.toLowerCase();
		const sslrootcert = (parsed.searchParams.get("sslrootcert") ?? "")
			.trim()
			.toLowerCase();

		if (sslmode === "disable" || sslmode === "false") return false;
		if (sslmode === "verify-full" || sslrootcert === "system") {
			return "verify-full";
		}
		if (
			sslmode === "require" ||
			sslmode === "verify-ca" ||
			sslmode === "no-verify" ||
			sslmode === "true"
		) {
			return "require";
		}
	} catch {
		// fall back to prefer
	}
	return "prefer";
};

export const safeDbEndpoint = (rawUrl: string) => {
	try {
		const parsed = new URL(sanitizePostgresUrl(rawUrl));
		return {
			host: parsed.hostname || "localhost",
			port: parsed.port ? Number.parseInt(parsed.port, 10) : 5432,
		};
	} catch {
		return { host: "configured-host", port: 5432 };
	}
};
