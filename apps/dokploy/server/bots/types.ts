import {
	decryptSecret,
	maskEnvEntries,
	type MaskedEnvVar,
	parseEnvEntries,
} from "./secrets";

export const RUNTIMES = ["python", "go", "node"] as const;
export type Runtime = (typeof RUNTIMES)[number];

export const RESTART_POLICIES = ["never", "on-failure", "always"] as const;
export type RestartPolicy = (typeof RESTART_POLICIES)[number];

export const DEFAULT_ENTRYPOINT: Record<Runtime, string> = {
	python: "main.py",
	go: "main.go",
	node: "index.js",
};

export type BotStatus = "stopped" | "starting" | "running" | "error";

export type BotRow = {
	id: string;
	name: string;
	runtime: Runtime;
	source_type: "git" | "files";
	entrypoint: string;
	start_command: string | null;
	git_url: string | null;
	git_branch: string | null;
	git_ssh_key: string | null;
	git_token: string | null;
	env: string;
	sync_env_file: boolean;
	restart_policy: RestartPolicy;
	restart_count: number;
	server_id: string | null;
	status: BotStatus;
	desired_state: "running" | "stopped";
	exit_code: number | null;
	last_error: string | null;
	started_at: Date | null;
	created_at: Date;
	updated_at: Date;
};

export type Bot = {
	id: string;
	name: string;
	runtime: Runtime;
	sourceType: "git" | "files";
	entrypoint: string;
	startCommand: string | null;
	gitUrl: string | null;
	gitBranch: string | null;
	hasSshKey: boolean;
	hasGitToken: boolean;
	variables: MaskedEnvVar[];
	variableCount: number;
	encrypted: boolean;
	visibility: "private";
	syncEnvFile: boolean;
	restartPolicy: RestartPolicy;
	restartCount: number;
	serverId: string | null;
	serverName: string | null;
	pid: number | null;
	memoryBytes: number | null;
	autoRestartAt: string | null;
	status: BotStatus;
	desiredState: "running" | "stopped";
	exitCode: number | null;
	lastError: string | null;
	startedAt: string | null;
	createdAt: string;
	updatedAt: string;
};

export const toBot = (row: BotRow): Bot => {
	let variables: MaskedEnvVar[] = [];
	try {
		const decryptedEnv = decryptSecret(row.env);
		variables = maskEnvEntries(parseEnvEntries(decryptedEnv));
	} catch {
		variables = [];
	}

	const policy: RestartPolicy = RESTART_POLICIES.includes(row.restart_policy)
		? row.restart_policy
		: "on-failure";

	return {
		id: row.id,
		name: row.name,
		runtime: row.runtime,
		sourceType: row.source_type,
		entrypoint: row.entrypoint,
		startCommand: row.start_command,
		gitUrl: row.git_url,
		gitBranch: row.git_branch,
		hasSshKey: Boolean(row.git_ssh_key),
		hasGitToken: Boolean(row.git_token),
		variables,
		variableCount: variables.length,
		encrypted: true,
		visibility: "private",
		syncEnvFile: row.sync_env_file ?? true,
		restartPolicy: policy,
		restartCount: row.restart_count ?? 0,
		serverId: row.server_id ?? null,
		serverName: null,
		pid: null,
		memoryBytes: null,
		autoRestartAt: null,
		status: row.status,
		desiredState: row.desired_state,
		exitCode: row.exit_code,
		lastError: row.last_error,
		startedAt: row.started_at ? row.started_at.toISOString() : null,
		createdAt: row.created_at.toISOString(),
		updatedAt: row.updated_at.toISOString(),
	};
};

export type SourceInput =
	| { type: "git"; url: string; branch?: string; sshKey?: string; token?: string }
	| {
			type: "files";
			files: { path: string; content: string; encoding?: "utf8" | "base64" }[];
	  };
