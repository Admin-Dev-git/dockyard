import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import postgres from "postgres";
import {
	createRedactor,
	decryptSecret,
	encryptSecret,
	isEncrypted,
	registerRuntimeSecret,
} from "./bots/secrets";
import { env } from "./env";
import {
	resolvePostgresSsl,
	safeDbEndpoint,
	validatePostgresUrl,
} from "./postgres-url";

type PgClient = ReturnType<typeof postgres>;
export type DbTarget = "main" | "backup";
export type BackupSource = "env" | "ui" | "none";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const createPgClient = (rawUrl: string, max = 5): PgClient => {
	const ssl = resolvePostgresSsl(rawUrl);
	return postgres(rawUrl, {
		max,
		prepare: false,
		connect_timeout: 25,
		idle_timeout: 30,
		...(ssl !== "prefer" ? { ssl } : { ssl: "prefer" as const }),
		onnotice: () => {},
	});
};

const backupConfigPath = () =>
	path.join(path.dirname(env.botsDir), ".dockyard-backup-db.enc");

const loadStoredBackupUrl = (): string => {
	if (env.role !== "panel") return "";
	try {
		const file = backupConfigPath();
		if (!existsSync(file)) return "";
		const raw = readFileSync(file, "utf8").trim();
		if (!raw) return "";
		const decrypted = decryptSecret(raw).trim();
		return validatePostgresUrl(decrypted);
	} catch {
		return "";
	}
};

const primarySql: PgClient | null =
	env.role === "panel" && env.postgresUrl
		? createPgClient(env.postgresUrl)
		: null;

let configuredBackupUrl =
	env.backupPostgresUrl || loadStoredBackupUrl();
let backupSource: BackupSource = env.backupPostgresUrl
	? "env"
	: configuredBackupUrl
		? "ui"
		: "none";
if (configuredBackupUrl) {
	registerRuntimeSecret(configuredBackupUrl);
}

let backupSql: PgClient | null =
	env.role === "panel" && configuredBackupUrl
		? createPgClient(configuredBackupUrl)
		: null;

let activeTarget: DbTarget = "main";
let backupSchemaInitialized = false;
let lastFailoverAt: string | null = null;
let lastFailoverReason: string | null = null;
let lastBackupSyncAt: string | null = null;
let lastBackupSyncError: string | null = null;
let syncInProgress = false;

const CONNECTION_ERROR_CODES = new Set([
	"ECONNREFUSED",
	"ETIMEDOUT",
	"ENOTFOUND",
	"EAI_AGAIN",
	"ECONNRESET",
	"EPIPE",
	"EHOSTUNREACH",
	"ENETUNREACH",
	"CONNECT_TIMEOUT",
	"CONNECTION_ENDED",
	"CONNECTION_DESTROYED",
	"CONNECTION_CLOSED",
	"57P01",
	"57P02",
	"57P03",
	"08000",
	"08003",
	"08006",
	"DEPTH_ZERO_SELF_SIGNED_CERT",
	"SELF_SIGNED_CERT_IN_CHAIN",
]);

const isConnectionFailure = (error: unknown): boolean => {
	if (!error || typeof error !== "object") return false;
	const err = error as { code?: string; message?: string; cause?: { code?: string } };
	const code = String(err.code ?? err.cause?.code ?? "").toUpperCase();
	if (code && CONNECTION_ERROR_CODES.has(code)) return true;
	const msg = String(err.message ?? "").toLowerCase();
	return (
		msg.includes("connect_timeout") ||
		msg.includes("connection_ended") ||
		msg.includes("connection_destroyed") ||
		msg.includes("econnrefused") ||
		msg.includes("etimedout") ||
		msg.includes("enotfound") ||
		msg.includes("terminating connection") ||
		msg.includes("socket hang up") ||
		msg.includes("write epipe")
	);
};

