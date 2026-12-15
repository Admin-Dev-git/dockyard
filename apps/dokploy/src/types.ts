export type Runtime = "python" | "go" | "node";

export type BotStatus = "stopped" | "starting" | "running" | "error";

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
	env: string;
	status: BotStatus;
	desiredState: "running" | "stopped";
	exitCode: number | null;
	lastError: string | null;
	startedAt: string | null;
	createdAt: string;
	updatedAt: string;
};

export type SessionInfo = {
	authenticated: boolean;
	username: string | null;
	appName: string;
	appDescription: string;
	version: string;
};

export type LoginResult = Omit<SessionInfo, "authenticated">;

export type RuntimeInfo = { available: boolean; version: string | null };

export type SshKeyPair = {
	publicKey: string;
	privateKey: string;
	fingerprint: string;
	comment: string;
};

export type LogsPage = {
	content: string;
	cursor: number;
	size: number;
};

export type BotSource =
	| { type: "git"; url: string; branch?: string; sshKey?: string }
	| {
			type: "files";
			files: { path: string; content: string; encoding?: "utf8" | "base64" }[];
	  };

export type CreateBotInput = {
	name: string;
	runtime: Runtime;
	entrypoint?: string;
	startCommand?: string;
	env?: string;
	source: BotSource;
};

export type StartupDetection = {
	entrypoint: string | null;
	startCommand: string | null;
};

export type RepoInspection = {
	branch: string | null;
	runtime: Runtime | null;
	entrypoint: string | null;
	startCommand: string | null;
	runtimes: Record<Runtime, StartupDetection>;
};

export type InspectGitInput = {
	url: string;
	branch?: string;
	sshKey?: string;
};

export type UpgradeAllResult = {
	total: number;
	upgraded: number;
	failed: { id: string; name: string; error: string }[];
};
