import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from "node:http";
import { env } from "./env";

const COOKIE_NAME = "dockyard_session";
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const secret =
	env.secret ||
	createHash("sha256").update(`dockyard-session:${env.postgresUrl}`).digest("hex");

const sign = (payload: string) =>
	createHmac("sha256", secret).update(payload).digest("base64url");

const safeEqual = (a: string, b: string) => {
	const left = Buffer.from(a);
	const right = Buffer.from(b);
	return left.length === right.length && timingSafeEqual(left, right);
};

const parseCookies = (headers: IncomingHttpHeaders) => {
	const cookies: Record<string, string> = {};
	for (const part of (headers.cookie ?? "").split(";")) {
		const index = part.indexOf("=");
		if (index === -1) continue;
		const name = part.slice(0, index).trim();
		const value = part.slice(index + 1).trim();
		try {
			cookies[name] = decodeURIComponent(value);
		} catch {
			cookies[name] = value;
		}
	}
	return cookies;
};

export const createSessionToken = () => {
	const payload = Buffer.from(
		JSON.stringify({ u: env.username, exp: Date.now() + SESSION_TTL_MS }),
	).toString("base64url");
	return `${payload}.${sign(payload)}`;
};

export const verifySessionToken = (token: string | undefined) => {
	if (!token) return null;
	const [payload, signature] = token.split(".");
	if (!payload || !signature) return null;
	if (!safeEqual(signature, sign(payload))) return null;
	try {
		const data = JSON.parse(
			Buffer.from(payload, "base64url").toString("utf8"),
		) as { u?: string; exp?: number };
		if (data.u !== env.username) return null;
		if (!data.exp || data.exp < Date.now()) return null;
		return { username: data.u };
	} catch {
		return null;
	}
};

export const getSession = (req: IncomingMessage) => {
	const cookies = parseCookies(req.headers);
	return verifySessionToken(cookies[COOKIE_NAME]);
};

export const checkCredentials = (username: unknown, password: unknown) => {
	const name = String(username ?? "").trim().toLowerCase();
	if (name !== env.username) return false;
	const given = createHash("sha256").update(String(password ?? "")).digest();
	const expected = createHash("sha256").update(env.password).digest();
	return timingSafeEqual(given, expected);
};

const isSecure = (req: IncomingMessage) =>
	Boolean((req.socket as { encrypted?: boolean }).encrypted) ||
	(req.headers["x-forwarded-proto"] ?? "").toString().split(",")[0]?.trim() ===
		"https";

export const setSessionCookie = (
	req: IncomingMessage,
	res: ServerResponse,
	token: string,
) => {
	const secure = isSecure(req) ? "; Secure" : "";
	res.setHeader(
		"set-cookie",
		`${COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(
			SESSION_TTL_MS / 1000,
		)}${secure}`,
	);
};

export const clearSessionCookie = (res: ServerResponse) => {
	res.setHeader(
		"set-cookie",
		`${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`,
	);
};