const runSchemaOnClient = async (client: PgClient): Promise<void> => {
	await client`
		create table if not exists servers (
			id text primary key,
			name text not null,
			mode text not null default 'direct',
			url text not null default '',
			token text not null,
			token_hash text,
			status text not null default 'unknown',
			os_info text,
			runtimes_json text,
			resources_json text,
			last_error text,
			last_seen_at timestamptz,
			created_at timestamptz not null default now(),
			updated_at timestamptz not null default now()
		)
	`;
	await client`alter table servers add column if not exists mode text not null default 'direct'`;
	await client`alter table servers add column if not exists token_hash text`;
	await client`alter table servers add column if not exists resources_json text`;
	await client`
		create unique index if not exists servers_name_key
		on servers (lower(name))
	`;
	await client`
		create table if not exists bots (
			id text primary key,
			name text not null,
			runtime text not null,
			source_type text not null,
			entrypoint text not null,
			start_command text,
			git_url text,
			git_branch text,
			git_ssh_key text,
			git_token text,
			env text not null default '',
			sync_env_file boolean not null default true,
			restart_policy text not null default 'on-failure',
			restart_count integer not null default 0,
			server_id text references servers(id),
			status text not null default 'stopped',
			desired_state text not null default 'stopped',
			exit_code integer,
			last_error text,
			started_at timestamptz,
			created_at timestamptz not null default now(),
			updated_at timestamptz not null default now()
		)
	`;
	await client`alter table bots add column if not exists start_command text`;
	await client`alter table bots add column if not exists git_ssh_key text`;
	await client`alter table bots add column if not exists git_token text`;
	await client`alter table bots add column if not exists sync_env_file boolean not null default true`;
	await client`alter table bots add column if not exists restart_policy text not null default 'on-failure'`;
	await client`alter table bots add column if not exists restart_count integer not null default 0`;
	await client`alter table bots add column if not exists server_id text references servers(id)`;
	await client`
		create unique index if not exists bots_name_key
		on bots (lower(name))
	`;
	await client`
		update bots
		set status = 'stopped', started_at = null
		where status in ('running', 'starting')
	`;

	// Migrate any legacy plaintext env, SSH key, or git token rows to AES-256-GCM encrypted storage.
	const rows = await client<
		{ id: string; env: string; git_ssh_key: string | null; git_token: string | null }[]
	>`select id, env, git_ssh_key, git_token from bots`;
	for (const row of rows) {
		const needsEnv = Boolean(row.env) && !isEncrypted(row.env);
		const needsKey = Boolean(row.git_ssh_key) && !isEncrypted(row.git_ssh_key);
		const needsToken = Boolean(row.git_token) && !isEncrypted(row.git_token);
		if (!needsEnv && !needsKey && !needsToken) continue;
		const nextEnv = needsEnv ? encryptSecret(row.env) : row.env;
		const nextKey =
			needsKey && row.git_ssh_key
				? encryptSecret(row.git_ssh_key)
				: row.git_ssh_key;
		const nextToken =
			needsToken && row.git_token
				? encryptSecret(row.git_token)
				: row.git_token;
		await client`
			update bots
			set env = ${nextEnv}, git_ssh_key = ${nextKey}, git_token = ${nextToken}, updated_at = now()
			where id = ${row.id}
		`;
	}
};

const ensureBackupSchemaReady = async () => {
	if (!backupSql || backupSchemaInitialized) return;
	await runSchemaOnClient(backupSql);
	backupSchemaInitialized = true;
};

const getActiveClient = (): PgClient => {
	if (activeTarget === "backup" && backupSql) return backupSql;
	if (!primarySql) {
		throw new Error("PostgreSQL URL is not configured");
	}
	return primarySql;
};

const executeWithFailover = async <T>(
	strings: TemplateStringsArray,
	values: unknown[],
): Promise<T> => {
	const current = getActiveClient();
	try {
		return (await (current as unknown as (
			s: TemplateStringsArray,
			...v: unknown[]
		) => Promise<T>)(strings, ...values)) as T;
	} catch (error) {
		if (
			activeTarget === "main" &&
			backupSql &&
			isConnectionFailure(error)
		) {
			const redact = createRedactor();
			const reason = redact(
				error instanceof Error ? error.message : "Main database unreachable",
			);
			console.warn(
				`[dockyard] main Postgres not responding (${reason}); failing over to backup Postgres`,
			);
			activeTarget = "backup";
			lastFailoverAt = new Date().toISOString();
			lastFailoverReason = reason;
			await ensureBackupSchemaReady();
			return (await (backupSql as unknown as (
				s: TemplateStringsArray,
				...v: unknown[]
			) => Promise<T>)(strings, ...values)) as T;
		}
		throw error;
	}
};

export const sql = Object.assign(
	<T = unknown[]>(strings: TemplateStringsArray, ...values: unknown[]): Promise<T> =>
		executeWithFailover<T>(strings, values),
	{
		end: async (options?: { timeout?: number }) => {
			await Promise.all([
				primarySql?.end(options).catch(() => {}),
				backupSql?.end(options).catch(() => {}),
			]);
		},
	},
) as unknown as PgClient;

