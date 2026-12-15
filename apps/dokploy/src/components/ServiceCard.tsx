import {
	useState,
	type CSSProperties,
	type KeyboardEvent,
	type MouseEvent,
	type ReactNode,
} from "react";
import {
	Clock,
	GitBranch,
	KeyRound,
	Loader2,
	Lock,
	Play,
	RotateCw,
	Server,
	ShieldCheck,
	Square,
	Upload,
} from "lucide-react";
import { api, ApiError } from "../api";
import type { Bot } from "../types";
import { cx, formatBytes, formatRelative, formatUptime } from "../format";
import { RUNTIME_META } from "../runtime";
import { RuntimeBadge, StatusBadge } from "./ui";

const repoLabel = (url: string | null) => {
	if (!url) return "Git repository";
	return url
		.replace(/^https?:\/\//, "")
		.replace(/^(?:git\+)?ssh:\/\/(?:[^@/]+@)?/, "")
		.replace(/^[A-Za-z0-9._-]+@([A-Za-z0-9.-]+):/, "$1/")
		.replace(/\.git$/, "");
};

const activity = (bot: Bot) => {
	if (bot.status === "running") {
		return `Online · ${formatUptime(bot.startedAt) ?? "just started"}`;
	}
	if (bot.status === "starting") return "Deploying service…";
	if (bot.status === "error") return "Process crashed";
	if (bot.exitCode !== null) return `Offline · exit ${bot.exitCode}`;
	return "Offline";
};

type QuickTone = "emerald" | "rose" | "violet";

const QUICK_TONES: Record<QuickTone, string> = {
	emerald:
		"text-emerald-300/90 hover:border-emerald-400/35 hover:bg-emerald-400/[0.14] hover:text-emerald-200 hover:shadow-[0_8px_20px_-8px_rgba(52,211,153,0.6)] focus-visible:outline-emerald-400/60",
	rose: "hover:border-rose-400/30 hover:bg-rose-500/[0.14] hover:text-rose-200 hover:shadow-[0_8px_20px_-8px_rgba(244,63,94,0.55)] focus-visible:outline-rose-400/60",
	violet:
		"hover:border-violet-400/35 hover:bg-violet-400/[0.14] hover:text-violet-200 hover:shadow-[0_8px_20px_-8px_rgba(139,92,246,0.6)] focus-visible:outline-violet-400/60",
};

export const QuickAction = ({
	label,
	busy,
	tone,
	onClick,
	children,
}: {
	label: string;
	busy: boolean;
	tone?: QuickTone;
	onClick: (event: MouseEvent<HTMLButtonElement>) => void;
	children: ReactNode;
}) => (
	<button
		type="button"
		title={label}
		aria-label={label}
		disabled={busy}
		onClick={onClick}
		className={cx(
			"flex size-7 items-center justify-center rounded-lg border border-white/[0.08] bg-white/[0.03] text-zinc-400 shadow-[inset_0_1px_0_rgba(255,255,255,0.05)] transition-all duration-200 ease-out-expo hover:scale-110 hover:text-zinc-50 focus-visible:outline-2 focus-visible:outline-offset-2 active:scale-90 disabled:opacity-50 disabled:hover:scale-100",
			tone ? QUICK_TONES[tone] : "hover:border-white/[0.16]",
		)}
	>
		{busy ? <Loader2 className="size-3.5 animate-spin" /> : children}
	</button>
);

export const ServiceCard = ({
	bot,
	selected,
	onSelect,
	onChanged,
	style,
	className,
}: {
	bot: Bot;
	selected: boolean;
	onSelect: () => void;
	onChanged: (bot: Bot) => void;
	style?: CSSProperties;
	className?: string;
}) => {
	const [action, setAction] = useState<string | null>(null);
	const [actionError, setActionError] = useState<string | null>(null);

	const meta = RUNTIME_META[bot.runtime];
	const canStart = bot.status === "stopped" || bot.status === "error";
	const canStop = bot.status === "running" || bot.status === "starting";
	const created = formatRelative(bot.createdAt);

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

	const quick = (
		event: MouseEvent<HTMLButtonElement>,
		kind: string,
		call: () => Promise<Bot>,
	) => {
		event.stopPropagation();
		void run(kind, call);
	};

	const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
		if (event.target !== event.currentTarget) return;
		if (event.key === "Enter" || event.key === " ") {
			event.preventDefault();
			onSelect();
		}
	};

	const accent =
		bot.status === "running"
			? "via-emerald-400/80"
			: bot.status === "error"
				? "via-rose-400/80"
				: "via-violet-400/80";

	return (
		<div
			role="button"
			tabIndex={0}
			aria-label={`Open ${bot.name}`}
			onClick={onSelect}
			onKeyDown={onKeyDown}
			style={style}
			className={cx(
				"group relative flex h-full cursor-pointer flex-col overflow-hidden rounded-xl border p-4 text-left shadow-[inset_0_1px_0_rgba(255,255,255,0.04)] transition-all duration-300 ease-out-expo hover:-translate-y-0.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-400/60 active:scale-[0.995]",
				selected
					? "border-violet-400/50 bg-[#13121c] shadow-[0_20px_48px_-20px_rgba(0,0,0,0.9),0_0_36px_-10px_rgba(139,92,246,0.45)]"
					: "border-white/[0.08] bg-[#0d0e14] hover:border-white/[0.18] hover:bg-[#11121a] hover:shadow-[0_24px_48px_-24px_rgba(0,0,0,0.9),0_0_32px_-12px_rgba(139,92,246,0.3)]",
				className,
			)}
		>
			<span
				aria-hidden
				className={cx(
					"pointer-events-none absolute inset-x-5 top-0 h-px bg-gradient-to-r from-transparent to-transparent opacity-0 transition-opacity duration-500 group-hover:opacity-100",
					accent,
					selected && "opacity-100",
				)}
			/>
			<span
				aria-hidden
				className="pointer-events-none absolute -top-16 right-0 size-36 rounded-full bg-violet-500/10 opacity-0 blur-3xl transition-opacity duration-500 group-hover:opacity-100"
			/>

			<div className="flex items-start gap-3">
				<span className="transition-transform duration-300 ease-out-expo group-hover:scale-105">
					<RuntimeBadge runtime={bot.runtime} size="lg" />
				</span>
				<div className="min-w-0 flex-1">
					<div className="flex flex-wrap items-center gap-x-2 gap-y-1">
						<h3 className="truncate text-[13.5px] font-semibold text-zinc-100 transition-colors duration-200 group-hover:text-white">
							{bot.name}
						</h3>
						<StatusBadge status={bot.status} />
					</div>
					<p className="mt-1 flex items-center gap-1.5 truncate text-[11.5px] text-zinc-500">
						<span>{meta.label}</span>
						<span className="text-zinc-700">·</span>
						<span className="truncate font-mono text-zinc-400">
							{bot.entrypoint}
						</span>
					</p>
				</div>
				<div className="flex shrink-0 flex-col items-end gap-1">
					<span
						title="Private service · AES-256-GCM encrypted secrets"
						className="inline-flex shrink-0 items-center gap-1 rounded-md border border-white/[0.06] bg-white/[0.025] px-1.5 py-0.5 text-[10px] font-medium text-zinc-400"
					>
						<Lock className="size-2.5 text-violet-300" />
						Private
					</span>
					{bot.serverName ? (
						<span
							title={`Running on worker node: ${bot.serverName}`}
							className="inline-flex shrink-0 items-center gap-1 rounded-md border border-sky-400/20 bg-sky-400/[0.08] px-1.5 py-0.5 text-[9.5px] font-medium text-sky-200"
						>
							<Server className="size-2.5" />
							{bot.serverName}
						</span>
					) : null}
				</div>
			</div>

			<div className="mt-4 flex flex-col gap-1.5 text-[11px] text-zinc-500">
				<span className="flex items-center gap-1.5 truncate">
					{bot.sourceType === "git" ? (
						<GitBranch className="size-3 shrink-0 text-zinc-600 transition-colors duration-200 group-hover:text-violet-300/80" />
					) : (
						<Upload className="size-3 shrink-0 text-zinc-600 transition-colors duration-200 group-hover:text-violet-300/80" />
					)}
					<span className="truncate text-zinc-400">
						{bot.sourceType === "git" ? repoLabel(bot.gitUrl) : "Uploaded files"}
					</span>
					{bot.gitBranch ? (
						<span className="shrink-0 rounded border border-white/[0.08] bg-white/[0.03] px-1.5 py-px font-mono text-[10px] text-zinc-400">
							{bot.gitBranch}
						</span>
					) : null}
				</span>

				<div className="flex flex-wrap items-center gap-x-3 gap-y-1">
					<span className="flex items-center gap-1.5">
						<Clock className="size-3 shrink-0 text-zinc-600 transition-colors duration-200 group-hover:text-violet-300/80" />
						<span className="text-zinc-400">{activity(bot)}</span>
					</span>
					{bot.memoryBytes ? (
						<span className="font-mono text-[10.5px] text-sky-300/85">
							{formatBytes(bot.memoryBytes)}
						</span>
					) : null}
					<span className="flex items-center gap-1 text-violet-300/80">
						<ShieldCheck className="size-3 shrink-0" />
						<span>
							{bot.variableCount} encrypted var{bot.variableCount === 1 ? "" : "s"}
						</span>
					</span>
					{bot.hasSshKey || bot.hasGitToken ? (
						<span className="flex items-center gap-1 text-emerald-300/80">
							<KeyRound className="size-3 shrink-0" />
							<span>{bot.hasSshKey ? "SSH" : "Token"}</span>
						</span>
					) : null}
				</div>
			</div>

			{bot.lastError ? (
				<p className="mt-3 line-clamp-2 animate-fade-in rounded-lg border border-rose-500/15 bg-rose-500/[0.05] px-2.5 py-1.5 font-mono text-[10.5px] leading-relaxed text-rose-300/85">
					{bot.lastError}
				</p>
			) : null}

			{actionError ? (
				<p className="mt-3 animate-slide-down rounded-lg border border-rose-500/20 bg-rose-500/[0.08] px-2.5 py-1.5 text-[11px] text-rose-300">
					{actionError}
				</p>
			) : null}

			<div className="mt-auto flex items-center justify-between gap-2 border-t border-white/[0.06] pt-3">
				<span className="text-[10.5px] text-zinc-600">
					{created ? `Created ${created}` : "New service"}
				</span>
				<div className="flex items-center gap-1 sm:translate-y-0.5 sm:opacity-80 sm:transition-all sm:duration-200 sm:ease-out-expo sm:group-focus-within:translate-y-0 sm:group-focus-within:opacity-100 sm:group-hover:translate-y-0 sm:group-hover:opacity-100">
					{canStart ? (
						<QuickAction
							label="Start"
							tone="emerald"
							busy={action === "start"}
							onClick={(event) =>
								quick(event, "start", () => api.startBot(bot.id))
							}
						>
							<Play className="size-3.5" />
						</QuickAction>
					) : null}
					{canStop ? (
						<QuickAction
							label="Stop"
							tone="rose"
							busy={action === "stop"}
							onClick={(event) =>
								quick(event, "stop", () => api.stopBot(bot.id))
							}
						>
							<Square className="size-3.5" />
						</QuickAction>
					) : null}
					<QuickAction
						label="Restart"
						tone="violet"
						busy={action === "restart"}
						onClick={(event) =>
							quick(event, "restart", () => api.restartBot(bot.id))
						}
					>
						<RotateCw className="size-3.5" />
					</QuickAction>
				</div>
			</div>
		</div>
	);
};
