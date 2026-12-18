import type {
	Bot,
	CreateBotInput,
	DatabaseHealth,
	EnvEntryInput,
	InspectGitInput,
	LoginResult,
	LogsPage,
	NodeResources,
	RepoInspection,
	Runtime,
	RuntimeInfo,
	SecurityStatus,
	ServerNode,
	SessionInfo,
	SshKeyPair,
	TcpDbTestResult,
	UpdateBotInput,
	UpgradeAllResult,
} from "./types";

export class ApiError extends Error {
	status: number;

	constructor(message: string, status: number) {
		super(message);
		this.status = status;
	}
}

const request = async <T>(path: string, init?: RequestInit): Promise<T> => {
	const response = await fetch(`/api${path}`, {
		credentials: "same-origin",
		...init,
		headers: {
			...(init?.body ? { "content-type": "application/json" } : {}),
			...init?.headers,
		},
	});

	const isJson = response.headers
		.get("content-type")
		?.includes("application/json");
	const body = isJson
		? ((await response.json()) as { error?: string } & Record<string, unknown>)
		: null;

	if (!response.ok) {
		throw new ApiError(
			body?.error ?? `Request failed (${response.status})`,
			response.status,
		);
	}
	return body as T;
};

export const api = {
	session: () => request<SessionInfo>("/session"),
	login: (username: string, password: string) =>
		request<LoginResult>("/login", {
			method: "POST",
			body: JSON.stringify({ username, password }),
		}),
	logout: () => request<{ ok: true }>("/logout", { method: "POST" }),
	runtimes: () => request<Record<Runtime, RuntimeInfo>>("/runtimes"),
	system: () => request<NodeResources>("/system"),
	listServers: () => request<ServerNode[]>("/servers"),
	generateAgentToken: () =>
		request<{ token: string }>("/servers/generate-token", { method: "POST" }),
	createServer: (input: {
		name: string;
		mode?: "direct" | "outbound";
		url?: string;
		token: string;
	}) =>
		request<ServerNode>("/servers", {
			method: "POST",
			body: JSON.stringify(input),
		}),
	pingServer: (id: string) =>
		request<ServerNode>(`/servers/${id}/ping`, { method: "POST" }),
	deleteServer: (id: string) =>
		request<{ ok: true }>(`/servers/${id}`, { method: "DELETE" }),
	dbHealth: () => request<DatabaseHealth>("/db/health"),
	testBackupDb: (url: string) =>
		request<TcpDbTestResult>("/db/backup/test", {
			method: "POST",
			body: JSON.stringify({ url }),
		}),
	saveBackupDb: (url: string) =>
		request<DatabaseHealth>("/db/backup", {
			method: "POST",
			body: JSON.stringify({ url }),
		}),
	removeBackupDb: () =>
		request<DatabaseHealth>("/db/backup", { method: "DELETE" }),
	syncBackupDb: () =>
		request<{ synced: boolean; error: string | null }>("/db/backup/sync", {
			method: "POST",
		}),
	switchDbTarget: (target: "main" | "backup") =>
		request<DatabaseHealth>("/db/failover", {
			method: "POST",
			body: JSON.stringify({ target }),
		}),
	security: () => request<SecurityStatus>("/security"),
	generateSshKey: () =>
		request<SshKeyPair>("/ssh/keypair", { method: "POST" }),
	inspectGitRepo: (input: InspectGitInput, signal?: AbortSignal) =>
		request<RepoInspection>("/git/inspect", {
			method: "POST",
			body: JSON.stringify(input),
			signal,
		}),
	listBots: () => request<Bot[]>("/bots"),
	createBot: (input: CreateBotInput) =>
		request<Bot>("/bots", { method: "POST", body: JSON.stringify(input) }),
	updateBot: (id: string, input: UpdateBotInput) =>
		request<Bot>(`/bots/${id}`, {
			method: "PATCH",
			body: JSON.stringify(input),
		}),
	updateVariables: (
		id: string,
		variables: EnvEntryInput[],
		restart = false,
	) =>
		request<Bot>(`/bots/${id}/variables`, {
			method: "PUT",
			body: JSON.stringify({ variables, restart }),
		}),
	revealVariable: (id: string, key: string) =>
		request<{ key: string; value: string }>(`/bots/${id}/variables/reveal`, {
			method: "POST",
			body: JSON.stringify({ key }),
		}),
	startBot: (id: string) =>
		request<Bot>(`/bots/${id}/start`, { method: "POST" }),
	stopBot: (id: string) => request<Bot>(`/bots/${id}/stop`, { method: "POST" }),
	restartBot: (id: string) =>
		request<Bot>(`/bots/${id}/restart`, { method: "POST" }),
	moveBot: (id: string, serverId: string | null) =>
		request<Bot>(`/bots/${id}/move`, {
			method: "POST",
			body: JSON.stringify({ serverId }),
		}),
	deleteBot: (id: string) =>
		request<{ ok: true }>(`/bots/${id}`, { method: "DELETE" }),
	logs: (id: string, cursor: number) =>
		request<LogsPage>(`/bots/${id}/logs?cursor=${cursor}`),
	clearLogs: (id: string) =>
		request<{ ok: true }>(`/bots/${id}/logs`, { method: "DELETE" }),
	upgradeBot: (id: string) =>
		request<Bot>(`/bots/${id}/upgrade`, { method: "POST" }),
	upgradeAll: () =>
		request<UpgradeAllResult>("/bots/upgrade", { method: "POST" }),
	startAll: () =>
		request<{ total: number; started: number }>("/runner/start-all", {
			method: "POST",
		}),
	stopAll: () =>
		request<{ total: number; stopped: number }>("/runner/stop-all", {
			method: "POST",
		}),
	restartAll: () =>
		request<{ total: number; restarted: number }>("/runner/restart-all", {
			method: "POST",
		}),
};
