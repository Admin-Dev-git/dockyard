import { timingSafeEqual } from "node:crypto";
import { decryptSecret, encryptSecret } from "../bots/secrets";
import type { Runtime } from "../bots/types";
import { sql } from "../db";
import { hashToken } from "../env";
import type { NodeResources } from "../system";

export type ServerMode = "direct" | "outbound";
export type ServerStatus = "online" | "offline" | "unknown";

export type ServerRuntimes = Record<
	Runtime,
	{ available: boolean; version: string | null }
>;

export type ServerRow = {
	id: string;
	name: string;
	mode: ServerMode;
	url: string;
	token: string;
	token_hash: string | null;
	status: ServerStatus;
	os_info: string | null;
	runtimes_json: string | null;
	resources_json: string | null;
	last_error: string | null;
	last_seen_at: Date | null;
	created_at: Date;
	updated_at: Date;
};

export type ServerNode = {
	id: string;
	name: string;
	mode: ServerMode;
	url: string;
	hasToken: boolean;
	status: ServerStatus;
	osInfo: string | null;
	runtimes: ServerRuntimes | null;
	resources: NodeResources | null;
	lastError: string | null;
	lastSeenAt: string | null;
	createdAt: string;
	updatedAt: string;
	botCount?: number;
};

const parseRuntimes = (raw: string | null): ServerRuntimes | null => {
	if (!raw) return null;
	try {
		return JSON.parse(raw) as ServerRuntimes;
	} catch {
		return null;
	}
};

const parseResources = (raw: string | null): NodeResources | null => {
	if (!raw) return null;
	try {
		return JSON.parse(raw) as NodeResources;
	} catch {
		return null;
	}
};

export const toServerNode = (row: ServerRow): ServerNode => ({
	id: row.id,
	name: row.name,
	mode: row.mode === "outbound" ? "outbound" : "direct",
	url: row.url,
	hasToken: Boolean(row.token),
	status: row.status,
	osInfo: row.os_info,
	runtimes: parseRuntimes(row.runtimes_json),
	resources: parseResources(row.resources_json),
	lastError: row.last_error,
	lastSeenAt: row.last_seen_at ? row.last_seen_at.toISOString() : null,
	createdAt: row.created_at.toISOString(),
	updatedAt: row.updated_at.toISOString(),
});

export const listServers = async (): Promise<ServerNode[]> => {
	const rows = await sql<ServerRow[]>`
		select id, name, mode, url, token, token_hash, status, os_info, runtimes_json, resources_json, last_error, last_seen_at, created_at, updated_at
		from servers
		order by created_at asc
	`;
	const counts = await sql<{ server_id: string; count: string }[]>`
		select server_id, count(*)::text as count
		from bots
		where server_id is not null
		group by server_id
	`;
	const countMap = new Map(
		counts.map((c) => [c.server_id, Number.parseInt(c.count, 10) || 0]),
	);
	return rows.map((row) => ({
		...toServerNode(row),
		botCount: countMap.get(row.id) ?? 0,
	}));
};

export const getServer = async (id: string): Promise<ServerNode | null> => {
	const [row] = await sql<ServerRow[]>`
		select id, name, mode, url, token, token_hash, status, os_info, runtimes_json, resources_json, last_error, last_seen_at, created_at, updated_at
		from servers
		where id = ${id}
	`;
	return row ? toServerNode(row) : null;
};

export const getServerAuth = async (
	id: string,
): Promise<{
	id: string;
	name: string;
	mode: ServerMode;
	url: string;
	token: string;
} | null> => {
	const [row] = await sql<
		{ id: string; name: string; mode: ServerMode; url: string; token: string }[]
	>`select id, name, mode, url, token from servers where id = ${id}`;
	if (!row) return null;
	return {
		id: row.id,
		name: row.name,
		mode: row.mode === "outbound" ? "outbound" : "direct",
		url: row.url,
		token: decryptSecret(row.token),
	};
};

