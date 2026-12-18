import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
	ArrowLeftRight,
	ArrowUpCircle,
	Check,
	Copy,
	GitBranch,
	Lock,
	Maximize2,
	Minimize2,
	Pause,
	Play,
	RotateCw,
	Search,
	Server,
	ShieldCheck,
	Square,
	Terminal,
	Trash2,
	Upload,
	X,
} from "lucide-react";
import { api, ApiError } from "../api";
import type { Bot, RestartPolicy, ServerNode } from "../types";
import {
	cx,
	formatBytes,
	formatRelative,
	formatUptime,
} from "../format";
import { RUNTIME_META, STATUS_META, STATUS_SUBTITLE } from "../runtime";
import { BotTerminal } from "./BotTerminal";
import { VariablesManager } from "./VariablesManager";
import {
	Button,
	ConfirmDialog,
	ErrorNote,
	Field,
	IconButton,
	Input,
	PrivateVaultBadge,
	RuntimeBadge,
	Segmented,
	StatusBadge,
} from "./ui";

type Tab = "overview" | "logs" | "terminal" | "variables" | "settings";

const TABS: { id: Tab; label: string }[] = [
	{ id: "overview", label: "Overview" },
	{ id: "logs", label: "Logs" },
	{ id: "terminal", label: "Terminal" },
	{ id: "variables", label: "Variables" },
	{ id: "settings", label: "Settings" },
];

const SectionLabel = ({ children }: { children: ReactNode }) => (
	<h3 className="text-[10.5px] font-medium uppercase tracking-[0.12em] text-zinc-500">
		{children}
	</h3>
);

const Row = ({
	label,
	children,
}: {
	label: string;
	children: ReactNode;
}) => (
	<div className="flex items-start justify-between gap-4 border-b border-white/[0.04] px-3.5 py-2.5 transition-colors duration-200 last:border-0 hover:bg-white/[0.025]">
		<span className="shrink-0 text-[11.5px] text-zinc-500">{label}</span>
		<span className="min-w-0 text-right text-[11.5px] text-zinc-200">
			{children}
		</span>
	</div>
);

