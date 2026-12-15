import { useEffect, useState } from "react";
import {
	ArrowUpCircle,
	ChevronDown,
	Globe2,
	Layers,
	Loader2,
	LogOut,
	Plus,
	RefreshCw,
	X,
} from "lucide-react";
import { api, ApiError } from "../api";
import type {
	Bot as BotType,
	Runtime,
	RuntimeInfo,
	SessionInfo,
} from "../types";
import { cx } from "../format";
import { STATUS_META } from "../runtime";
import { BrandMark } from "./Brand";
import { BotPanel } from "./BotPanel";
import { CreateBotForm } from "./CreateBotForm";
import { ServiceCard } from "./ServiceCard";
import { Button, IconButton, RuntimeBadge } from "./ui";

export const Dashboard = ({
	info,
	onLogout,
	onSessionExpired,
}: {
	info: SessionInfo;
	onLogout: () => void;
	onSessionExpired: () => void;
}) => {
	const [bots, setBots] = useState<BotType[] | null>(null);
	const [runtimes, setRuntimes] = useState<Record<Runtime, RuntimeInfo> | null>(
		null,
	);
	const [error, setError] = useState<string | null>(null);
	const [showForm, setShowForm] = useState(false);
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const [loggingOut, setLoggingOut] = useState(false);
	const [upgradingAll, setUpgradingAll] = useState(false);
	const [notice, setNotice] = useState<{
		kind: "ok" | "error";
		text: string;
	} | null>(null);

	useEffect(() => {
		let cancelled = false;

		const load = async () => {
			try {
				const [list, runtimeInfo] = await Promise.all([
					api.listBots(),
					api.runtimes(),
				]);
				if (cancelled) return;
				setBots(list);
				setRuntimes(runtimeInfo);
				setError(null);
			} catch (cause) {
				if (cancelled) return;
				if (cause instanceof ApiError && cause.status === 401) {
					onSessionExpired();
					return;
				}
				setError(
					cause instanceof ApiError
						? cause.message
						: "Cannot reach the Dockyard server",
				);
			}
		};

		void load();
		const interval = setInterval(() => {
			if (!document.hidden) void load();
		}, 3000);
		const onVisibility = () => {
			if (!document.hidden) void load();
		};
		document.addEventListener("visibilitychange", onVisibility);
		return () => {
			cancelled = true;
			clearInterval(interval);
			document.removeEventListener("visibilitychange", onVisibility);
		};
	}, [onSessionExpired]);

	useEffect(() => {
		if (selectedId && bots && !bots.some((bot) => bot.id === selectedId)) {
			setSelectedId(null);
		}
	}, [bots, selectedId]);

	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (event.key !== "Escape") return;
			if (showForm) {
				setShowForm(false);
			} else if (selectedId) {
				setSelectedId(null);
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [showForm, selectedId]);

	const logout = async () => {
		setLoggingOut(true);
		try {
			await api.logout();
		} catch {
			// The login screen is shown either way.
		}
		onLogout();
	};

	const upgradeAll = async () => {
		if (upgradingAll) return;
		setUpgradingAll(true);
		setNotice(null);
		try {
			const result = await api.upgradeAll();
			setBots(await api.listBots());
			if (result.total === 0) {
				setNotice({ kind: "ok", text: "No Git services to upgrade." });
			} else if (result.failed.length === 0) {
				setNotice({
					kind: "ok",
					text: `Upgraded ${result.upgraded} of ${result.total} Git service${
						result.total === 1 ? "" : "s"
					}.`,
				});
			} else {
				setNotice({
					kind: "error",
					text: `${result.upgraded} upgraded, ${result.failed.length} failed — ${result.failed
						.map((item) => `${item.name}: ${item.error}`)
						.join(" · ")}`,
				});
			}
		} catch (cause) {
			if (cause instanceof ApiError && cause.status === 401) {
				onSessionExpired();
				return;
			}
			setNotice({
				kind: "error",
				text:
					cause instanceof ApiError
						? cause.message
						: "Could not upgrade the services.",
			});
		} finally {
			setUpgradingAll(false);
		}
	};

	const updateBot = (bot: BotType) =>
		setBots((current) =>
			current
				? current.map((item) => (item.id === bot.id ? bot : item))
				: current,
		);

	const running =
		bots?.filter((bot) => bot.status === "running").length ?? 0;
	const stopped =
		bots?.filter((bot) => bot.status === "stopped").length ?? 0;
	const failed =
		bots?.filter((bot) => bot.status === "error").length ?? 0;
	const gitCount = bots?.filter((bot) => bot.sourceType === "git").length ?? 0;
	const selected = bots?.find((bot) => bot.id === selectedId) ?? null;

	return (
		<div className="flex h-screen overflow-hidden bg-[#070709] text-zinc-300">
			<aside className="hidden w-[248px] shrink-0 animate-fade-in flex-col border-r border-white/[0.06] bg-[#0a0a0d]/90 backdrop-blur-xl md:flex">
				<div className="flex h-14 shrink-0 items-center gap-2.5 border-b border-white/[0.06] px-4">
					<BrandMark />
					<div className="min-w-0 flex-1">
						<p className="truncate text-[13px] font-semibold text-zinc-100">
							{info.appName}
						</p>
						<p className="truncate text-[10.5px] text-zinc-600">Personal</p>
					</div>
					<ChevronDown className="size-3.5 text-zinc-600 transition-transform duration-300 hover:translate-y-0.5" />
				</div>

				<div className="min-h-0 flex-1 overflow-y-auto px-2.5 py-3">
					<p className="px-2 pb-2 text-[10px] font-medium uppercase tracking-[0.14em] text-zinc-600">
						Project
					</p>
					<div className="mb-5 flex items-center gap-2 rounded-lg border border-white/[0.05] bg-white/[0.03] px-2 py-1.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.04)] transition-all duration-200 ease-out-expo hover:border-white/[0.12] hover:bg-white/[0.05]">
						<span className="flex size-5 items-center justify-center rounded-md border border-white/[0.06] bg-gradient-to-br from-white/[0.08] to-white/[0.02] text-zinc-300">
							<Layers className="size-3" />
						</span>
						<span className="min-w-0 flex-1 truncate text-[12.5px] text-zinc-300">
							bots
						</span>
						<span className="text-[10.5px] text-zinc-600">
							{bots?.length ?? 0}
						</span>
					</div>

					<div className="mb-1 flex items-center justify-between px-2">
						<p className="text-[10px] font-medium uppercase tracking-[0.14em] text-zinc-600">
							Services
						</p>
						<IconButton
							label="New service"
							className="size-5"
							disabled={!runtimes}
							onClick={() => setShowForm(true)}
						>
							<Plus className="size-3" />
						</IconButton>
					</div>
					<div className="flex flex-col gap-px">
						{bots === null ? (
							<>
								<div className="shimmer h-7 animate-pulse rounded-md" />
								<div
									style={{ animationDelay: "120ms" }}
									className="shimmer h-7 animate-pulse rounded-md"
								/>
							</>
						) : bots.length === 0 ? (
							<p className="px-2 py-1 text-[11px] text-zinc-600">
								No services
							</p>
						) : (
							bots.map((bot) => (
								<button
									key={bot.id}
									type="button"
									onClick={() => setSelectedId(bot.id)}
									aria-current={
										selectedId === bot.id ? "true" : undefined
									}
									className={cx(
										"group relative flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition-all duration-200 ease-out-expo hover:translate-x-0.5 focus-visible:outline-2 focus-visible:outline-violet-400/60 active:scale-[0.98]",
										selectedId === bot.id
											? "bg-white/[0.07] text-zinc-50 shadow-[inset_0_0_0_1px_rgba(255,255,255,0.06)]"
											: "text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-100",
									)}
								>
									<span
										aria-hidden
										className={cx(
											"absolute left-0 top-1/2 h-4 w-[3px] -translate-y-1/2 rounded-full bg-gradient-to-b from-violet-400 to-fuchsia-400 transition-all duration-300 ease-out-expo",
											selectedId === bot.id
												? "scale-y-100 opacity-100"
												: "scale-y-0 opacity-0",
										)}
									/>
									<RuntimeBadge runtime={bot.runtime} size="sm" />
									<span className="min-w-0 flex-1 truncate text-[12.5px]">
										{bot.name}
									</span>
									<span className="relative flex size-1.5 shrink-0">
										{bot.status === "running" ? (
											<span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-400 opacity-60" />
										) : null}
										<span
											className={cx(
												"relative inline-flex size-1.5 rounded-full",
												STATUS_META[bot.status].dot,
											)}
										/>
									</span>
								</button>
							))
						)}
					</div>

					<button
						type="button"
						disabled={!runtimes}
						onClick={() => setShowForm(true)}
						className="group mt-2 flex w-full items-center gap-2 rounded-lg border border-dashed border-white/[0.08] px-2 py-1.5 text-[11.5px] text-zinc-500 transition-all duration-200 ease-out-expo hover:-translate-y-px hover:border-violet-400/40 hover:bg-violet-400/[0.05] hover:text-violet-200 focus-visible:outline-2 focus-visible:outline-violet-400/60 active:translate-y-0 active:scale-[0.98] disabled:opacity-40"
					>
						<Plus className="size-3.5 transition-transform duration-300 ease-out-expo group-hover:rotate-90" />{" "}
						New service
					</button>
				</div>

				<div className="shrink-0 border-t border-white/[0.06] bg-white/[0.01] p-2.5">
					<div className="flex items-center gap-2.5 rounded-lg px-1.5 py-1.5 transition-colors duration-200 hover:bg-white/[0.03]">
						<span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-violet-500/80 to-fuchsia-500/60 text-[10px] font-semibold text-white uppercase shadow-[0_6px_16px_-6px_rgba(196,82,252,0.7)] ring-1 ring-white/20">
							{info.username?.slice(0, 2) ?? "??"}
						</span>
						<div className="min-w-0 flex-1">
							<p className="truncate text-[12px] font-medium text-zinc-300">
								{info.username}
							</p>
							<p className="truncate text-[10px] text-zinc-600">
								{info.appName} v{info.version}
							</p>
						</div>
						<IconButton
							label="Sign out"
							disabled={loggingOut}
							onClick={logout}
						>
							{loggingOut ? (
								<Loader2 className="size-3.5 animate-spin" />
							) : (
								<LogOut className="size-3.5" />
							)}
						</IconButton>
					</div>
				</div>
			</aside>

			<div className="flex min-w-0 flex-1 flex-col">
				<header className="relative z-10 flex h-14 shrink-0 items-center gap-3 border-b border-white/[0.06] bg-[#070709]/80 px-4 shadow-[0_12px_32px_-24px_rgba(0,0,0,0.9)] backdrop-blur-xl sm:px-5">
					<div className="flex min-w-0 items-center gap-2 md:hidden">
						<BrandMark />
						<span className="truncate text-[13px] font-semibold text-zinc-100">
							{info.appName}
						</span>
					</div>
					<div className="hidden items-center gap-2 text-[12.5px] md:flex">
						<span className="text-zinc-500">Personal</span>
						<span className="text-zinc-700">/</span>
						<span className="font-medium text-zinc-200">bots</span>
						<span className="mx-1 h-4 w-px bg-white/[0.07]" />
						<div className="inline-flex cursor-default items-center gap-1.5 rounded-full border border-white/[0.07] bg-white/[0.03] px-2.5 py-1 text-[11px] text-zinc-400 shadow-[inset_0_1px_0_rgba(255,255,255,0.04)] transition-all duration-200 ease-out-expo hover:border-white/[0.16] hover:bg-white/[0.05] hover:text-zinc-200">
							<Globe2 className="size-3 text-emerald-400/80" />
							production
							<ChevronDown className="size-3 text-zinc-600" />
						</div>
					</div>

					<div className="ml-auto flex items-center gap-2">
						<span
							className={cx(
								"hidden items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-all duration-300 sm:inline-flex",
								running > 0
									? "border-emerald-400/20 bg-emerald-400/[0.07] text-emerald-300"
									: "border-white/[0.07] bg-white/[0.03] text-zinc-500",
							)}
						>
							<span className="relative flex size-1.5">
								{running > 0 ? (
									<span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-400 opacity-60" />
								) : null}
								<span
									className={cx(
										"relative inline-flex size-1.5 rounded-full",
										running > 0 ? "bg-emerald-400" : "bg-zinc-600",
									)}
								/>
							</span>
							<span key={running} className="animate-pop-in">
								{running} running
							</span>
						</span>
						<Button
							variant="gradient"
							disabled={gitCount === 0 || upgradingAll}
							busy={upgradingAll}
							title={
								gitCount === 0
									? "No Git services to upgrade"
									: `Pull the latest commit for ${gitCount} Git service${
											gitCount === 1 ? "" : "s"
										}`
							}
							onClick={upgradeAll}
						>
							{!upgradingAll ? (
								<ArrowUpCircle className="size-3.5 transition-transform duration-300 ease-out-expo group-hover/btn:-translate-y-0.5" />
							) : null}
							<span className="hidden sm:inline">Upgrade all</span>
						</Button>
						<Button
							disabled={!runtimes}
							onClick={() => setShowForm(true)}
						>
							<Plus className="size-3.5 transition-transform duration-300 ease-out-expo group-hover/btn:rotate-90" />
							<span className="hidden sm:inline">New service</span>
							<span className="sm:hidden">New</span>
						</Button>
						<IconButton
							label="Sign out"
							className="md:hidden"
							disabled={loggingOut}
							onClick={logout}
						>
							{loggingOut ? (
								<Loader2 className="size-3.5 animate-spin" />
							) : (
								<LogOut className="size-3.5" />
							)}
						</IconButton>
					</div>
				</header>

				<div className="flex min-h-0 flex-1">
					<main className="rail-grid min-w-0 flex-1 overflow-y-auto">
						<div className="mx-auto w-full max-w-5xl animate-fade-in px-4 pb-16 pt-7 sm:px-7">
							<div className="mb-6 flex flex-wrap items-end justify-between gap-3">
								<div>
									<div className="flex items-center gap-2">
										<h1 className="text-[22px] font-semibold tracking-tight text-white">
											Bots
										</h1>
										<span
											key={bots?.length ?? 0}
											className="animate-pop-in rounded-full border border-violet-400/25 bg-violet-400/[0.08] px-2 py-0.5 text-[10.5px] font-medium text-violet-300"
										>
											{bots?.length ?? 0}
										</span>
									</div>
									<p className="mt-1 text-[12.5px] text-zinc-500">
										{summaryText(bots)}
									</p>
									{bots && bots.length > 0 ? (
										<div className="mt-3 flex flex-wrap items-center gap-1.5">
											<StatChip
												label="Running"
												count={running}
												dotClass="bg-emerald-400"
												activeClass="border-emerald-400/20 bg-emerald-400/[0.06] text-emerald-200"
											/>
											<StatChip
												label="Stopped"
												count={stopped}
												dotClass="bg-zinc-500"
												activeClass="border-white/[0.1] bg-white/[0.04] text-zinc-300"
											/>
											<StatChip
												label="Failed"
												count={failed}
												dotClass="bg-rose-400"
												activeClass="border-rose-400/20 bg-rose-400/[0.06] text-rose-200"
											/>
										</div>
									) : null}
								</div>
							</div>

							{notice ? (
								<div
									className={cx(
										"mb-4 flex animate-slide-down items-start gap-3 rounded-xl border px-3.5 py-2.5 text-[11.5px] shadow-lg",
										notice.kind === "ok"
											? "border-emerald-400/25 bg-emerald-400/[0.07] text-emerald-200 shadow-emerald-500/10"
											: "border-rose-500/25 bg-rose-500/[0.08] text-rose-200 shadow-rose-500/10",
									)}
								>
									<span className="min-w-0 flex-1 break-words">{notice.text}</span>
									<button
										type="button"
										onClick={() => setNotice(null)}
										aria-label="Dismiss"
										className="shrink-0 rounded-md opacity-60 transition-all duration-300 ease-out-expo hover:rotate-90 hover:scale-110 hover:opacity-100 focus-visible:outline-2 focus-visible:outline-white/50 active:scale-90"
									>
										<X className="size-3.5" />
									</button>
								</div>
							) : null}

							{error ? (
								<div className="mb-4 flex animate-slide-down items-center gap-3 rounded-xl border border-amber-400/25 bg-amber-400/[0.07] px-3.5 py-2.5 text-[11.5px] text-amber-200 shadow-lg shadow-amber-500/10">
									<span className="min-w-0 flex-1 truncate">{error}</span>
									<Button
										variant="ghost"
										size="sm"
										onClick={() => window.location.reload()}
									>
										<RefreshCw className="size-3.5" /> Retry
									</Button>
								</div>
							) : null}

							{bots === null ? (
								<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
									{[0, 1, 2, 3].map((item) => (
										<div
											key={item}
											style={{ animationDelay: `${item * 90}ms` }}
											className="shimmer h-[172px] animate-pulse rounded-xl border border-white/[0.06]"
										/>
									))}
								</div>
							) : bots.length === 0 ? (
								<div className="relative flex min-h-[440px] animate-fade-up flex-col items-center justify-center overflow-hidden rounded-2xl border border-dashed border-white/[0.09] bg-white/[0.01] px-6 py-14 text-center">
									<span
										aria-hidden
										className="pointer-events-none absolute -top-24 left-1/2 size-72 -translate-x-1/2 animate-drift rounded-full bg-violet-500/15 blur-[80px]"
									/>
									<span
										aria-hidden
										className="pointer-events-none absolute -bottom-28 right-8 size-56 animate-drift-rev rounded-full bg-fuchsia-500/10 blur-[80px]"
									/>
									<div className="relative animate-float">
										<BrandMark size="lg" />
									</div>
									<h2 className="relative mt-5 text-[15px] font-medium text-zinc-50">
										No services yet
									</h2>
									<p className="relative mt-1.5 max-w-sm text-[12.5px] leading-relaxed text-zinc-500">
										Deploy a Python, Go or Node bot by uploading files or
										connecting a Git repository. It starts automatically.
									</p>
									<Button
										size="lg"
										className="relative mt-6"
										disabled={!runtimes}
										onClick={() => setShowForm(true)}
									>
										<Plus className="size-3.5 transition-transform duration-300 ease-out-expo group-hover/btn:rotate-90" />{" "}
										New service
									</Button>
								</div>
							) : (
								<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
									{bots.map((bot, index) => (
										<ServiceCard
											key={bot.id}
											bot={bot}
											selected={selectedId === bot.id}
											onSelect={() => setSelectedId(bot.id)}
											onChanged={updateBot}
											style={{
												animationDelay: `${Math.min(index, 8) * 55}ms`,
											}}
											className="animate-fade-up"
										/>
									))}
								</div>
							)}
						</div>
					</main>

					{selected ? (
						<>
							<div
								className="fixed inset-0 z-30 animate-fade-in bg-black/60 backdrop-blur-sm xl:hidden"
								onClick={() => setSelectedId(null)}
							/>
							<BotPanel
								key={selected.id}
								bot={selected}
								onClose={() => setSelectedId(null)}
								onChanged={updateBot}
								onRemoved={(id) => {
									setBots((current) =>
										current
											? current.filter((item) => item.id !== id)
											: current,
									);
									setSelectedId((current) => (current === id ? null : current));
								}}
							/>
						</>
					) : null}
				</div>
			</div>

			{showForm && runtimes ? (
				<div
					className="fixed inset-0 z-50 flex animate-fade-in items-start justify-center overflow-y-auto bg-black/70 px-4 py-10 backdrop-blur-md sm:py-16"
					onMouseDown={(event) => {
						if (event.target === event.currentTarget) setShowForm(false);
					}}
				>
					<div className="relative w-full max-w-2xl animate-scale-in overflow-hidden rounded-2xl border border-white/[0.09] bg-[#0c0c0f] shadow-[0_40px_120px_-24px_rgba(0,0,0,0.9),0_0_60px_-20px_rgba(139,92,246,0.35)] ring-1 ring-white/[0.06]">
						<span
							aria-hidden
							className="pointer-events-none absolute inset-x-12 top-0 z-10 h-px bg-gradient-to-r from-transparent via-fuchsia-400/60 to-transparent"
						/>
						<CreateBotForm
							runtimes={runtimes}
							onCreated={(bot) => {
								setBots((current) => [bot, ...(current ?? [])]);
								setShowForm(false);
								setSelectedId(bot.id);
							}}
							onCancel={() => setShowForm(false)}
						/>
					</div>
				</div>
			) : null}
		</div>
	);
};

const StatChip = ({
	label,
	count,
	dotClass,
	activeClass,
}: {
	label: string;
	count: number;
	dotClass: string;
	activeClass: string;
}) => (
	<span
		className={cx(
			"inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-all duration-300 ease-out-expo hover:-translate-y-px",
			count > 0
				? activeClass
				: "border-white/[0.06] bg-white/[0.02] text-zinc-600",
		)}
	>
		<span className={cx("size-1.5 rounded-full", dotClass)} />
		{label}
		<span
			key={count}
			className="animate-pop-in font-mono text-[10.5px] opacity-80"
		>
			{count}
		</span>
	</span>
);

const summaryText = (bots: BotType[] | null) => {
	if (!bots) return "Loading services…";
	const running = bots.filter((bot) => bot.status === "running").length;
	const total = bots.length;
	if (total === 0) {
		return "Deploy Python, Go and Node bots as lightweight host processes.";
	}
	if (running === 0) {
		return `${total} service${total === 1 ? "" : "s"}, none running.`;
	}
	if (running === total) {
		return `All ${total} service${total === 1 ? "" : "s"} running.`;
	}
	return `${running} of ${total} services running.`;
};