export const findServerByToken = async (
	rawToken: string,
): Promise<ServerNode | null> => {
	if (!rawToken) return null;
	const targetHash = hashToken(rawToken);
	const rows = await sql<ServerRow[]>`
		select id, name, mode, url, token, token_hash, status, os_info, runtimes_json, resources_json, last_error, last_seen_at, created_at, updated_at
		from servers
		where token_hash = ${targetHash}
	`;
	for (const row of rows) {
		try {
			const expected = decryptSecret(row.token);
			const a = Buffer.from(hashToken(rawToken));
			const b = Buffer.from(hashToken(expected));
			if (a.length === b.length && timingSafeEqual(a, b)) {
				return toServerNode(row);
			}
		} catch {
			// skip corrupted row
		}
	}
	// Fallback scan for any rows created before token_hash existed
	const legacyRows = await sql<ServerRow[]>`
		select id, name, mode, url, token, token_hash, status, os_info, runtimes_json, resources_json, last_error, last_seen_at, created_at, updated_at
		from servers
		where token_hash is null
	`;
	for (const row of legacyRows) {
		try {
			const expected = decryptSecret(row.token);
			const a = Buffer.from(hashToken(rawToken));
			const b = Buffer.from(hashToken(expected));
			if (a.length === b.length && timingSafeEqual(a, b)) {
				await sql`update servers set token_hash = ${targetHash} where id = ${row.id}`;
				return toServerNode(row);
			}
		} catch {}
	}
	return null;
};

export const insertServer = async (input: {
	id: string;
	name: string;
	mode: ServerMode;
	url: string;
	token: string;
	status: ServerStatus;
	osInfo: string | null;
	runtimes: ServerRuntimes | null;
	resources?: NodeResources | null;
	lastError: string | null;
	lastSeenAt: Date | null;
}): Promise<ServerNode> => {
	const encryptedToken = encryptSecret(input.token);
	const tokenHash = hashToken(input.token);
	const runtimesJson = input.runtimes ? JSON.stringify(input.runtimes) : null;
	const resourcesJson = input.resources ? JSON.stringify(input.resources) : null;
	const [row] = await sql<ServerRow[]>`
		insert into servers (
			id, name, mode, url, token, token_hash, status, os_info, runtimes_json, resources_json, last_error, last_seen_at
		)
		values (
			${input.id}, ${input.name}, ${input.mode}, ${input.url}, ${encryptedToken},
			${tokenHash}, ${input.status}, ${input.osInfo}, ${runtimesJson}, ${resourcesJson}, ${input.lastError}, ${input.lastSeenAt}
		)
		returning *
	`;
	return toServerNode(row as ServerRow);
};

export const updateServerHealth = async (
	id: string,
	patch: {
		status: ServerStatus;
		osInfo?: string | null;
		runtimes?: ServerRuntimes | null;
		resources?: NodeResources | null;
		lastError: string | null;
		lastSeenAt?: Date | null;
	},
): Promise<ServerNode | null> => {
	const runtimesJson =
		patch.runtimes !== undefined
			? patch.runtimes
				? JSON.stringify(patch.runtimes)
				: null
			: undefined;
	const resourcesJson =
		patch.resources !== undefined
			? patch.resources
				? JSON.stringify(patch.resources)
				: null
			: undefined;
	const [row] = await sql<ServerRow[]>`
		update servers set
			status = ${patch.status},
			os_info = case when ${patch.osInfo !== undefined}
				then ${patch.osInfo ?? null} else os_info end,
			runtimes_json = case when ${runtimesJson !== undefined}
				then ${runtimesJson ?? null} else runtimes_json end,
			resources_json = case when ${resourcesJson !== undefined}
				then ${resourcesJson ?? null} else resources_json end,
			last_error = ${patch.lastError},
			last_seen_at = case when ${patch.lastSeenAt !== undefined}
				then ${patch.lastSeenAt ?? null} else last_seen_at end,
			updated_at = now()
		where id = ${id}
		returning *
	`;
	return row ? toServerNode(row) : null;
};

export const updateServerConfig = async (
	id: string,
	patch: { name?: string; url?: string; token?: string },
): Promise<ServerNode | null> => {
	const encryptedToken =
		patch.token !== undefined ? encryptSecret(patch.token) : undefined;
	const tokenHash =
		patch.token !== undefined ? hashToken(patch.token) : undefined;
	const [row] = await sql<ServerRow[]>`
		update servers set
			name = case when ${patch.name !== undefined}
				then ${patch.name ?? null} else name end,
			url = case when ${patch.url !== undefined}
				then ${patch.url ?? null} else url end,
			token = case when ${encryptedToken !== undefined}
				then ${encryptedToken ?? ""} else token end,
			token_hash = case when ${tokenHash !== undefined}
				then ${tokenHash ?? null} else token_hash end,
			updated_at = now()
		where id = ${id}
		returning *
	`;
	return row ? toServerNode(row) : null;
};

export const deleteServerRow = async (id: string) => {
	await sql`delete from servers where id = ${id}`;
};

export const countBotsOnServer = async (serverId: string): Promise<number> => {
	const [row] = await sql<{ count: string }[]>`
		select count(*)::text as count from bots where server_id = ${serverId}
	`;
	return Number.parseInt(row?.count ?? "0", 10) || 0;
};