const repoLabel = (url: string | null) => {
	if (!url) return "Git repository";
	return url
		.replace(/^https?:\/\//, "")
		.replace(/^(?:git\+)?ssh:\/\/(?:[^@/]+@)?/, "")
		.replace(/^[A-Za-z0-9._-]+@([A-Za-z0-9.-]+):/, "$1/")
		.replace(/\.git$/, "");
};

export const BotPanel = ({
	bot,
	servers,
	onClose,
	onChanged,
	onRemoved,
}: {
	bot: Bot;
	servers: ServerNode[];
	onClose: () => void;
	onChanged: (bot: Bot) => void;
	onRemoved: (id: string) => void;
}) => {
	const [tab, setTab] = useState<Tab>(() =>
		bot.status === "running" || bot.status === "starting" ? "logs" : "overview",
	);
	const [expanded, setExpanded] = useState(false);
	const [action, setAction] = useState<string | null>(null);
	const [actionError, setActionError] = useState<string | null>(null);
	const [confirmDelete, setConfirmDelete] = useState(false);

	// Logs state
	const [logs, setLogs] = useState("");
	const [logQuery, setLogQuery] = useState("");
	const [autoScroll, setAutoScroll] = useState(true);
	const [copiedLogs, setCopiedLogs] = useState(false);
	const cursor = useRef(0);
	const logView = useRef<HTMLPreElement>(null);

	// Settings form state
	const [editName, setEditName] = useState(bot.name);
	const [editEntrypoint, setEditEntrypoint] = useState(bot.entrypoint);
	const [editStartCommand, setEditStartCommand] = useState(
		bot.startCommand ?? "",
	);
	const [editBranch, setEditBranch] = useState(bot.gitBranch ?? "");
	const [editPolicy, setEditPolicy] = useState<RestartPolicy>(bot.restartPolicy);
	const [editSyncEnv, setEditSyncEnv] = useState(bot.syncEnvFile);
	const [savingSettings, setSavingSettings] = useState(false);
	const [settingsSaved, setSettingsSaved] = useState(false);
	const [settingsError, setSettingsError] = useState<string | null>(null);
	const [targetServerId, setTargetServerId] = useState<string>(
		bot.serverId ?? "",
	);
	const [movingServer, setMovingServer] = useState(false);
	const [moveNotice, setMoveNotice] = useState<string | null>(null);
	const [moveError, setMoveError] = useState<string | null>(null);

	useEffect(() => {
		setEditName(bot.name);
		setEditEntrypoint(bot.entrypoint);
		setEditStartCommand(bot.startCommand ?? "");
		setEditBranch(bot.gitBranch ?? "");
		setEditPolicy(bot.restartPolicy);
		setEditSyncEnv(bot.syncEnvFile);
		setTargetServerId(bot.serverId ?? "");
	}, [
		bot.id,
		bot.name,
		bot.entrypoint,
		bot.startCommand,
		bot.gitBranch,
		bot.restartPolicy,
		bot.syncEnvFile,
		bot.serverId,
	]);

	const moveServer = async () => {
		const nextId = targetServerId || null;
		const currentId = bot.serverId ?? null;
		if (nextId === currentId || movingServer) return;
		setMovingServer(true);
		setMoveError(null);
		setMoveNotice(null);
		try {
			const moved = await api.moveBot(bot.id, nextId);
			onChanged(moved);
			setMoveNotice(
				`Moved to ${moved.serverName ?? "Primary Server (Local)"}.`,
			);
		} catch (cause) {
			setMoveError(
				cause instanceof ApiError
					? cause.message
					: "Could not move service to selected server",
			);
		} finally {
			setMovingServer(false);
		}
	};

	const meta = STATUS_META[bot.status] ?? STATUS_META.stopped;
	const canStart = bot.status === "stopped" || bot.status === "error";
	const canStop = bot.status === "running" || bot.status === "starting";
	const started = formatUptime(bot.startedAt);
	const created = formatRelative(bot.createdAt);
	const lastStarted = formatRelative(bot.startedAt);

	useEffect(() => {
		if (tab !== "logs") return;
		let stopped = false;
		let timer: ReturnType<typeof setTimeout> | undefined;

		const tick = async () => {
			try {
				const page = await api.logs(bot.id, cursor.current);
				if (stopped) return;
				cursor.current = page.cursor;
				if (page.content) {
					setLogs((previous) => (previous + page.content).slice(-200_000));
					if (autoScroll) {
						requestAnimationFrame(() => {
							if (logView.current) {
								logView.current.scrollTop = logView.current.scrollHeight;
							}
						});
					}
				}
			} catch {
				// Keep polling; the main view already shows connection issues.
			}
			if (!stopped) timer = setTimeout(tick, 1500);
		};

		void tick();
		return () => {
			stopped = true;
			if (timer) clearTimeout(timer);
		};
	}, [tab, bot.id, autoScroll]);

	const run = async (kind: string, call: () => Promise<Bot>) => {
		if (action) return;
		setAction(kind);
		setActionError(null);
		try {
			onChanged(await call());
		} catch (cause) {
			setActionError(
				cause instanceof ApiError ? cause.message : "The action failed",
			);
		} finally {
			setAction(null);
		}
	};

	const remove = async () => {
		if (action) return;
		setAction("delete");
		setActionError(null);
		try {
			await api.deleteBot(bot.id);
			setConfirmDelete(false);
			onRemoved(bot.id);
		} catch (cause) {
			setActionError(
				cause instanceof ApiError
					? cause.message
					: "Could not delete the service",
			);
			setConfirmDelete(false);
		} finally {
			setAction(null);
		}
	};

	const saveSettings = async (event: FormEvent) => {
		event.preventDefault();
		if (savingSettings) return;
		setSavingSettings(true);
		setSettingsError(null);
		setSettingsSaved(false);
		try {
			const updated = await api.updateBot(bot.id, {
				name: editName.trim(),
				entrypoint: editEntrypoint.trim(),
				startCommand: editStartCommand.trim(),
				syncEnvFile: editSyncEnv,
				restartPolicy: editPolicy,
				...(bot.sourceType === "git" ? { gitBranch: editBranch.trim() } : {}),
			});
			onChanged(updated);
			setSettingsSaved(true);
			window.setTimeout(() => setSettingsSaved(false), 2200);
		} catch (cause) {
			setSettingsError(
				cause instanceof ApiError ? cause.message : "Could not save settings",
			);
		} finally {
			setSavingSettings(false);
		}
	};

	const copyLogs = async () => {
		if (!logs) return;
		try {
			await navigator.clipboard.writeText(logs);
		} catch {
			return;
		}
		setCopiedLogs(true);
		window.setTimeout(() => setCopiedLogs(false), 1800);
	};

	const clearBotLogs = async () => {
		try {
			await api.clearLogs(bot.id);
			setLogs("");
			cursor.current = 0;
		} catch (cause) {
			setActionError(
				cause instanceof ApiError ? cause.message : "Could not clear logs",
			);
		}
	};

	const visibleLogs = logQuery.trim()
		? logs
				.split("\n")
				.filter((line) =>
					line.toLowerCase().includes(logQuery.trim().toLowerCase()),
				)
				.join("\n")
		: logs;

	const renderAction = (
		kind: string,
		label: string,
		call: () => Promise<Bot>,
		icon: ReactNode,
		variant: "primary" | "secondary" | "gradient" = "secondary",
	) => (
		<Button
			size="sm"
			variant={variant}
			disabled={Boolean(action)}
			busy={action === kind}
			onClick={() => run(kind, call)}
		>
			{action === kind ? null : icon}
			{label}
		</Button>
	);

	return (
		<>
			<aside
				className={cx(
					"fixed inset-y-0 right-0 z-40 flex w-full min-w-0 animate-slide-in-right flex-col overflow-hidden border-l border-white/[0.08] bg-[#0b0c12] shadow-[-32px_0_80px_-24px_rgba(0,0,0,0.9)] transition-[width] duration-300 ease-out-expo xl:relative xl:z-auto xl:shrink-0 xl:shadow-none",
					expanded ? "sm:w-[760px] xl:w-[680px]" : "sm:w-[460px] xl:w-[460px]",
				)}
			>
				<span
					aria-hidden
					className="pointer-events-none absolute inset-x-10 top-0 z-10 h-px bg-gradient-to-r from-transparent via-violet-400/55 to-transparent"
				/>

				{/* Panel Header */}
				<div className="flex h-14 shrink-0 items-center gap-2.5 border-b border-white/[0.06] px-4">
					<RuntimeBadge runtime={bot.runtime} />
					<div className="min-w-0 flex-1">
						<div className="flex items-center gap-2">
							<h2 className="truncate text-[13.5px] font-semibold text-zinc-100">
								{bot.name}
							</h2>
							<PrivateVaultBadge compact />
						</div>
						<div className="mt-0.5 flex items-center gap-2">
							<StatusBadge status={bot.status} />
							<span className="truncate font-mono text-[10.5px] text-zinc-500">
								{bot.entrypoint}
							</span>
						</div>
					</div>
					<IconButton
						label={expanded ? "Restore panel width" : "Expand panel"}
						className="hidden sm:inline-flex"
						onClick={() => setExpanded((v) => !v)}
					>
						{expanded ? (
							<Minimize2 className="size-3.5" />
						) : (
							<Maximize2 className="size-3.5" />
						)}
					</IconButton>
					<IconButton label="Close panel" onClick={onClose}>
						<X className="size-4" />
					</IconButton>
				</div>

				{/* Navigation Tabs */}
				<div className="flex shrink-0 items-center gap-4 overflow-x-auto border-b border-white/[0.06] px-4">
					{TABS.map((item) => (
						<button
							key={item.id}
							type="button"
							onClick={() => setTab(item.id)}
							aria-current={tab === item.id ? "true" : undefined}
							className={cx(
								"relative shrink-0 py-2.5 text-xs font-medium whitespace-nowrap transition-colors duration-200",
								tab === item.id
									? "text-zinc-50"
									: "text-zinc-500 hover:text-zinc-200",
							)}
						>
							<span className="inline-flex items-center gap-1.5">
								{item.label}
								{item.id === "variables" ? (
									<span className="rounded-full border border-white/[0.08] bg-white/[0.04] px-1.5 py-px font-mono text-[9.5px] text-zinc-400">
										{bot.variableCount}
									</span>
								) : null}
							</span>
							<span
								aria-hidden
								className={cx(
									"absolute inset-x-0 -bottom-px h-[2px] origin-left rounded-full bg-gradient-to-r from-violet-400 to-fuchsia-400 transition-transform duration-300 ease-out-expo",
									tab === item.id ? "scale-x-100" : "scale-x-0",
								)}
							/>
						</button>
					))}
				</div>

				{/* Action Bar */}
				<div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-white/[0.06] bg-[#0a0b10] px-4 py-2.5">
					{canStart
						? renderAction(
								"start",
								"Start",
								() => api.startBot(bot.id),
								<Play className="size-3.5" />,
								"primary",
							)
						: null}
					{canStop
						? renderAction(
								"stop",
								"Stop",
								() => api.stopBot(bot.id),
								<Square className="size-3.5" />,
							)
						: null}
					{renderAction(
						"restart",
						"Restart",
						() => api.restartBot(bot.id),
						<RotateCw className="size-3.5" />,
					)}
					{bot.sourceType === "git"
						? renderAction(
								"upgrade",
								"Upgrade",
								() => api.upgradeBot(bot.id),
								<ArrowUpCircle className="size-3.5" />,
								"gradient",
							)
						: null}
					<Button
						size="sm"
						variant="danger"
						className="ml-auto"
						disabled={Boolean(action)}
						busy={action === "delete"}
						onClick={() => setConfirmDelete(true)}
					>
						{action === "delete" ? null : <Trash2 className="size-3.5" />}
						Delete
					</Button>
				</div>

				{actionError ? (
					<p className="shrink-0 animate-slide-down border-b border-rose-500/15 bg-rose-500/[0.07] px-4 py-2 text-[11px] text-rose-300">
						{actionError}
					</p>
				) : null}

				{/* Tab Body */}
				<div key={tab} className="flex min-h-0 flex-1 flex-col animate-fade-in">
					{tab === "logs" ? (
						<div className="flex min-h-0 flex-1 flex-col">
							<div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] bg-[#090a0e] px-4 py-2 text-[10.5px] text-zinc-500">
								<span className="inline-flex items-center gap-1.5">
									{bot.status === "running" ? (
										<>
											<span className="relative flex size-1.5">
												<span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-400 opacity-60" />
												<span className="relative inline-flex size-1.5 rounded-full bg-emerald-400" />
											</span>
											<span className="text-zinc-300">Live tail</span>
										</>
									) : (
										<>
											<Terminal className="size-3" /> Last output
										</>
									)}
									<span className="text-zinc-700">·</span>
									<span className="inline-flex items-center gap-1 text-emerald-300/85">
										<ShieldCheck className="size-3" /> Secrets redacted
									</span>
								</span>
								<span className="font-mono text-[10px]">
									{logs ? formatBytes(logs.length) : "0 B"}
								</span>
							</div>

							<div className="flex shrink-0 items-center gap-1.5 border-b border-white/[0.05] bg-[#0a0b10] px-3 py-1.5">
								<div className="relative flex-1">
									<Search className="pointer-events-none absolute left-2.5 top-1/2 size-3 -translate-y-1/2 text-zinc-600" />
									<input
										value={logQuery}
										onChange={(event) => setLogQuery(event.target.value)}
										placeholder="Filter log lines…"
										className="h-7 w-full rounded-md border border-white/[0.07] bg-[#07080c] pl-7 pr-2 font-mono text-[11px] text-zinc-200 placeholder:text-zinc-600 focus:border-violet-400/50 focus:outline-none"
									/>
								</div>
								<IconButton
									label={autoScroll ? "Pause auto-scroll" : "Resume auto-scroll"}
									onClick={() => setAutoScroll((v) => !v)}
									className={autoScroll ? "text-violet-300" : "text-zinc-500"}
								>
									{autoScroll ? (
										<Pause className="size-3.5" />
									) : (
										<Play className="size-3.5" />
									)}
								</IconButton>
								<IconButton
									label="Copy logs"
									disabled={!logs}
									onClick={() => void copyLogs()}
								>
									{copiedLogs ? (
										<Check className="size-3.5 text-emerald-300" />
									) : (
										<Copy className="size-3.5" />
									)}
								</IconButton>
								<IconButton
									label="Clear logs"
									danger
									disabled={!logs}
									onClick={() => void clearBotLogs()}
								>
									<Trash2 className="size-3.5" />
								</IconButton>
							</div>

							<pre
								ref={logView}
								className="min-h-0 flex-1 overflow-auto bg-[#07080b] p-4 font-mono text-[11.5px] leading-[1.7] whitespace-pre-wrap break-words text-zinc-300"
							>
								{visibleLogs ||
									(logQuery
										? "No log lines match your filter."
										: bot.status === "stopped"
											? "No output has been captured for this service yet."
											: "Waiting for output…")}
							</pre>
						</div>
					) : tab === "terminal" ? (
						<BotTerminal bot={bot} />
					) : tab === "variables" ? (
						<VariablesManager bot={bot} onChanged={onChanged} />
					) : tab === "settings" ? (
						<div className="flex flex-col gap-5 overflow-y-auto p-4">
							<form
								onSubmit={saveSettings}
								className="flex flex-col gap-4 rounded-xl border border-white/[0.08] bg-[#0d0e14] p-4"
							>
								<div>
									<h3 className="text-[13px] font-semibold text-zinc-100">
										Service Configuration
									</h3>
									<p className="mt-0.5 text-[11px] text-zinc-500">
										Restart the service for entrypoint or command changes to
										take effect.
									</p>
								</div>

								<Field label="Service Name">
									<Input
										value={editName}
										onChange={(event) => setEditName(event.target.value)}
										maxLength={80}
									/>
								</Field>
								<Field label="Entrypoint">
									<Input
										value={editEntrypoint}
										onChange={(event) => setEditEntrypoint(event.target.value)}
										className="font-mono text-xs"
									/>
								</Field>
								<Field
									label="Start Command"
									hint="Leave blank to use default runtime command"
								>
									<Input
										value={editStartCommand}
										onChange={(event) =>
											setEditStartCommand(event.target.value)
										}
										placeholder="Optional override command"
										className="font-mono text-xs"
									/>
								</Field>
								{bot.sourceType === "git" ? (
									<Field label="Git Branch">
										<Input
											value={editBranch}
											onChange={(event) => setEditBranch(event.target.value)}
											placeholder="main"
											className="font-mono text-xs"
										/>
									</Field>
								) : null}
								<Field label="Restart Policy">
									<Segmented
										value={editPolicy}
										onChange={setEditPolicy}
										options={[
											{ value: "on-failure", label: "On Failure" },
											{ value: "always", label: "Always" },
											{ value: "never", label: "Never" },
										]}
									/>
								</Field>
								<label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-white/[0.07] bg-[#090a0f] px-3 py-2.5">
									<input
										type="checkbox"
										checked={editSyncEnv}
										onChange={(event) => setEditSyncEnv(event.target.checked)}
										className="mt-0.5 size-3.5 rounded border-white/20 accent-violet-500"
									/>
									<span className="text-[11px] leading-relaxed text-zinc-400">
										<strong className="font-medium text-zinc-200">
											Runtime .env bridge
										</strong>{" "}
										— Syncs variables into an ephemeral{" "}
										<code className="font-mono text-zinc-300">0600</code>{" "}
										<code className="font-mono text-zinc-300">.env</code> while
										running and zero-shreds it when stopped or deleted.
									</span>
								</label>

								{settingsError ? <ErrorNote>{settingsError}</ErrorNote> : null}
								{settingsSaved ? (
									<p className="flex items-center gap-1.5 text-[11.5px] text-emerald-300">
										<Check className="size-3.5" /> Settings updated.
									</p>
								) : null}

								<div className="flex justify-end">
									<Button
										type="submit"
										variant="secondary"
										busy={savingSettings}
										disabled={!editName.trim() || !editEntrypoint.trim()}
									>
										Save Configuration
									</Button>
								</div>
							</form>

							{/* Move Service to Another Server */}
							<div className="rounded-xl border border-white/[0.08] bg-[#0d0e14] p-4">
								<div className="flex items-center gap-2">
									<Server className="size-4 text-sky-300" />
									<h3 className="text-[13px] font-semibold text-zinc-100">
										Move to Another Server
									</h3>
								</div>
								<p className="mt-1 text-[11.5px] leading-relaxed text-zinc-500">
									Transfers your source code and encrypted vault variables to
									another node, removes the old server copy, and restarts
									automatically if currently running.
								</p>
								<div className="mt-3 flex flex-col gap-2.5 sm:flex-row">
									<select
										value={targetServerId}
										onChange={(event) => {
											setTargetServerId(event.target.value);
											setMoveError(null);
											setMoveNotice(null);
										}}
										className="h-9 flex-1 rounded-lg border border-white/[0.09] bg-[#090a0f] px-3 text-xs text-zinc-100 focus:border-violet-400/60 focus:outline-none"
									>
										<option value="">
											Primary Server (Local)
											{!bot.serverId ? " (current)" : ""}
										</option>
										{servers.map((srv) => (
											<option
												key={srv.id}
												value={srv.id}
												disabled={srv.id !== bot.serverId && srv.status !== "online"}
											>
												{srv.name} ({srv.status})
												{srv.id === bot.serverId ? " (current)" : ""}
											</option>
										))}
									</select>
									<Button
										type="button"
										variant="primary"
										busy={movingServer}
										disabled={(targetServerId || null) === (bot.serverId ?? null)}
										onClick={() => void moveServer()}
									>
										<ArrowLeftRight className="size-3.5" />
										{movingServer ? "Moving…" : "Move Service"}
									</Button>
								</div>
								{moveError ? (
									<div className="mt-2.5">
										<ErrorNote>{moveError}</ErrorNote>
									</div>
								) : null}
								{moveNotice ? (
									<p className="mt-2.5 flex items-center gap-1.5 text-[11.5px] text-emerald-300">
										<Check className="size-3.5" /> {moveNotice}
									</p>
								) : null}
							</div>

							<div className="rounded-xl border border-rose-500/25 bg-rose-500/[0.05] p-4">
								<h3 className="text-[13px] font-semibold text-rose-200">
									Danger Zone — Secure Shred & Delete
								</h3>
								<p className="mt-1 text-[11.5px] leading-relaxed text-zinc-400">
									Stops the service, kills active terminals, zero-shreds any{" "}
									<code className="font-mono text-zinc-300">.env</code>, key,
									and log files on disk, and permanently removes all encrypted
									records from the vault.
								</p>
								<div className="mt-3">
									<Button
										variant="danger"
										size="sm"
										disabled={Boolean(action)}
										onClick={() => setConfirmDelete(true)}
									>
										<Trash2 className="size-3.5" /> Delete & Shred Service
									</Button>
								</div>
							</div>
						</div>
					) : (
						<div className="flex flex-col gap-5 overflow-y-auto p-4">
							<div
								className={cx(
									"rounded-xl border p-3.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.04)] transition-all duration-300",
									meta.banner,
								)}
							>
								<div className="flex items-center gap-2">
									<span className="relative flex size-1.5 shrink-0">
										{bot.status === "running" ? (
											<span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-400 opacity-60" />
										) : null}
										<span
											className={cx(
												"relative inline-flex size-1.5 rounded-full",
												meta.dot,
											)}
										/>
									</span>
									<p className="text-xs font-medium text-zinc-100">
										{meta.label}
									</p>
									{bot.status === "running" && started ? (
										<span className="ml-auto font-mono text-[10.5px] text-zinc-400">
											up {started}
										</span>
									) : null}
								</div>
								<p className="mt-1 pl-3.5 text-[11px] leading-relaxed text-zinc-400">
									{STATUS_SUBTITLE[bot.status]}
								</p>
							</div>

							{bot.lastError ? (
								<section>
									<SectionLabel>Crash output (redacted)</SectionLabel>
									<pre className="mt-2 max-h-44 overflow-auto rounded-lg border border-rose-500/20 bg-rose-500/[0.06] p-3 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-words text-rose-200/90">
										{bot.lastError}
									</pre>
								</section>
							) : null}

							<section>
								<SectionLabel>Service Details</SectionLabel>
								<dl className="mt-2 overflow-hidden rounded-xl border border-white/[0.07] bg-[#0d0e14]">
									<Row label="Server">
										<span className="inline-flex items-center gap-2">
											<span className="font-medium text-sky-200">
												{bot.serverName ?? "Primary Server (Local)"}
											</span>
											{servers.length > 0 ? (
												<button
													type="button"
													onClick={() => setTab("settings")}
													className="rounded border border-white/[0.08] bg-white/[0.04] px-1.5 py-0.5 text-[10px] font-medium text-zinc-300 transition-colors hover:border-sky-400/35 hover:text-sky-200"
												>
													Move
												</button>
											) : null}
										</span>
									</Row>
									<Row label="Runtime">{RUNTIME_META[bot.runtime].label}</Row>
									<Row label="Entrypoint">
										<span className="font-mono">{bot.entrypoint}</span>
									</Row>
									{bot.startCommand ? (
										<Row label="Start command">
											<span className="font-mono">{bot.startCommand}</span>
										</Row>
									) : null}
									<Row label="Source">
										{bot.sourceType === "git" ? (
											<span className="inline-flex min-w-0 items-center gap-1.5">
												<GitBranch className="size-3 shrink-0 text-zinc-500" />
												<span className="truncate" title={bot.gitUrl ?? ""}>
													{repoLabel(bot.gitUrl)}
												</span>
												{bot.gitBranch ? (
													<span className="shrink-0 rounded border border-white/[0.08] px-1.5 py-px font-mono text-[10px] text-zinc-400">
														{bot.gitBranch}
													</span>
												) : null}
											</span>
										) : (
											<span className="inline-flex items-center gap-1.5">
												<Upload className="size-3 text-zinc-500" /> Uploaded files
											</span>
										)}
									</Row>
									{bot.sourceType === "git" ? (
										<Row label="Git credentials">
											{bot.hasSshKey ? (
												<span className="text-emerald-300">
													Encrypted SSH deploy key
												</span>
											) : bot.hasGitToken ? (
												<span className="text-emerald-300">
													Encrypted HTTPS token
												</span>
											) : (
												<span className="text-zinc-500">Public access</span>
											)}
										</Row>
									) : null}
									<Row label="Restart policy">
										<span className="font-mono">{bot.restartPolicy}</span>
										{bot.restartCount > 0 ? (
											<span className="ml-1.5 text-zinc-500">
												({bot.restartCount}x)
											</span>
										) : null}
									</Row>
									{bot.pid ? (
										<Row label="Process">
											<span className="font-mono">
												PID {bot.pid}
												{bot.memoryBytes
													? ` · ${formatBytes(bot.memoryBytes)}`
													: ""}
											</span>
										</Row>
									) : null}
									<Row label="Created">{created ?? "just now"}</Row>
									{lastStarted ? (
										<Row label="Last started">{lastStarted}</Row>
									) : null}
									{bot.exitCode !== null ? (
										<Row label="Exit code">
											<span
												className={
													bot.exitCode === 0 ? "text-zinc-300" : "text-rose-300"
												}
											>
												{bot.exitCode}
											</span>
										</Row>
									) : null}
								</dl>
							</section>

							<section>
								<SectionLabel>Security & Encryption</SectionLabel>
								<div className="mt-2 rounded-xl border border-violet-400/20 bg-violet-500/[0.05] p-3.5">
									<div className="flex items-center justify-between gap-2">
										<span className="flex items-center gap-2 text-[12px] font-medium text-violet-100">
											<ShieldCheck className="size-4 text-violet-300" />
											Private Vault Active
										</span>
										<button
											type="button"
											onClick={() => setTab("variables")}
											className="inline-flex items-center gap-1 rounded-full border border-violet-400/30 bg-violet-500/15 px-2.5 py-0.5 text-[10.5px] font-medium text-violet-200 transition-colors hover:bg-violet-500/25"
										>
											<Lock className="size-2.5" />
											{bot.variableCount} variable
											{bot.variableCount === 1 ? "" : "s"}
										</button>
									</div>
									<p className="mt-2 text-[11px] leading-relaxed text-zinc-400">
										Encrypted with AES-256-GCM · Directory mode 0700 · Zero disk{" "}
										<code className="font-mono text-zinc-300">.env</code> ·
										Redacted in all logs
									</p>
								</div>
							</section>
						</div>
					)}
				</div>
			</aside>

			<ConfirmDialog
				open={confirmDelete}
				title={`Delete "${bot.name}"?`}
				description="This will stop the running process, terminate active terminal sessions, zero-shred any sensitive files or logs on disk, and permanently delete its encrypted vault records."
				confirmLabel="Delete & Shred Service"
				danger
				busy={action === "delete"}
				onConfirm={() => void remove()}
				onCancel={() => setConfirmDelete(false)}
			/>
		</>
	);
};