export async function waitForDatabase(attempts = 30): Promise<void> {
	if (!primarySql) throw new Error("PostgreSQL URL is not configured");

	const redact = createRedactor();
	const endpoint = safeDbEndpoint(env.postgresUrl);
	const mainTryLimit = backupSql ? Math.min(5, attempts) : attempts;
	for (let attempt = 1; attempt <= attempts; attempt++) {
		try {
			await primarySql`select 1`;
			activeTarget = "main";
			return;
		} catch (error) {
			const reason = redact(
				error instanceof Error ? error.message : String(error ?? "Unknown error"),
			);
			if (backupSql && attempt >= mainTryLimit) {
				try {
					await backupSql`select 1`;
					lastFailoverAt = new Date().toISOString();
					lastFailoverReason = reason;
					activeTarget = "backup";
					console.warn(
						`[dockyard] main Postgres unreachable (${lastFailoverReason}); starting on backup Postgres`,
					);
					return;
				} catch {
					// both unreachable so far, keep retrying until attempts exhausted
				}
			}
			if (attempt === attempts) throw error;
			if (attempt === 1 || attempt % 3 === 0) {
				console.log(
					`[dockyard] waiting for Postgres (${endpoint.host}:${endpoint.port}, attempt ${attempt}/${attempts}): ${reason}`,
				);
			}
			await sleep(2000);
		}
	}
}

export async function ensureSchema(): Promise<void> {
	const client = getActiveClient();
	await runSchemaOnClient(client);
	if (client === backupSql) {
		backupSchemaInitialized = true;
	}
}

export const syncBackupDatabase = async (): Promise<{
	synced: boolean;
	error: string | null;
}> => {
	if (!primarySql || !backupSql || activeTarget !== "main") {
		return {
			synced: false,
			error: !backupSql
				? "No backup database configured"
				: "Backup sync only runs while main database is active",
		};
	}
	if (syncInProgress) return { synced: false, error: null };
	syncInProgress = true;
	try {
		await ensureBackupSchemaReady();

		const serverRows = await primarySql<
			{
				id: string;
				name: string;
				mode: string;
				url: string;
				token: string;
				token_hash: string | null;
				status: string;
				os_info: string | null;
				runtimes_json: string | null;
				resources_json: string | null;
				last_error: string | null;
				last_seen_at: Date | null;
				created_at: Date;
				updated_at: Date;
			}[]
		>`
			select id, name, mode, url, token, token_hash, status, os_info, runtimes_json, resources_json, last_error, last_seen_at, created_at, updated_at
			from servers
		`;

		for (const row of serverRows) {
			await backupSql`
				insert into servers (
					id, name, mode, url, token, token_hash, status, os_info, runtimes_json, resources_json, last_error, last_seen_at, created_at, updated_at
				)
				values (
					${row.id}, ${row.name}, ${row.mode}, ${row.url}, ${row.token}, ${row.token_hash},
					${row.status}, ${row.os_info}, ${row.runtimes_json}, ${row.resources_json},
					${row.last_error}, ${row.last_seen_at}, ${row.created_at}, ${row.updated_at}
				)
				on conflict (id) do update set
					name = excluded.name,
					mode = excluded.mode,
					url = excluded.url,
					token = excluded.token,
					token_hash = excluded.token_hash,
					status = excluded.status,
					os_info = excluded.os_info,
					runtimes_json = excluded.runtimes_json,
					resources_json = excluded.resources_json,
					last_error = excluded.last_error,
					last_seen_at = excluded.last_seen_at,
					updated_at = excluded.updated_at
			`;
		}

		const botRows = await primarySql<
			{
				id: string;
				name: string;
				runtime: string;
				source_type: string;
				entrypoint: string;
				start_command: string | null;
				git_url: string | null;
				git_branch: string | null;
				git_ssh_key: string | null;
				git_token: string | null;
				env: string;
				sync_env_file: boolean;
				restart_policy: string;
				restart_count: number;
				server_id: string | null;
				status: string;
				desired_state: string;
				exit_code: number | null;
				last_error: string | null;
				started_at: Date | null;
				created_at: Date;
				updated_at: Date;
			}[]
		>`
			select id, name, runtime, source_type, entrypoint, start_command, git_url, git_branch,
				git_ssh_key, git_token, env, sync_env_file, restart_policy, restart_count, server_id,
				status, desired_state, exit_code, last_error, started_at, created_at, updated_at
			from bots
		`;

		for (const row of botRows) {
			await backupSql`
				insert into bots (
					id, name, runtime, source_type, entrypoint, start_command, git_url, git_branch,
					git_ssh_key, git_token, env, sync_env_file, restart_policy, restart_count, server_id,
					status, desired_state, exit_code, last_error, started_at, created_at, updated_at
				)
				values (
					${row.id}, ${row.name}, ${row.runtime}, ${row.source_type}, ${row.entrypoint},
					${row.start_command}, ${row.git_url}, ${row.git_branch}, ${row.git_ssh_key},
					${row.git_token}, ${row.env}, ${row.sync_env_file}, ${row.restart_policy},
					${row.restart_count}, ${row.server_id}, ${row.status}, ${row.desired_state},
					${row.exit_code}, ${row.last_error}, ${row.started_at}, ${row.created_at}, ${row.updated_at}
				)
				on conflict (id) do update set
					name = excluded.name,
					runtime = excluded.runtime,
					source_type = excluded.source_type,
					entrypoint = excluded.entrypoint,
					start_command = excluded.start_command,
					git_url = excluded.git_url,
					git_branch = excluded.git_branch,
					git_ssh_key = excluded.git_ssh_key,
					git_token = excluded.git_token,
					env = excluded.env,
					sync_env_file = excluded.sync_env_file,
					restart_policy = excluded.restart_policy,
					restart_count = excluded.restart_count,
					server_id = excluded.server_id,
					status = excluded.status,
					desired_state = excluded.desired_state,
					exit_code = excluded.exit_code,
					last_error = excluded.last_error,
					started_at = excluded.started_at,
					updated_at = excluded.updated_at
			`;
		}

		const botIds = botRows.map((r) => r.id);
		if (botIds.length === 0) {
			await backupSql`delete from bots`;
		} else {
			await backupSql`delete from bots where not (id = any(${botIds}))`;
		}

		const serverIds = serverRows.map((r) => r.id);
		if (serverIds.length === 0) {
			await backupSql`delete from servers`;
		} else {
			await backupSql`delete from servers where not (id = any(${serverIds}))`;
		}

		lastBackupSyncAt = new Date().toISOString();
		lastBackupSyncError = null;
		return { synced: true, error: null };
	} catch (error) {
		const redact = createRedactor();
		lastBackupSyncError = redact(
			error instanceof Error ? error.message : "Backup sync failed",
		);
		return { synced: false, error: lastBackupSyncError };
	} finally {
		syncInProgress = false;
	}
};

