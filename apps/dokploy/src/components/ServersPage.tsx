import { useState, type FormEvent } from "react";
import {
	Check,
	Copy,
	Cpu,
	Eye,
	EyeOff,
	KeyRound,
	Plus,
	RefreshCw,
	Server,
	ShieldCheck,
	Terminal,
	Trash2,
} from "lucide-react";
import { api, ApiError } from "../api";
import type {
	Bot,
	NodeResources,
	Runtime,
	RuntimeInfo,
	ServerNode,
} from "../types";
import { cx, formatRelative } from "../format";
import { RUNTIME_META } from "../runtime";
import { formatDiskSummary, formatRamSummary } from "./ServerCapacityPanel";
import {
	Button,
	ConfirmDialog,
	ErrorNote,
	Field,
	IconButton,
	Input,
	Segmented,
} from "./ui";

const copyText = async (text: string) => {
	try {
		await navigator.clipboard.writeText(text);
	} catch {
		const area = document.createElement("textarea");
		area.value = text;
		area.style.position = "fixed";
		area.style.opacity = "0";
		document.body.appendChild(area);
		area.select();
		document.execCommand("copy");
		document.body.removeChild(area);
	}
};

export const ServersPage = ({
	servers,
	bots,
	localRuntimes,
	localResources,
	onServersChanged,
	onBack,
}: {
	servers: ServerNode[];
	bots: Bot[] | null;
	localRuntimes: Record<Runtime, RuntimeInfo> | null;
	localResources: NodeResources | null;
	onServersChanged: () => Promise<void>;
	onBack: () => void;
}) => {
	const [name, setName] = useState("");
	const [mode, setMode] = useState<"outbound" | "direct">("outbound");
	const [url, setUrl] = useState("");
	const [token, setToken] = useState("");
	const [savedToken, setSavedToken] = useState("");
	const [panelUrl, setPanelUrl] = useState(() =>
		typeof window !== "undefined"
			? window.location.origin
			: "https://your-panel.example.com",
	);
	const [showToken, setShowToken] = useState(false);
	const [installMode, setInstallMode] = useState<
		"json" | "paas" | "docker" | "node"
	>("paas");
	const [generating, setGenerating] = useState(false);
	const [connecting, setConnecting] = useState(false);
	const [pingingId, setPingingId] = useState<string | null>(null);
	const [deleteTarget, setDeleteTarget] = useState<ServerNode | null>(null);
	const [deleting, setDeleting] = useState(false);
	const [copiedCmd, setCopiedCmd] = useState(false);
	const [copiedToken, setCopiedToken] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [notice, setNotice] = useState<string | null>(null);

	const localBotCount = (bots ?? []).filter((b) => !b.serverId).length;
	const localRunning = (bots ?? []).filter(
		(b) => !b.serverId && b.status === "running",
	).length;

	const generateToken = async () => {
		if (generating) return;
		setGenerating(true);
		setError(null);
		try {
			const res = await api.generateAgentToken();
			setToken(res.token);
		} catch (cause) {
			setError(
				cause instanceof ApiError ? cause.message : "Could not generate token",
			);
		} finally {
			setGenerating(false);
		}
	};

	const connectServer = async (event: FormEvent) => {
		event.preventDefault();
		if (connecting) return;
		setConnecting(true);
		setError(null);
		setNotice(null);
		try {
			const trimmedToken = token.trim();
			const created = await api.createServer({
				name: name.trim(),
				mode,
				url: mode === "outbound" ? undefined : url.trim(),
				token: trimmedToken,
			});
			await onServersChanged();
			setSavedToken(trimmedToken);
			setName("");
			setUrl("");
			setToken("");
			setNotice(
				created.mode === "outbound"
					? `Registered Reverse-Link worker "${created.name}". Start the worker with PANEL_URL + token (or dockyard-agent.json) and it will appear Online automatically.`
					: created.status === "online"
						? `Connected worker "${created.name}" (${created.osInfo ?? "online"}).`
						: `Saved "${created.name}", but the worker is currently offline: ${created.lastError ?? "unreachable"}`,
			);
		} catch (cause) {
			setError(
				cause instanceof ApiError
					? cause.message
					: "Could not add worker server",
			);
		} finally {
			setConnecting(false);
		}
	};

	const ping = async (server: ServerNode) => {
		if (pingingId) return;
		setPingingId(server.id);
		setError(null);
		try {
			await api.pingServer(server.id);
			await onServersChanged();
		} catch (cause) {
			setError(
				cause instanceof ApiError ? cause.message : "Could not ping server",
			);
		} finally {
			setPingingId(null);
		}
	};

	const confirmDelete = async () => {
		if (!deleteTarget || deleting) return;
		setDeleting(true);
		setError(null);
		try {
			await api.deleteServer(deleteTarget.id);
			await onServersChanged();
			setDeleteTarget(null);
		} catch (cause) {
			setError(
				cause instanceof ApiError ? cause.message : "Could not remove server",
			);
			setDeleteTarget(null);
		} finally {
			setDeleting(false);
		}
	};

	const effectiveToken =
		token.trim() || savedToken || "<YOUR_AGENT_TOKEN>";
	const effectivePanel = panelUrl.trim() || "https://your-panel.example.com";
	const setupCommand =
		mode === "outbound"
			? installMode === "json"
				? [
						"# Put dockyard-agent.json in your repo / app directory (no -e flags or open ports):",
						JSON.stringify(
							{
								role: "agent",
								panelUrl: effectivePanel,
								token: effectiveToken,
							},
							null,
							2,
						),
					].join("\n")
				: installMode === "paas"
					? [
							"# Option A — GitHub / Docker image (Dockerfile.agent at repo root):",
							"DOCKYARD_ROLE=agent",
							"AGENT_PORT=4001",
							`PANEL_URL=${effectivePanel}`,
							`AGENT_TOKEN=${effectiveToken}`,
							"",
							"# Option B — Custom Start Command (when provider has no env UI):",
							`node apps/dokploy/dist-server/agent.mjs --panel ${effectivePanel} --token ${effectiveToken}`,
						].join("\n")
					: installMode === "docker"
						? [
								"# No inbound -p port needed (worker dials out to panel):",
								"docker run -d --name dockyard-agent --restart unless-stopped \\",
								"  -e DOCKYARD_ROLE=agent \\",
								`  -e PANEL_URL="${effectivePanel}" \\`,
								`  -e AGENT_TOKEN="${effectiveToken}" \\`,
								"  -v dockyard-agent-data:/data/bots \\",
								"  dockyard:local",
							].join("\n")
						: [
								"# After building (pnpm build), start reverse-link worker directly:",
								`node apps/dokploy/dist-server/agent.mjs \\`,
								`  --panel "${effectivePanel}" \\`,
								`  --token "${effectiveToken}"`,
							].join("\n")
			: installMode === "docker" || installMode === "paas"
				? [
						"docker run -d --name dockyard-agent --restart unless-stopped \\",
						"  -p 4001:4001 \\",
						"  -e DOCKYARD_ROLE=agent \\",
						"  -e AGENT_PORT=4001 \\",
						`  -e AGENT_TOKEN="${effectiveToken}" \\`,
						"  -v dockyard-agent-data:/data/bots \\",
						"  dockyard:local",
					].join("\n")
				: [
						"# On your remote VPS inside the dockyard repo (after pnpm build):",
						`DOCKYARD_ROLE=agent AGENT_PORT=4001 AGENT_TOKEN="${effectiveToken}" \\`,
						"  BOTS_DIR=/var/lib/dockyard/bots \\",
						"  node apps/dokploy/dist-server/agent.mjs",
					].join("\n");

	return (
		<div className="mx-auto w-full max-w-6xl animate-fade-in px-4 pb-16 pt-7 sm:px-7">
			{/* Header */}
			<div className="mb-6 flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.07] pb-5">
				<div>
					<div className="flex flex-wrap items-center gap-2.5">
						<h1 className="text-[22px] font-semibold tracking-tight text-white">
							Servers & Worker Agents
						</h1>
						<span className="inline-flex items-center gap-1 rounded-full border border-violet-400/25 bg-violet-500/10 px-2.5 py-0.5 text-[11px] font-medium text-violet-200">
							<Server className="size-3 text-violet-300" />
							{servers.length + 1} node{servers.length === 0 ? "" : "s"}
						</span>
					</div>
					<p className="mt-1 text-[12.5px] text-zinc-500">
						Connect external Linux servers via the Dockyard Worker Agent and
						deploy, monitor, and control remote bots right from this panel.
					</p>
				</div>
				<Button variant="ghost" size="sm" onClick={onBack}>
					Back to services
				</Button>
			</div>

			{error ? (
				<div className="mb-4">
					<ErrorNote>{error}</ErrorNote>
				</div>
			) : null}

			{notice ? (
				<div className="mb-4 flex items-center gap-2 rounded-xl border border-emerald-400/25 bg-emerald-400/[0.07] px-4 py-2.5 text-xs text-emerald-200">
					<Check className="size-4 shrink-0 text-emerald-300" />
					{notice}
				</div>
			) : null}

			<div className="grid gap-6 lg:grid-cols-[1.2fr_1fr]">
				{/* Left: Connected Nodes List */}
				<div className="flex flex-col gap-3">
					<h2 className="text-[11px] font-medium uppercase tracking-[0.12em] text-zinc-500">
						Compute Nodes
					</h2>

					{/* Local Primary Node */}
					<div className="rounded-2xl border border-violet-400/25 bg-[#0d0e14] p-4 shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]">
						<div className="flex items-start justify-between gap-3">
							<div className="flex items-center gap-3">
								<span className="flex size-10 items-center justify-center rounded-xl border border-violet-400/30 bg-violet-500/15 text-violet-200">
									<Cpu className="size-5" />
								</span>
								<div>
									<div className="flex items-center gap-2">
										<p className="text-[13.5px] font-semibold text-white">
											Primary Server (Local)
										</p>
										<span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/25 bg-emerald-400/10 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
											<span className="size-1.5 rounded-full bg-emerald-400" />
											Online
										</span>
									</div>
									<p className="mt-0.5 text-[11px] text-zinc-500">
										Built-in host runner · {localRunning}/{localBotCount} bots
										running
									</p>
									{localResources ? (
										<p className="mt-0.5 font-mono text-[10.5px] text-zinc-400">
											{formatDiskSummary(localResources) ?? "Disk n/a"} ·{" "}
											{formatRamSummary(localResources) ?? "RAM n/a"} ·{" "}
											{localResources.cpus} vCPU
										</p>
									) : null}
								</div>
							</div>
							<span className="rounded border border-white/[0.08] bg-white/[0.03] px-2 py-0.5 text-[10.5px] text-zinc-400">
								Default
							</span>
						</div>

						{localRuntimes ? (
							<div className="mt-3 flex flex-wrap gap-1.5 border-t border-white/[0.05] pt-3">
								{(["python", "go", "node"] as const).map((rt) => (
									<span
										key={rt}
										className={cx(
											"rounded border px-2 py-0.5 font-mono text-[10.5px]",
											localRuntimes[rt]?.available
												? "border-white/[0.08] bg-white/[0.03] text-zinc-300"
												: "border-amber-400/20 bg-amber-400/[0.05] text-amber-300/80",
										)}
									>
										{RUNTIME_META[rt].short}:{" "}
										{localRuntimes[rt]?.version?.match(/\d+\.\d+(?:\.\d+)?/)?.[0] ??
											"n/a"}
									</span>
								))}
							</div>
						) : null}
					</div>

					{/* Remote Worker Agent Nodes */}
					{servers.length === 0 ? (
						<div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-white/[0.09] bg-[#0a0b10]/60 px-6 py-10 text-center">
							<Server className="size-6 text-zinc-600" />
							<p className="mt-2.5 text-xs font-medium text-zinc-300">
								No remote worker servers connected yet
							</p>
							<p className="mt-1 max-w-xs text-[11px] text-zinc-500">
								Start the Worker Agent on another VPS and register its URL and
								token on the right.
							</p>
						</div>
					) : (
						servers.map((server) => {
							const botCount = (bots ?? []).filter(
								(b) => b.serverId === server.id,
							).length;
							const online = server.status === "online";
							return (
								<div
									key={server.id}
									className="rounded-2xl border border-white/[0.08] bg-[#0d0e14] p-4 shadow-[inset_0_1px_0_rgba(255,255,255,0.03)]"
								>
									<div className="flex items-start justify-between gap-3">
										<div className="flex min-w-0 items-center gap-3">
											<span
												className={cx(
													"flex size-10 shrink-0 items-center justify-center rounded-xl border",
													online
														? "border-emerald-400/25 bg-emerald-400/10 text-emerald-300"
														: "border-rose-400/25 bg-rose-500/10 text-rose-300",
												)}
											>
												<Server className="size-5" />
											</span>
											<div className="min-w-0">
												<div className="flex flex-wrap items-center gap-2">
													<p className="truncate text-[13.5px] font-semibold text-white">
														{server.name}
													</p>
													<span
														className={cx(
															"inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium",
															online
																? "border-emerald-400/25 bg-emerald-400/10 text-emerald-300"
																: "border-rose-400/25 bg-rose-500/10 text-rose-300",
														)}
													>
														<span
															className={cx(
																"size-1.5 rounded-full",
																online ? "bg-emerald-400" : "bg-rose-400",
															)}
														/>
														{online ? "Online" : "Offline"}
													</span>
													<span className="rounded border border-white/[0.08] bg-white/[0.03] px-1.5 py-0.5 font-mono text-[9.5px] text-zinc-400">
														{server.mode === "outbound"
															? "Reverse Link"
															: "Direct"}
													</span>
												</div>
												<p className="mt-0.5 truncate font-mono text-[11px] text-zinc-400">
													{server.mode === "outbound"
														? "Outbound reverse-link (no inbound port required)"
														: server.url}
												</p>
												<p className="mt-0.5 text-[11px] text-zinc-500">
													{server.osInfo ?? "Worker node"} · {botCount} service
													{botCount === 1 ? "" : "s"}
													{server.lastSeenAt
														? ` · seen ${formatRelative(server.lastSeenAt)}`
														: ""}
												</p>
											</div>
										</div>

										<div className="flex shrink-0 items-center gap-1">
											<IconButton
												label="Ping worker agent"
												disabled={pingingId === server.id}
												onClick={() => void ping(server)}
											>
												<RefreshCw
													className={cx(
														"size-3.5",
														pingingId === server.id && "animate-spin",
													)}
												/>
											</IconButton>
											<IconButton
												label={`Remove ${server.name}`}
												danger
												onClick={() => setDeleteTarget(server)}
											>
												<Trash2 className="size-3.5" />
											</IconButton>
										</div>
									</div>

									{server.lastError ? (
										<p className="mt-2.5 rounded-lg border border-rose-500/20 bg-rose-500/[0.06] px-2.5 py-1.5 font-mono text-[10.5px] text-rose-300">
											{server.lastError}
										</p>
									) : null}

									{server.runtimes ? (
										<div className="mt-3 flex flex-wrap gap-1.5 border-t border-white/[0.05] pt-3">
											{(["python", "go", "node"] as const).map((rt) => (
												<span
													key={rt}
													className={cx(
														"rounded border px-2 py-0.5 font-mono text-[10.5px]",
														server.runtimes?.[rt]?.available
															? "border-white/[0.08] bg-white/[0.03] text-zinc-300"
															: "border-amber-400/20 bg-amber-400/[0.05] text-amber-300/80",
													)}
												>
													{RUNTIME_META[rt].short}:{" "}
													{server.runtimes?.[rt]?.version?.match(
														/\d+\.\d+(?:\.\d+)?/,
													)?.[0] ?? "n/a"}
												</span>
											))}
										</div>
									) : null}
								</div>
							);
						})
					)}
				</div>

				{/* Right: Connect New Worker Agent */}
				<div className="flex flex-col gap-4">
					<form
						onSubmit={connectServer}
						className="rounded-2xl border border-white/[0.08] bg-[#0d0e14] p-5 shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]"
					>
						<h2 className="text-[13.5px] font-semibold text-white">
							Connect Worker Agent
						</h2>
						<p className="mt-1 text-[11.5px] text-zinc-500">
							Tokens are AES-256-GCM encrypted in the panel database.
						</p>

						<div className="mt-4 flex flex-col gap-3.5">
							<Field
								label="Connection Mode"
								hint={
									mode === "outbound"
										? "Recommended for cheap container/node hosts: worker connects out to this panel, no open port or SSH needed."
										: "Panel connects directly to the worker's public IP/port."
								}
							>
								<Segmented
									value={mode}
									onChange={(nextMode) => {
										setMode(nextMode);
										if (
											nextMode === "direct" &&
											installMode !== "docker" &&
											installMode !== "node"
										) {
											setInstallMode("docker");
										}
									}}
									options={[
										{ value: "outbound", label: "Reverse Link (No Port)" },
										{ value: "direct", label: "Direct URL" },
									]}
									className="w-full"
								/>
							</Field>

							<Field label="Server Name">
								<Input
									placeholder="cheap-node-1"
									value={name}
									onChange={(event) => setName(event.target.value)}
									maxLength={60}
								/>
							</Field>

							{mode === "direct" ? (
								<Field
									label="Worker Agent URL"
									hint="Reachable http:// or https:// address of the remote agent"
								>
									<Input
										placeholder="http://203.0.113.10:4001"
										value={url}
										onChange={(event) => setUrl(event.target.value)}
										spellCheck={false}
										className="font-mono text-xs"
									/>
								</Field>
							) : (
								<Field
									label="This Panel's Public URL"
									hint="Used in the worker config below so the remote node knows where to dial home"
								>
									<Input
										placeholder="https://your-panel.example.com"
										value={panelUrl}
										onChange={(event) => setPanelUrl(event.target.value)}
										spellCheck={false}
										className="font-mono text-xs"
									/>
								</Field>
							)}

							<div>
								<div className="mb-1.5 flex items-center justify-between">
									<span className="text-[11px] font-medium tracking-wide text-zinc-400">
										Agent Secret Token
									</span>
									<button
										type="button"
										onClick={() => void generateToken()}
										disabled={generating}
										className="inline-flex items-center gap-1 text-[11px] font-medium text-violet-300 hover:text-violet-200"
									>
										<KeyRound className="size-3" />
										{generating ? "Generating…" : "Generate token"}
									</button>
								</div>
								<div className="flex gap-1.5">
									<div className="relative flex-1">
										<Input
											type={showToken ? "text" : "password"}
											placeholder="dk_agent_..."
											value={token}
											onChange={(event) => setToken(event.target.value)}
											spellCheck={false}
											autoComplete="new-password"
											className="pr-8 font-mono text-xs"
										/>
										<button
											type="button"
											aria-label={showToken ? "Hide token" : "Show token"}
											onClick={() => setShowToken((v) => !v)}
											className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-200"
										>
											{showToken ? (
												<EyeOff className="size-3.5" />
											) : (
												<Eye className="size-3.5" />
											)}
										</button>
									</div>
									<IconButton
										label="Copy token"
										disabled={!token.trim()}
										onClick={() => {
											void copyText(token.trim());
											setCopiedToken(true);
											window.setTimeout(() => setCopiedToken(false), 1800);
										}}
										className="h-9 w-9 border border-white/[0.08] bg-[#090a0f]"
									>
										{copiedToken ? (
											<Check className="size-3.5 text-emerald-300" />
										) : (
											<Copy className="size-3.5" />
										)}
									</IconButton>
								</div>
							</div>

							<Button
								type="submit"
								variant="gradient"
								busy={connecting}
								disabled={
									!name.trim() ||
									!token.trim() ||
									(mode === "direct" && !url.trim())
								}
								className="mt-1 w-full"
							>
								{!connecting ? <Plus className="size-4" /> : null}
								{connecting
									? "Connecting…"
									: mode === "outbound"
										? "Register Reverse-Link Worker"
										: "Connect Worker Server"}
							</Button>
						</div>
					</form>

					{/* Setup Command Box */}
					<div className="rounded-2xl border border-white/[0.08] bg-[#0d0e14] p-4">
						<div className="mb-3 flex flex-wrap items-center justify-between gap-2">
							<span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-zinc-100">
								<Terminal className="size-3.5 text-violet-300" />
								Run Worker on Remote Node
							</span>
							<Segmented
								value={installMode}
								onChange={setInstallMode}
								options={
									mode === "outbound"
										? [
												{ value: "paas", label: "GitHub / PaaS" },
												{ value: "json", label: "Config File" },
												{ value: "docker", label: "Docker" },
												{ value: "node", label: "CLI" },
											]
										: [
												{ value: "docker", label: "Docker" },
												{ value: "node", label: "Node.js" },
											]
								}
								className={mode === "outbound" ? "w-full" : "w-36"}
							/>
						</div>
						<div className="relative">
							<pre className="overflow-x-auto rounded-xl border border-white/[0.07] bg-[#07080b] p-3 pr-10 font-mono text-[10.5px] leading-relaxed text-zinc-300">
								{setupCommand}
							</pre>
							<button
								type="button"
								onClick={() => {
									void copyText(setupCommand);
									setCopiedCmd(true);
									window.setTimeout(() => setCopiedCmd(false), 1800);
								}}
								className="absolute right-2 top-2 rounded-md border border-white/[0.08] bg-[#101118] p-1.5 text-zinc-400 hover:text-white"
								aria-label="Copy setup command"
							>
								{copiedCmd ? (
									<Check className="size-3.5 text-emerald-300" />
								) : (
									<Copy className="size-3.5" />
								)}
							</button>
						</div>
						<p className="mt-2.5 flex items-center gap-1.5 text-[10.5px] text-zinc-500">
							<ShieldCheck className="size-3.5 shrink-0 text-emerald-300" />
							Worker enforces 0700 dirs, log redaction, and zero-shred .env
							cleanup remotely.
						</p>
					</div>
				</div>
			</div>

			<ConfirmDialog
				open={Boolean(deleteTarget)}
				title={`Remove "${deleteTarget?.name ?? ""}"?`}
				description="Disconnects this remote worker server from Dockyard. Any services on it must be deleted first."
				confirmLabel="Remove Server"
				danger
				busy={deleting}
				onConfirm={() => void confirmDelete()}
				onCancel={() => setDeleteTarget(null)}
			/>
		</div>
	);
};
