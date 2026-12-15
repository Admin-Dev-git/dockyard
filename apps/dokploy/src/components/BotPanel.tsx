import { useEffect, useRef, useState, type ReactNode } from "react";
import {
	ArrowUpCircle,
	Clock,
	GitBranch,
	Play,
	RotateCw,
	Square,
	Terminal,
	Trash2,
	Upload,
	X,
} from "lucide-react";
import { api, ApiError } from "../api";
import type { Bot } from "../types";
import {
	cx,
	formatBytes,
	formatRelative,
	formatUptime,
} from "../format";
import { RUNTIME_META, STATUS_META, STATUS_SUBTITLE } from "../runtime";
import { BotTerminal } from "./BotTerminal";
import { Button, IconButton, RuntimeBadge, StatusBadge } from "./ui";

type Tab = "overview" | "logs" | "terminal" | "variables";

const TABS: { id: Tab; label: string }[] = [
	{ id: "overview", label: "Overview" },
	{ id: "logs", label: "Logs" },
	{ id: "terminal", label: "Terminal" },
	{ id: "variables", label: "Variables" },
];

const parseEnv = (text: string) =>
	text
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line.length > 0 && !line.startsWith("#"))
		.map((line) => {
			const index = line.indexOf("=");
			return index === -1
				? ([line, ""] as const)
				: ([line.slice(0, index), line.slice(index + 1)] as const);
		});