export const startBackupSyncLoop = () => {
	if (backupSql) {
		void syncBackupDatabase();
	}
	const timer = setInterval(() => {
		if (backupSql && activeTarget === "main") {
			void syncBackupDatabase();
		}
	}, 30_000);
	timer.unref();
	return () => clearInterval(timer);
};

export const testTcpDatabaseConnection = async (rawUrl: string) => {
	const redact = createRedactor({ extraSecrets: [rawUrl] });
	let cleanUrl: string;
	try {
		cleanUrl = validatePostgresUrl(rawUrl);
	} catch (error) {
		return {
			ok: false,
			latencyMs: null,
			host: "invalid-url",
			port: 5432,
			version: null,
			error: error instanceof Error ? error.message : "Invalid TCP URL",
		};
	}

	const endpoint = safeDbEndpoint(cleanUrl);
	const client = createPgClient(cleanUrl, 1);
	const started = performance.now();
	try {
		const [row] = await client<{ version: string }[]>`select version() as version`;
		const latencyMs = Math.max(1, Math.round(performance.now() - started));
		const shortVersion =
			row?.version?.match(/PostgreSQL\s+[\d.]+/i)?.[0] ??
			row?.version?.split(" on ")[0] ??
			"PostgreSQL";
		return {
			ok: true,
			latencyMs,
			host: endpoint.host,
			port: endpoint.port,
			version: shortVersion,
			error: null,
		};
	} catch (error) {
		return {
			ok: false,
			latencyMs: null,
			host: endpoint.host,
			port: endpoint.port,
			version: null,
			error: redact(
				error instanceof Error ? error.message : "TCP connection failed",
			),
		};
	} finally {
		await client.end({ timeout: 2 }).catch(() => {});
	}
};

