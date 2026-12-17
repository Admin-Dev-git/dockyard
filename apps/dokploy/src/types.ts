export type Runtime = "python" | "go" | "node";

export type RestartPolicy = "never" | "on-failure" | "always";

export type BotStatus = "stopped" | "starting" | "running" | "error";

export type MaskedEnvVar = {
	key: string;
	masked: string;
	length: number;
};

export type EnvEntryInput = {
	key: string;
	value?: string;
	keepExisting?: boolean;
};

export type NodeResources = {
	osInfo: string;
	cpus: number;
	ramTotalBytes: number;
	ramFreeBytes: number;
	diskTotalBytes: number | null;
	diskFreeBytes: number | null;
};

export type ServerMode = "direct" | "outbound";

export type ServerStatus = "online" | "offline" | "unknown";

export type ServerNode = {
	id: string;
	name: string;
	mode: ServerMode;
	url: string;
	hasToken: boolean;
	status: ServerStatus;
	osInfo: string | null;
	runtimes: Record<Runtime, RuntimeInfo> | null;
	resources?: NodeResources | null;
	lastError: string | null;
	lastSeenAt: string | null;
	createdAt: string;
	updatedAt: string;
	botCount?: number;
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

export type SessionInfo = {
	authenticated: boolean;
	username: string | null;
	appName: string;
	appDescription: string;
	version: string;
};

export type LoginResult = Omit<SessionInfo, "authenticated">;

export type RuntimeInfo = { available: boolean; version: string | null };

export type SecurityStatus = {
	algorithm: string;
	explicitKeyConfigured: boolean;
	privateServices: boolean;
	directoryMode: string;
	logRedaction: boolean;
	diskEnvFiles: boolean;
	secureShredOnDelete: boolean;
	serviceCount: number;
	encryptedVariableCount: number;
};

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
	| { type: "git"; url: string; branch?: string; sshKey?: string; token?: string }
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
	variables?: EnvEntryInput[];
	syncEnvFile?: boolean;
	restartPolicy?: RestartPolicy;
	serverId?: string;
	source: BotSource;
};

export type UpdateBotInput = {
	name?: string;
	entrypoint?: string;
	startCommand?: string;
	gitBranch?: string;
	syncEnvFile?: boolean;
	restartPolicy?: RestartPolicy;
};

export type DatabaseHealth = {
	connected: boolean;
	checkedAt: string;
	latencyMs: number | null;
	host: string;
	port: number;
	activeTarget: "main" | "backup";
	mainHost: string;
	mainPort: number;
	mainConnected: boolean;
	backupConfigured: boolean;
	backupSource: "env" | "ui" | "none";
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

export type TcpDbTestResult = {
	ok: boolean;
	latencyMs: number | null;
	host: string;
	port: number;
	version: string | null;
	error: string | null;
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
	token?: string;
	serverId?: string;
};

export type UpgradeAllResult = {
	total: number;
	upgraded: number;
	failed: { id: string; name: string; error: string }[];
};
