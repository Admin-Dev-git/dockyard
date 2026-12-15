import type {
	Bot,
	CreateBotInput,
	InspectGitInput,
	LoginResult,
	LogsPage,
	RepoInspection,
	Runtime,
	RuntimeInfo,
	SessionInfo,
	SshKeyPair,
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
	startBot: (id: string) =>
		request<Bot>(`/bots/${id}/start`, { method: "POST" }),
	stopBot: (id: string) => request<Bot>(`/bots/${id}/stop`, { method: "POST" }),
	restartBot: (id: string) =>
		request<Bot>(`/bots/${id}/restart`, { method: "POST" }),
	deleteBot: (id: string) =>
		request<{ ok: true }>(`/bots/${id}`, { method: "DELETE" }),
	logs: (id: string, cursor: number) =>
		request<LogsPage>(`/bots/${id}/logs?cursor=${cursor}`),
	upgradeBot: (id: string) =>
		request<Bot>(`/bots/${id}/upgrade`, { method: "POST" }),
	upgradeAll: () =>
		request<UpgradeAllResult>("/bots/upgrade", { method: "POST" }),
};