export const saveBackupDatabaseUrl = async (rawUrl: string) => {
	const cleanUrl = validatePostgresUrl(rawUrl);
	registerRuntimeSecret(cleanUrl);

	const testClient = createPgClient(cleanUrl, 5);
	try {
		await testClient`select 1`;
		await runSchemaOnClient(testClient);
	} catch (error) {
		await testClient.end({ timeout: 2 }).catch(() => {});
		const redact = createRedactor({ extraSecrets: [rawUrl, cleanUrl] });
		throw new Error(
			redact(
				error instanceof Error
					? error.message
					: "Could not connect to backup TCP database",
			),
		);
	}

	const file = backupConfigPath();
	mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
	writeFileSync(file, encryptSecret(cleanUrl), { mode: 0o600 });

	const previous = backupSql;
	configuredBackupUrl = cleanUrl;
	backupSource = env.backupPostgresUrl ? "env" : "ui";
	backupSql = testClient;
	backupSchemaInitialized = true;
	lastBackupSyncError = null;
	if (previous && previous !== testClient) {
		await previous.end({ timeout: 2 }).catch(() => {});
	}
	if (activeTarget === "main") {
		await syncBackupDatabase();
	}
	return getDatabaseHealth();
};

export const removeBackupDatabase = async () => {
	const file = backupConfigPath();
	if (existsSync(file)) {
		rmSync(file, { force: true });
	}
	const old = backupSql;
	if (env.backupPostgresUrl) {
		configuredBackupUrl = env.backupPostgresUrl;
		backupSource = "env";
		backupSql = createPgClient(env.backupPostgresUrl);
		backupSchemaInitialized = false;
	} else {
		configuredBackupUrl = "";
		backupSource = "none";
		backupSql = null;
		backupSchemaInitialized = false;
		if (activeTarget === "backup") {
			activeTarget = "main";
		}
	}
	if (old) await old.end({ timeout: 2 }).catch(() => {});
	lastBackupSyncError = null;
	return getDatabaseHealth();
};

export const switchDatabaseTarget = async (target: DbTarget) => {
	if (target === "backup") {
		if (!backupSql) throw new Error("No backup database is configured");
		await backupSql`select 1`;
		await ensureBackupSchemaReady();
		activeTarget = "backup";
		lastFailoverAt = new Date().toISOString();
		lastFailoverReason = "Switched manually to backup database";
		return getDatabaseHealth();
	}
	if (!primarySql) throw new Error("Main database is not configured");
	await primarySql`select 1`;
	await runSchemaOnClient(primarySql);
	activeTarget = "main";
	lastFailoverReason = null;
	return getDatabaseHealth();
};

export type DatabaseHealth = {
	connected: boolean;
	checkedAt: string;
	latencyMs: number | null;
	host: string;
	port: number;
	activeTarget: DbTarget;
	mainHost: string;
	mainPort: number;
	mainConnected: boolean;
	backupConfigured: boolean;
	backupSource: BackupSource;
	backupHost: string | null;
	backupPort: number | null;
	backupConnected: boolean;
	lastFailoverAt: string | null;
	lastFailoverReason: string | null;
	lastBackupSyncAt: string | null;
	lastBackupSyncError: string | null;
	databaseName: string | null;
	serverVersion: string | null;
	uptimeSeconds: number | null;
	databaseSizeBytes: number | null;
	activeConnections: number | null;
	maxConnections: number | null;
	schemaReady: boolean;
	tableSizeBytes: number | null;
	services: {
		total: number;
		running: number;
		stopped: number;
		starting: number;
		error: number;
		encryptedRows: number;
	};
	error: string | null;
};

export async function pingDatabase(): Promise<boolean> {
	try {
		await sql`select 1`;
		return true;
	} catch {
		return false;
	}
}

const checkClient = async (client: PgClient | null) => {
	if (!client) return false;
	try {
		await client`select 1`;
		return true;
	} catch {
		return false;
	}
};

