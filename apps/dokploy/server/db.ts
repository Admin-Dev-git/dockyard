import postgres from "postgres";
import { createRedactor, encryptSecret, isEncrypted } from "./bots/secrets";
import { env } from "./env";

export const sql = postgres(env.postgresUrl, {
	max: 5,
	prepare: false,
	onnotice: () => {},
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function waitForDatabase(attempts = 30): Promise<void> {
	for (let attempt = 1; attempt <= attempts; attempt++) {
		try {
			await sql`select 1`;
			return;
		} catch (error) {
			if (attempt === attempts) throw error;
			if (attempt === 1) {
				console.log("[dockyard] waiting for Postgres...");
			}
			await sleep(2000);
		}
	}
}

export async function ensureSchema(): Promise<void> {
	await sql`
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
	await sql`alter table servers add column if not exists mode text not null default 'direct'`;
	await sql`alter table servers add column if not exists token_hash text`;
	await sql`alter table servers add column if not exists resources_json text`;
	await sql`
		create unique index if not exists servers_name_key
		on servers (lower(name))
	`;
	await sql`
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
	await sql`alter table bots add column if not exists start_command text`;
	await sql`alter table bots add column if not exists git_ssh_key text`;
	await sql`alter table bots add column if not exists git_token text`;
	await sql`alter table bots add column if not exists sync_env_file boolean not null default true`;
	await sql`alter table bots add column if not exists restart_policy text not null default 'on-failure'`;
	await sql`alter table bots add column if not exists restart_count integer not null default 0`;
	await sql`alter table bots add column if not exists server_id text references servers(id)`;
	await sql`
		create unique index if not exists bots_name_key
		on bots (lower(name))
	`;
	await sql`
		update bots
		set status = 'stopped', started_at = null
		where status in ('running', 'starting')
	`;

	// Migrate any legacy plaintext env, SSH key, or git token rows to AES-256-GCM encrypted storage.
	const rows = await sql<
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
		await sql`
			update bots
			set env = ${nextEnv}, git_ssh_key = ${nextKey}, git_token = ${nextToken}, updated_at = now()
			where id = ${row.id}
		`;
	}
}

export type DatabaseHealth = {
	connected: boolean;
	checkedAt: string;
	latencyMs: number | null;
	host: string;
	port: number;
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

const safeDbTarget = () => {
	try {
		const parsed = new URL(env.postgresUrl);
		return {
			host: parsed.hostname || "localhost",
			port: parsed.port ? Number.parseInt(parsed.port, 10) : 5432,
		};
	} catch {
		return { host: "configured-host", port: 5432 };
	}
};

export async function pingDatabase(): Promise<boolean> {
	try {
		await sql`select 1`;
		return true;
	} catch {
		return false;
	}
}

export async function getDatabaseHealth(): Promise<DatabaseHealth> {
	const target = safeDbTarget();
	const checkedAt = new Date().toISOString();
	const started = performance.now();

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
			host: target.host,
			port: target.port,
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
			host: target.host,
			port: target.port,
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
