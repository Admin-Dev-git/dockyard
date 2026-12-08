import { createHash } from "node:crypto";
import { readSecret } from "../db/constants";

export const HARDCODED_LEGACY_SECRET = "better-auth-secret-123456789";

const { BETTER_AUTH_SECRET, BETTER_AUTH_SECRET_FILE } = process.env;

// Self-hosted installs should not have to configure another secret: the session
// secret (also the key that encrypts stored env vars) is derived from the
// database URL, which is stable across restarts. Set BETTER_AUTH_SECRET to pin
// it, e.g. before moving POSTGRES_URL to another host.
function deriveSecretFromDatabaseUrl(): string | null {
	const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;
	if (!url) return null;
	return createHash("sha256").update(`dockyard:${url}`).digest("hex");
}

function resolveBetterAuthSecret(): string {
	if (BETTER_AUTH_SECRET) {
		return BETTER_AUTH_SECRET;
	}
	if (BETTER_AUTH_SECRET_FILE) {
		return readSecret(BETTER_AUTH_SECRET_FILE);
	}
	const derived = deriveSecretFromDatabaseUrl();
	if (derived) {
		return derived;
	}
	if (process.env.NODE_ENV !== "test") {
		console.warn(`
⚠️  [DEPRECATED AUTH CONFIG]
BETTER_AUTH_SECRET is not set and no DATABASE_URL/POSTGRES_URL is available to derive it from.
Falling back to the insecure hardcoded default — this is a CRITICAL SECURITY RISK.

Set BETTER_AUTH_SECRET (or DATABASE_URL):
  BETTER_AUTH_SECRET=$(openssl rand -hex 32)
`);
	}
	return HARDCODED_LEGACY_SECRET;
}

export const betterAuthSecret = resolveBetterAuthSecret();