export async function getDatabaseHealth(): Promise<DatabaseHealth> {
	const mainTarget = safeDbEndpoint(env.postgresUrl);
	const backupTarget = configuredBackupUrl
		? safeDbEndpoint(configuredBackupUrl)
		: null;
	const checkedAt = new Date().toISOString();
	const started = performance.now();

	const [mainConnected, backupConnected] = await Promise.all([
		checkClient(primarySql),
		checkClient(backupSql),
	]);

	if (activeTarget === "main" && !mainConnected && backupConnected && backupSql) {
		activeTarget = "backup";
		lastFailoverAt = new Date().toISOString();
		lastFailoverReason = "Main database stopped responding during health check";
		await ensureBackupSchemaReady().catch(() => {});
	}

	const activeEndpoint =
		activeTarget === "backup" && backupTarget ? backupTarget : mainTarget;

	try {
		await sql`select 1`;
		const latencyMs = Math.max(1, Math.round(performance.now() - started));

		const [info] = await sql<
			{
				version: string;
				db_name: string;
				uptime_seconds: number;
				db_size: string;
				active_conns: string;
				max_conns: string;
				has_bots_table: boolean;
				table_size: string | null;
			}[]
		>`
			select
				version() as version,
				current_database() as db_name,
				coalesce(extract(epoch from (now() - pg_postmaster_start_time()))::integer, 0) as uptime_seconds,
				pg_database_size(current_database())::text as db_size,
				(select count(*)::text from pg_stat_activity where datname = current_database()) as active_conns,
				current_setting('max_connections') as max_conns,
				(to_regclass('public.bots') is not null) as has_bots_table,
				case
					when to_regclass('public.bots') is not null
					then pg_total_relation_size('bots')::text
					else null
				end as table_size
		`;

		const botRows = info?.has_bots_table
			? await sql<
					{ status: string; env: string; git_ssh_key: string | null; git_token: string | null }[]
				>`select status, env, git_ssh_key, git_token from bots`
			: [];

		const services = {
			total: botRows.length,
			running: 0,
			stopped: 0,
			starting: 0,
			error: 0,
			encryptedRows: 0,
		};

		for (const row of botRows) {
			if (row.status === "running") services.running += 1;
			else if (row.status === "starting") services.starting += 1;
			else if (row.status === "error") services.error += 1;
			else services.stopped += 1;

			const envEncrypted = !row.env || isEncrypted(row.env);
			const keyEncrypted = !row.git_ssh_key || isEncrypted(row.git_ssh_key);
			const tokenEncrypted = !row.git_token || isEncrypted(row.git_token);
			if (envEncrypted && keyEncrypted && tokenEncrypted) services.encryptedRows += 1;
		}

		const shortVersion =
			info?.version?.match(/PostgreSQL\s+[\d.]+/i)?.[0] ??
			info?.version?.split(" on ")[0] ??
			"PostgreSQL";

		return {
			connected: true,
			checkedAt,
			latencyMs,
			host: activeEndpoint.host,
			port: activeEndpoint.port,
			activeTarget,
			mainHost: mainTarget.host,
			mainPort: mainTarget.port,
			mainConnected,
			backupConfigured: Boolean(backupSql),
			backupSource,
			backupHost: backupTarget?.host ?? null,
			backupPort: backupTarget?.port ?? null,
			backupConnected,
			lastFailoverAt,
			lastFailoverReason,
			lastBackupSyncAt,
			lastBackupSyncError,
			databaseName: info?.db_name ?? null,
			serverVersion: shortVersion,
			uptimeSeconds: info?.uptime_seconds ?? null,
			databaseSizeBytes: info?.db_size ? Number(info.db_size) : null,
			activeConnections: info?.active_conns ? Number(info.active_conns) : null,
			maxConnections: info?.max_conns ? Number(info.max_conns) : null,
			schemaReady: Boolean(info?.has_bots_table),
			tableSizeBytes: info?.table_size ? Number(info.table_size) : null,
			services,
			error: null,
		};
	} catch (error) {
		const redact = createRedactor();
		return {
			connected: false,
			checkedAt,
			latencyMs: null,
			host: activeEndpoint.host,
			port: activeEndpoint.port,
			activeTarget,
			mainHost: mainTarget.host,
			mainPort: mainTarget.port,
			mainConnected,
			backupConfigured: Boolean(backupSql),
			backupSource,
			backupHost: backupTarget?.host ?? null,
			backupPort: backupTarget?.port ?? null,
			backupConnected,
			lastFailoverAt,
			lastFailoverReason,
			lastBackupSyncAt,
			lastBackupSyncError,
			databaseName: null,
			serverVersion: null,
			uptimeSeconds: null,
			databaseSizeBytes: null,
			activeConnections: null,
			maxConnections: null,
			schemaReady: false,
			tableSizeBytes: null,
			services: {
				total: 0,
				running: 0,
				stopped: 0,
				starting: 0,
				error: 0,
				encryptedRows: 0,
			},
			error: redact(
				error instanceof Error ? error.message : "Database unreachable",
			),
		};
	}
}