const SectionLabel = ({ children }: { children: ReactNode }) => (
	<h3 className="text-[10.5px] font-medium uppercase tracking-[0.12em] text-zinc-600">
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
	<div className="flex items-start justify-between gap-4 border-b border-white/[0.04] px-3 py-2.5 transition-colors duration-200 last:border-0 hover:bg-white/[0.025]">
		<span className="shrink-0 text-[11.5px] text-zinc-500">{label}</span>
		<span className="min-w-0 text-right text-[11.5px] text-zinc-300">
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
	onClose,
	onChanged,
	onRemoved,
}: {
	bot: Bot;
	onClose: () => void;
	onChanged: (bot: Bot) => void;
	onRemoved: (id: string) => void;
}) => {
	const [tab, setTab] = useState<Tab>(() =>
		bot.status === "running" || bot.status === "starting" ? "logs" : "overview",
	);
	const [action, setAction] = useState<string | null>(null);
	const [actionError, setActionError] = useState<string | null>(null);
	const [logs, setLogs] = useState("");
	const cursor = useRef(0);
	const logView = useRef<HTMLPreElement>(null);

	const meta = STATUS_META[bot.status] ?? STATUS_META.stopped;
	const canStart = bot.status === "stopped" || bot.status === "error";
	const canStop = bot.status === "running" || bot.status === "starting";
	const envEntries = parseEnv(bot.env);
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
					const view = logView.current;
					const pinned =
						!view ||
						view.scrollHeight - view.scrollTop - view.clientHeight < 80;
					setLogs((previous) => (previous + page.content).slice(-200_000));
					if (pinned) {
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
	}, [tab, bot.id]);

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
		if (
			!window.confirm(
				`Delete “${bot.name}”? This stops the service and deletes its files and logs.`,
			)
		) {
			return;
		}
		setAction("delete");
		setActionError(null);
		try {
			await api.deleteBot(bot.id);
			onRemoved(bot.id);
		} catch (cause) {
			setActionError(
				cause instanceof ApiError ? cause.message : "Could not delete the service",
			);
		} finally {
			setAction(null);
		}
	};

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
		<aside className="fixed inset-y-0 right-0 z-40 flex w-full min-w-0 animate-slide-in-right flex-col overflow-hidden border-l border-white/[0.08] bg-[#0a0a0d] shadow-[-32px_0_80px_-24px_rgba(0,0,0,0.85)] sm:w-[420px] xl:relative xl:z-auto xl:w-[420px] xl:shrink-0 xl:border-l xl:border-white/[0.07] xl:shadow-none">
			<span
				aria-hidden
				className="pointer-events-none absolute inset-x-10 top-0 z-10 h-px bg-gradient-to-r from-transparent via-violet-400/50 to-transparent"
			/>
			<div className="flex h-14 shrink-0 items-center gap-2.5 border-b border-white/[0.06] px-4">
				<RuntimeBadge runtime={bot.runtime} />
				<div className="min-w-0 flex-1">
					<h2 className="truncate text-[13px] font-semibold text-zinc-100">
						{bot.name}
					</h2>
					<div className="mt-0.5 flex items-center gap-2">
						<StatusBadge status={bot.status} />
						<span className="truncate font-mono text-[10.5px] text-zinc-600">
							{bot.entrypoint}
						</span>
					</div>
				</div>
				<IconButton label="Close panel" onClick={onClose}>
					<X className="size-4" />
				</IconButton>
			</div>

			<div className="flex shrink-0 items-center gap-4 overflow-x-auto border-b border-white/[0.06] px-4">
				{TABS.map((item) => (
					<button
						key={item.id}
						type="button"
						onClick={() => setTab(item.id)}
						aria-current={tab === item.id ? "true" : undefined}
						className={cx(
							"relative shrink-0 py-2.5 text-xs font-medium whitespace-nowrap transition-all duration-200 ease-out-expo hover:-translate-y-px focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-violet-400/60 active:translate-y-0",
							tab === item.id
								? "text-zinc-50"
								: "text-zinc-500 hover:text-zinc-200",
						)}
					>
						{item.label}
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

			<div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-white/[0.06] px-4 py-2.5">
				{canStart
					? renderAction(
							"start",
							"Start",
							() => api.startBot(bot.id),
							<Play className="size-3.5 transition-transform duration-200 group-hover/btn:scale-110" />,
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
					<RotateCw className="size-3.5 transition-transform duration-300 ease-out-expo group-hover/btn:rotate-180" />,
				)}
				{bot.sourceType === "git"
					? renderAction(
							"upgrade",
							"Upgrade",
							() => api.upgradeBot(bot.id),
							<ArrowUpCircle className="size-3.5 transition-transform duration-300 ease-out-expo group-hover/btn:-translate-y-0.5" />,
							"gradient",
						)
					: null}
				<Button
					size="sm"
					variant="danger"
					className="ml-auto"
					disabled={Boolean(action)}
					busy={action === "delete"}
					onClick={remove}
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

			<div key={tab} className="flex min-h-0 flex-1 flex-col animate-fade-in">
				{tab === "logs" ? (
					<div className="flex min-h-0 flex-1 flex-col">
					<div className="flex h-8 shrink-0 items-center justify-between border-b border-white/[0.04] px-4 text-[10px] text-zinc-600">
						<span className="inline-flex items-center gap-1.5">
							{bot.status === "running" ? (
								<>
									<span className="relative flex size-1.5">
										<span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-400 opacity-60" />
										<span className="relative inline-flex size-1.5 rounded-full bg-emerald-400" />
									</span>
									Live tail
								</>
							) : (
								<>
									<Terminal className="size-3" /> Last output
								</>
							)}
						</span>
						<span>{logs ? formatBytes(logs.length) + " · bot.log" : "bot.log"}</span>
					</div>
					<pre
						ref={logView}
						className="min-h-0 flex-1 overflow-auto bg-[#080809] p-4 font-mono text-[11.5px] leading-[1.7] whitespace-pre-wrap break-words text-zinc-400"
					>
						{logs ||
							(bot.status === "stopped"
								? "No output has been captured for this service yet."
								: "Waiting for output…")}
					</pre>
				</div>
			) : tab === "terminal" ? (
				<BotTerminal bot={bot} />
			) : tab === "variables" ? (
				<div className="flex flex-col gap-4 overflow-y-auto p-4">
					<p className="text-[11px] leading-relaxed text-zinc-500">
						Environment variables are injected into the process on every
						start. Only the keys you define here are passed to the service.
					</p>
					{envEntries.length === 0 ? (
						<div className="flex flex-col items-center gap-1 rounded-lg border border-dashed border-white/[0.07] px-4 py-8 text-center">
							<p className="text-xs font-medium text-zinc-400">
								No variables
							</p>
							<p className="max-w-[240px] text-[11px] leading-relaxed text-zinc-600">
								Add KEY=value lines when creating a service to expose
								configuration.
							</p>
						</div>
					) : (
						<div className="divide-y divide-white/[0.04] overflow-hidden rounded-lg border border-white/[0.06] bg-white/[0.01]">
							{envEntries.map(([key, value]) => (
								<div
									key={key}
									className="flex flex-col gap-0.5 px-3 py-2.5 transition-colors duration-200 hover:bg-white/[0.025] sm:flex-row sm:items-center sm:justify-between sm:gap-4"
								>
									<span className="break-all font-mono text-[11px] text-zinc-500">
										{key}
									</span>
									<span className="break-all text-right font-mono text-[11px] text-zinc-300">
										{value || "—"}
									</span>
								</div>
							))}
						</div>
					)}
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
								<span className="ml-auto font-mono text-[10.5px] text-zinc-500">
									up {started}
								</span>
							) : null}
						</div>
						<p className="mt-1 pl-3.5 text-[11px] leading-relaxed text-zinc-500">
							{STATUS_SUBTITLE[bot.status]}
						</p>
					</div>

					{bot.lastError ? (
						<section>
							<SectionLabel>Crash output</SectionLabel>
							<pre className="mt-2 max-h-44 overflow-auto rounded-md border border-rose-500/15 bg-rose-500/[0.05] p-3 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-words text-rose-200/90">
								{bot.lastError}
							</pre>
						</section>
					) : null}

					<section>
						<SectionLabel>Details</SectionLabel>
						<dl className="mt-2 overflow-hidden rounded-lg border border-white/[0.06] bg-white/[0.01]">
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
										<GitBranch className="size-3 shrink-0 text-zinc-600" />
										<span className="truncate" title={bot.gitUrl ?? ""}>
											{repoLabel(bot.gitUrl)}
										</span>
										{bot.gitBranch ? (
											<span className="shrink-0 rounded border border-white/[0.07] px-1 py-px font-mono text-[10px] text-zinc-500">
												{bot.gitBranch}
											</span>
										) : null}
									</span>
								) : (
									<span className="inline-flex items-center gap-1.5">
										<Upload className="size-3 text-zinc-600" /> Uploaded files
									</span>
								)}
							</Row>
							{bot.sourceType === "git" ? (
								<Row label="SSH key">
									{bot.hasSshKey ? (
										<span className="text-emerald-300/90">Private key on file</span>
									) : (
										<span className="text-zinc-500">Not configured</span>
									)}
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
						<div className="flex items-center justify-between">
							<SectionLabel>Environment</SectionLabel>
							<button
								type="button"
								onClick={() => setTab("variables")}
								className="rounded-full border border-violet-400/20 bg-violet-400/[0.07] px-2 py-0.5 text-[10.5px] font-medium text-violet-300 transition-all duration-200 ease-out-expo hover:-translate-y-px hover:border-violet-400/40 hover:bg-violet-400/[0.14] hover:text-violet-100 hover:shadow-[0_8px_18px_-8px_rgba(139,92,246,0.7)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-400/60 active:translate-y-0 active:scale-95"
							>
								{envEntries.length
									? `${envEntries.length} variable${envEntries.length === 1 ? "" : "s"}`
									: "None set"}
							</button>
						</div>
						<p className="mt-2 flex items-center gap-1.5 text-[11px] leading-relaxed text-zinc-600">
							<Clock className="size-3" />
							Variables stay with the service and apply on each start.
						</p>
					</section>
				</div>
				)}
			</div>
		</aside>
	);
};
