import { sql } from "../db";
import { decryptSecret, encryptSecret } from "./secrets";
import {
	type Bot,
	type BotRow,
	type BotStatus,
	type RestartPolicy,
	toBot,
} from "./types";

type StatusPatch = {
	status?: BotStatus;
	desired_state?: "running" | "stopped";
	exit_code?: number | null;
	last_error?: string | null;
	started_at?: Date | null;
	restart_count?: number;
};

export const listBots = async (): Promise<Bot[]> => {
	const rows = await sql<BotRow[]>`
		select * from bots order by created_at desc
	`;
	return rows.map(toBot);
};

export const listBotIds = async (): Promise<string[]> => {
	const rows = await sql<{ id: string }[]>`
		select id from bots where server_id is null
	`;
	return rows.map((row) => row.id);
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
	gitToken?: string | null;
	env: string;
	syncEnvFile?: boolean;
	restartPolicy?: RestartPolicy;
	serverId?: string | null;
}): Promise<Bot> => {
	const encryptedEnv = encryptSecret(input.env);
	const encryptedKey = input.gitSshKey ? encryptSecret(input.gitSshKey) : null;
	const encryptedToken = input.gitToken ? encryptSecret(input.gitToken) : null;
	const policy = input.restartPolicy ?? "on-failure";
	const syncEnv = input.syncEnvFile ?? true;
	const serverId = input.serverId ?? null;
	const [row] = await sql<BotRow[]>`
		insert into bots (
			id, name, runtime, source_type, entrypoint, start_command,
			git_url, git_branch, git_ssh_key, git_token, env, sync_env_file,
			restart_policy, server_id
		)
		values (${input.id}, ${input.name}, ${input.runtime}, ${input.sourceType},
			${input.entrypoint}, ${input.startCommand}, ${input.gitUrl},
			${input.gitBranch}, ${encryptedKey}, ${encryptedToken}, ${encryptedEnv},
			${syncEnv}, ${policy}, ${serverId})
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
			restart_count = case when ${patch.restart_count !== undefined}
				then ${patch.restart_count ?? 0} else restart_count end,
			updated_at = now()
		where id = ${id}
	`;
};

export const getGitCredentials = async (
	id: string,
): Promise<{ sshKey: string | null; token: string | null }> => {
	const [row] = await sql<
		{ git_ssh_key: string | null; git_token: string | null }[]
	>`select git_ssh_key, git_token from bots where id = ${id}`;
	return {
		sshKey: row?.git_ssh_key ? decryptSecret(row.git_ssh_key) : null,
		token: row?.git_token ? decryptSecret(row.git_token) : null,
	};
};

export const getBotEnvText = async (id: string): Promise<string> => {
	const [row] = await sql<{ env: string }[]>`
		select env from bots where id = ${id}
	`;
	return row?.env ? decryptSecret(row.env) : "";
};

export const getBotSecrets = async (
	id: string,
): Promise<{ envText: string; sshKey: string | null; gitToken: string | null }> => {
	const [row] = await sql<
		{ env: string; git_ssh_key: string | null; git_token: string | null }[]
	>`select env, git_ssh_key, git_token from bots where id = ${id}`;
	return {
		envText: row?.env ? decryptSecret(row.env) : "",
		sshKey: row?.git_ssh_key ? decryptSecret(row.git_ssh_key) : null,
		gitToken: row?.git_token ? decryptSecret(row.git_token) : null,
	};
};

export const updateBotEnv = async (id: string, envText: string): Promise<Bot> => {
	const encryptedEnv = encryptSecret(envText);
	const [row] = await sql<BotRow[]>`
		update bots
		set env = ${encryptedEnv}, updated_at = now()
		where id = ${id}
		returning *
	`;
	return toBot(row as BotRow);
};

export const updateBotSettings = async (
	id: string,
	patch: {
		name?: string;
		entrypoint?: string;
		startCommand?: string | null;
		gitBranch?: string | null;
		syncEnvFile?: boolean;
		restartPolicy?: RestartPolicy;
	},
): Promise<Bot> => {
	const [row] = await sql<BotRow[]>`
		update bots set
			name = case when ${patch.name !== undefined}
				then ${patch.name ?? null} else name end,
			entrypoint = case when ${patch.entrypoint !== undefined}
				then ${patch.entrypoint ?? null} else entrypoint end,
			start_command = case when ${patch.startCommand !== undefined}
				then ${patch.startCommand ?? null} else start_command end,
			git_branch = case when ${patch.gitBranch !== undefined}
				then ${patch.gitBranch ?? null} else git_branch end,
			sync_env_file = case when ${patch.syncEnvFile !== undefined}
				then ${patch.syncEnvFile ?? true} else sync_env_file end,
			restart_policy = case when ${patch.restartPolicy !== undefined}
				then ${patch.restartPolicy ?? "on-failure"} else restart_policy end,
			updated_at = now()
		where id = ${id}
		returning *
	`;
	return toBot(row as BotRow);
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

export const updateBotServer = async (id: string, serverId: string | null) => {
	const [row] = await sql<BotRow[]>`
		update bots set
			server_id = ${serverId},
			status = 'stopped',
			desired_state = 'stopped',
			exit_code = null,
			last_error = null,
			started_at = null,
			updated_at = now()
		where id = ${id}
		returning *
	`;
	return row ? toBot(row) : null;
};

export const deleteBotRow = async (id: string) => {
	await sql`delete from bots where id = ${id}`;
};

export const isUniqueViolation = (error: unknown) =>
	typeof error === "object" &&
	error !== null &&
	"code" in error &&
	(error as { code?: string }).code === "23505";
