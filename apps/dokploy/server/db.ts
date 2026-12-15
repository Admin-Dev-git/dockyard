import postgres from "postgres";
import { env } from "./env";

export const sql = postgres(env.postgresUrl, {
	max: 5,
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
			env text not null default '',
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
	await sql`
		create unique index if not exists bots_name_key
		on bots (lower(name))
	`;
	await sql`
		update bots
		set status = 'stopped', started_at = null
		where status in ('running', 'starting')
	`;
}
