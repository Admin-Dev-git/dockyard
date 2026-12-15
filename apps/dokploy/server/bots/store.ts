import { sql } from "../db";
import { type Bot, type BotRow, type BotStatus, toBot } from "./types";

type StatusPatch = {
	status?: BotStatus;
	desired_state?: "running" | "stopped";
	exit_code?: number | null;
	last_error?: string | null;
	started_at?: Date | null;
};

export const listBots = async (): Promise<Bot[]> => {
	const rows = await sql<BotRow[]>`
		select * from bots order by created_at desc
	`;
	return rows.map(toBot);
};

export const getBot = async (id: string): Promise<Bot | null> => {
	const [row] = await sql<BotRow[]>`select * from bots where id = ${id}`;
	return row ? toBot(row) : null;
};

export const insertBot = async (input: {
	id: string;
	name: string;
	runtime: string;
	sourceType: "git" | "files";
	entrypoint: string;
	startCommand: string | null;
	gitUrl: string | null;
	gitBranch: string | null;
	gitSshKey: string | null;
	env: string;
}): Promise<Bot> => {
	const [row] = await sql<BotRow[]>`
		insert into bots (
			id, name, runtime, source_type, entrypoint, start_command,
			git_url, git_branch, git_ssh_key, env
		)
		values (${input.id}, ${input.name}, ${input.runtime}, ${input.sourceType},
			${input.entrypoint}, ${input.startCommand}, ${input.gitUrl},
			${input.gitBranch}, ${input.gitSshKey}, ${input.env})
		returning *
	`;
	return toBot(row as BotRow);
};

export const updateBotStatus = async (id: string, patch: StatusPatch) => {
	await sql`
		update bots set
			status = case when ${patch.status !== undefined}
				then ${patch.status ?? null} else status end,
			desired_state = case when ${patch.desired_state !== undefined}
				then ${patch.desired_state ?? null} else desired_state end,
			exit_code = case when ${patch.exit_code !== undefined}
				then ${patch.exit_code ?? null} else exit_code end,
			last_error = case when ${patch.last_error !== undefined}
				then ${patch.last_error ?? null} else last_error end,
			started_at = case when ${patch.started_at !== undefined}
				then ${patch.started_at ?? null} else started_at end,
			updated_at = now()
		where id = ${id}
	`;
};

export const getGitSshKey = async (id: string): Promise<string | null> => {
	const [row] = await sql<{ git_ssh_key: string | null }[]>`
		select git_ssh_key from bots where id = ${id}
	`;
	return row?.git_ssh_key ?? null;
};

export const updateBotGitBranch = async (id: string, branch: string) => {
	await sql`
		update bots set git_branch = ${branch}, updated_at = now()
		where id = ${id}
	`;
};

export const updateBotFromUpgrade = async (
	id: string,
	patch: {
		gitBranch?: string | null;
		entrypoint?: string;
		startCommand?: string | null;
	},
) => {
	await sql`
		update bots set
			git_branch = case when ${patch.gitBranch !== undefined}
				then ${patch.gitBranch ?? null} else git_branch end,
			entrypoint = case when ${patch.entrypoint !== undefined}
				then ${patch.entrypoint ?? null} else entrypoint end,
			start_command = case when ${patch.startCommand !== undefined}
				then ${patch.startCommand ?? null} else start_command end,
			updated_at = now()
		where id = ${id}
	`;
};

export const deleteBotRow = async (id: string) => {
	await sql`delete from bots where id = ${id}`;
};

export const isUniqueViolation = (error: unknown) =>
	typeof error === "object" &&
	error !== null &&
	"code" in error &&
	(error as { code?: string }).code === "23505";
