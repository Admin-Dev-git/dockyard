import { useEffect, useState } from "react";
import {
	ArrowUpCircle,
	ChevronDown,
	Database,
	Globe2,
	LayoutGrid,
	Layers,
	Loader2,
	Lock,
	LogOut,
	Menu,
	Network,
	Plus,
	RefreshCw,
	Search,
	Server,
	ShieldCheck,
	X,
	Zap,
} from "lucide-react";
import { api, ApiError } from "../api";
import type {
	Bot as BotType,
	BotStatus,
	NodeResources,
	Runtime,
	RuntimeInfo,
	ServerNode,
	SessionInfo,
} from "../types";
import { cx } from "../format";
import { STATUS_META } from "../runtime";
import { BrandMark } from "./Brand";
import { BotPanel } from "./BotPanel";
import { DatabasePage } from "./DatabasePage";
import { NewServicePage } from "./NewServicePage";
import { ProjectCanvas } from "./ProjectCanvas";
import { RunnerPage } from "./RunnerPage";
import { SecurityPage } from "./SecurityPage";
import { ServersPage } from "./ServersPage";
import { ServiceCard } from "./ServiceCard";
import { Button, IconButton, RuntimeBadge } from "./ui";

type Page = "services" | "runner" | "new" | "servers" | "database" | "security";
type ViewMode = "canvas" | "grid";
type StatusFilter = "all" | BotStatus;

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
	const [localResources, setLocalResources] = useState<NodeResources | null>(
		null,
	);
	const [servers, setServers] = useState<ServerNode[]>([]);
	const [error, setError] = useState<string | null>(null);
	const [page, setPage] = useState<Page>("services");
	const [viewMode, setViewMode] = useState<ViewMode>("canvas");
	const [search, setSearch] = useState("");
	const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const [mobileMenu, setMobileMenu] = useState(false);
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
				const [list, runtimeInfo, systemInfo, serverList] = await Promise.all([
					api.listBots(),
					api.runtimes(),
					api.system().catch(() => null),
					api.listServers(),
				]);
				if (cancelled) return;
				setBots(list);
				setRuntimes(runtimeInfo);
				if (systemInfo) setLocalResources(systemInfo);
				setServers(serverList);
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
			if (mobileMenu) {
				setMobileMenu(false);
			} else if (page !== "services") {
				setPage("services");
			} else if (selectedId) {
				setSelectedId(null);
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [page, selectedId, mobileMenu]);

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

	const openNewService = () => {
		setSelectedId(null);
		setMobileMenu(false);
		setPage("new");
	};

	const openRunner = () => {
		setSelectedId(null);
		setMobileMenu(false);
		setPage("runner");
	};

	const openDatabase = () => {
		setSelectedId(null);
		setMobileMenu(false);
		setPage("database");
	};

	const openServers = () => {
		setSelectedId(null);
		setMobileMenu(false);
		setPage("servers");
	};

	const openSecurity = () => {
		setSelectedId(null);
		setMobileMenu(false);
		setPage("security");
	};

	const refreshBots = async () => {
		setBots(await api.listBots());
	};

	const refreshServers = async () => {
		setServers(await api.listServers());
	};

	const openServices = (botId?: string) => {
		setMobileMenu(false);
		setPage("services");
		if (botId) setSelectedId(botId);
	};

	const running =
		bots?.filter((bot) => bot.status === "running").length ?? 0;
	const stopped =
		bots?.filter((bot) => bot.status === "stopped").length ?? 0;
	const failed =
		bots?.filter((bot) => bot.status === "error").length ?? 0;
	const gitCount = bots?.filter((bot) => bot.sourceType === "git").length ?? 0;
	const selected =
		page === "services"
			? (bots?.find((bot) => bot.id === selectedId) ?? null)
			: null;

	const filteredBots = (bots ?? []).filter((bot) => {
		if (statusFilter !== "all" && bot.status !== statusFilter) return false;
		const q = search.trim().toLowerCase();
		if (!q) return true;
		return (
			bot.name.toLowerCase().includes(q) ||
			bot.runtime.toLowerCase().includes(q) ||
			bot.entrypoint.toLowerCase().includes(q) ||
			(bot.gitUrl?.toLowerCase().includes(q) ?? false)
		);
	});

	const sidebarContent = (
		<>
			<div className="flex h-14 shrink-0 items-center gap-2.5 border-b border-white/[0.06] px-4">
				<BrandMark />
				<div className="min-w-0 flex-1">
					<p className="truncate text-[13px] font-semibold text-zinc-100">
						{info.appName}
					</p>
					<p className="truncate text-[10.5px] text-zinc-500">
						Private Workspace
					</p>
				</div>
				<ChevronDown className="size-3.5 text-zinc-600" />
			</div>

			<div className="min-h-0 flex-1 overflow-y-auto px-2.5 py-3">
				<p className="px-2 pb-1.5 text-[10px] font-medium uppercase tracking-[0.14em] text-zinc-600">
					Workspace
				</p>
				<div className="mb-5 flex flex-col gap-0.5">
					<button
						type="button"
						onClick={() => openServices()}
						className={cx(
							"flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[12.5px] font-medium transition-all duration-200",
							page === "services"
								? "bg-white/[0.08] text-white shadow-[inset_0_0_0_1px_rgba(255,255,255,0.07)]"
								: "text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-100",
						)}
					>
						<Layers className="size-3.5 text-violet-300" />
						<span className="flex-1 truncate">Services</span>
						<span className="font-mono text-[10.5px] text-zinc-500">
							{bots?.length ?? 0}
						</span>
					</button>

					<button
						type="button"
						onClick={openRunner}
						className={cx(
							"flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[12.5px] font-medium transition-all duration-200",
							page === "runner"
								? "bg-white/[0.08] text-white shadow-[inset_0_0_0_1px_rgba(255,255,255,0.07)]"
								: "text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-100",
						)}
					>
						<Zap className="size-3.5 text-amber-300" />
						<span className="flex-1 truncate">Bot Runner</span>
						{running > 0 ? (
							<span className="font-mono text-[10.5px] text-emerald-300">
								{running} live
							</span>
						) : null}
					</button>

					<button
						type="button"
						disabled={!runtimes}
						onClick={openNewService}
						className={cx(
							"flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[12.5px] font-medium transition-all duration-200 disabled:opacity-40",
							page === "new"
								? "bg-violet-500/15 text-violet-100 shadow-[inset_0_0_0_1px_rgba(167,139,250,0.3)]"
								: "text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-100",
						)}
					>
						<Plus className="size-3.5 text-violet-300" />
						<span className="flex-1 truncate">New Service</span>
					</button>

					<button
						type="button"
						onClick={openServers}
						className={cx(
							"flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[12.5px] font-medium transition-all duration-200",
							page === "servers"
								? "bg-white/[0.08] text-white shadow-[inset_0_0_0_1px_rgba(255,255,255,0.07)]"
								: "text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-100",
						)}
					>
						<Server className="size-3.5 text-indigo-300" />
						<span className="flex-1 truncate">Servers</span>
						<span className="font-mono text-[10.5px] text-zinc-500">
							{servers.length + 1}
						</span>
					</button>

					<button
						type="button"
						onClick={openDatabase}
						className={cx(
							"flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[12.5px] font-medium transition-all duration-200",
							page === "database"
								? "bg-white/[0.08] text-white shadow-[inset_0_0_0_1px_rgba(255,255,255,0.07)]"
								: "text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-100",
						)}
					>
						<Database className="size-3.5 text-sky-300" />
						<span className="flex-1 truncate">Database Health</span>
					</button>

					<button
						type="button"
						onClick={openSecurity}
						className={cx(
							"flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[12.5px] font-medium transition-all duration-200",
							page === "security"
								? "bg-white/[0.08] text-white shadow-[inset_0_0_0_1px_rgba(255,255,255,0.07)]"
								: "text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-100",
						)}
					>
						<ShieldCheck className="size-3.5 text-emerald-300" />
						<span className="flex-1 truncate">Security & Vault</span>
						<span className="rounded border border-emerald-400/20 bg-emerald-400/10 px-1 py-px text-[9px] font-medium text-emerald-300">
							AES
						</span>
					</button>
				</div>

				<div className="mb-1.5 flex items-center justify-between px-2">
					<p className="text-[10px] font-medium uppercase tracking-[0.14em] text-zinc-600">
						Private Services
					</p>
					<IconButton
						label="New service"
						className="size-5"
						disabled={!runtimes}
						onClick={openNewService}
					>
						<Plus className="size-3" />
					</IconButton>
				</div>

				<div className="flex flex-col gap-0.5">
					{bots === null ? (
						<>
							<div className="shimmer h-8 animate-pulse rounded-lg" />
							<div
								style={{ animationDelay: "120ms" }}
								className="shimmer h-8 animate-pulse rounded-lg"
							/>
						</>
					) : bots.length === 0 ? (
						<p className="px-2 py-2 text-[11px] text-zinc-600">
							No services deployed
						</p>
					) : (
						bots.map((bot) => {
							const active = page === "services" && selectedId === bot.id;
							return (
								<button
									key={bot.id}
									type="button"
									onClick={() => openServices(bot.id)}
									aria-current={active ? "true" : undefined}
									className={cx(
										"group relative flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition-all duration-200 ease-out-expo hover:translate-x-0.5 focus-visible:outline-2 focus-visible:outline-violet-400/60 active:scale-[0.98]",
										active
											? "bg-white/[0.08] text-zinc-50 shadow-[inset_0_0_0_1px_rgba(255,255,255,0.07)]"
											: "text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-100",
									)}
								>
									<span
										aria-hidden
										className={cx(
											"absolute left-0 top-1/2 h-4 w-[3px] -translate-y-1/2 rounded-full bg-gradient-to-b from-violet-400 to-fuchsia-400 transition-all duration-300 ease-out-expo",
											active ? "scale-y-100 opacity-100" : "scale-y-0 opacity-0",
										)}
									/>
									<RuntimeBadge runtime={bot.runtime} size="sm" />
									<span className="min-w-0 flex-1 truncate text-[12px]">
										{bot.name}
									</span>
									<Lock className="size-2.5 shrink-0 text-zinc-600" />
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
							);
						})
					)}
				</div>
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
		</>
	);

	return (
		<div className="flex h-screen overflow-hidden bg-[#08080c] text-zinc-300">
			{/* Desktop Sidebar */}
			<aside className="hidden w-[252px] shrink-0 animate-fade-in flex-col border-r border-white/[0.06] bg-[#0b0c12]/95 backdrop-blur-xl md:flex">
				{sidebarContent}
			</aside>

			{/* Mobile Drawer */}
			{mobileMenu ? (
				<div className="fixed inset-0 z-50 flex md:hidden">
					<div
						className="fixed inset-0 bg-black/70 backdrop-blur-sm"
						onClick={() => setMobileMenu(false)}
					/>
					<aside className="relative z-10 flex w-[264px] flex-col border-r border-white/[0.08] bg-[#0b0c12]">
						{sidebarContent}
					</aside>
				</div>
			) : null}

			<div className="flex min-w-0 flex-1 flex-col">
				<header className="relative z-10 flex h-14 shrink-0 items-center gap-3 border-b border-white/[0.06] bg-[#08080c]/85 px-4 backdrop-blur-xl sm:px-5">
					<IconButton
						label="Open menu"
						className="md:hidden"
						onClick={() => setMobileMenu(true)}
					>
						<Menu className="size-4" />
					</IconButton>

					<div className="flex min-w-0 items-center gap-2 md:hidden">
						<BrandMark />
						<span className="truncate text-[13px] font-semibold text-zinc-100">
							{info.appName}
						</span>
					</div>

					<div className="hidden items-center gap-2 text-[12.5px] md:flex">
						<button
							type="button"
							onClick={() => openServices()}
							className="text-zinc-500 transition-colors hover:text-zinc-200"
						>
							Personal
						</button>
						<span className="text-zinc-700">/</span>
						<button
							type="button"
							onClick={() => openServices()}
							className="font-medium text-zinc-200 hover:text-white"
						>
							bots
						</button>
						{page !== "services" ? (
							<>
								<span className="text-zinc-700">/</span>
								<span className="font-medium text-violet-200">
									{page === "new"
										? "new-service"
										: page === "runner"
											? "bot-runner"
											: page === "servers"
												? "servers"
												: page === "database"
													? "db-health"
													: "security"}
								</span>
							</>
						) : null}
						<span className="mx-1 h-4 w-px bg-white/[0.07]" />
						<div className="inline-flex cursor-default items-center gap-1.5 rounded-full border border-white/[0.08] bg-white/[0.03] px-2.5 py-1 text-[11px] text-zinc-300">
							<Globe2 className="size-3 text-emerald-400" />
							production
						</div>
						<button
							type="button"
							onClick={openSecurity}
							className="inline-flex items-center gap-1.5 rounded-full border border-violet-400/20 bg-violet-500/[0.07] px-2.5 py-1 text-[11px] text-violet-200 transition-colors hover:border-violet-400/35 hover:bg-violet-500/[0.14]"
						>
							<ShieldCheck className="size-3 text-violet-300" />
							Encrypted Vault
						</button>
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
							variant="secondary"
							size="sm"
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
							{!upgradingAll ? <ArrowUpCircle className="size-3.5" /> : null}
							<span className="hidden sm:inline">Upgrade all</span>
						</Button>
						<Button
							variant="gradient"
							size="sm"
							disabled={!runtimes}
							onClick={openNewService}
						>
							<Plus className="size-3.5" />
							<span className="hidden sm:inline">New service</span>
							<span className="sm:hidden">New</span>
						</Button>
					</div>
				</header>

				<div className="flex min-h-0 flex-1">
					<main className="rail-grid min-w-0 flex-1 overflow-y-auto">
						{page === "new" && runtimes ? (
							<NewServicePage
								runtimes={runtimes}
								localResources={localResources}
								localBotCount={(bots ?? []).filter((b) => !b.serverId).length}
								servers={servers}
								onCreated={(bot) => {
									setBots((current) => [bot, ...(current ?? [])]);
									setPage("services");
									setSelectedId(bot.id);
								}}
								onBack={() => setPage("services")}
							/>
						) : page === "runner" ? (
							<RunnerPage
								bots={bots}
								runtimes={runtimes}
								onChanged={updateBot}
								onRefresh={refreshBots}
								onInspect={(id) => openServices(id)}
								onCreateNew={openNewService}
							/>
						) : page === "servers" ? (
							<ServersPage
								servers={servers}
								bots={bots}
								localRuntimes={runtimes}
								localResources={localResources}
								onServersChanged={refreshServers}
								onBack={() => setPage("services")}
							/>
						) : page === "database" ? (
							<DatabasePage onBack={() => setPage("services")} />
						) : page === "security" ? (
							<SecurityPage
								runtimes={runtimes}
								onBack={() => setPage("services")}
							/>
						) : (
							<div className="mx-auto w-full max-w-6xl animate-fade-in px-4 pb-16 pt-7 sm:px-7">
								{/* Top Summary & Controls */}
								<div className="mb-6 flex flex-wrap items-end justify-between gap-4">
									<div>
										<div className="flex items-center gap-2.5">
											<h1 className="text-[22px] font-semibold tracking-tight text-white">
												Project Architecture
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
									</div>

									{bots && bots.length > 0 ? (
										<div className="flex flex-wrap items-center gap-2">
											<div className="relative">
												<Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-zinc-500" />
												<input
													value={search}
													onChange={(event) => setSearch(event.target.value)}
													placeholder="Filter services…"
													className="h-8 w-44 rounded-lg border border-white/[0.08] bg-[#0d0e14] pl-8 pr-3 text-xs text-zinc-200 placeholder:text-zinc-600 focus:border-violet-400/50 focus:outline-none sm:w-52"
												/>
											</div>

											<div className="inline-flex rounded-lg border border-white/[0.08] bg-[#0d0e14] p-0.5">
												<button
													type="button"
													onClick={() => setViewMode("canvas")}
													className={cx(
														"inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors",
														viewMode === "canvas"
															? "bg-white/[0.1] text-white"
															: "text-zinc-500 hover:text-zinc-200",
													)}
												>
													<Network className="size-3.5" /> Canvas
												</button>
												<button
													type="button"
													onClick={() => setViewMode("grid")}
													className={cx(
														"inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors",
														viewMode === "grid"
															? "bg-white/[0.1] text-white"
															: "text-zinc-500 hover:text-zinc-200",
													)}
												>
													<LayoutGrid className="size-3.5" /> Grid
												</button>
											</div>
										</div>
									) : null}
								</div>

								{/* Interactive Status Filter Chips */}
								{bots && bots.length > 0 ? (
									<div className="mb-5 flex flex-wrap items-center gap-1.5">
										<FilterChip
											label="All"
											count={bots.length}
											active={statusFilter === "all"}
											dotClass="bg-violet-400"
											onClick={() => setStatusFilter("all")}
										/>
										<FilterChip
											label="Running"
											count={running}
											active={statusFilter === "running"}
											dotClass="bg-emerald-400"
											onClick={() => setStatusFilter("running")}
										/>
										<FilterChip
											label="Stopped"
											count={stopped}
											active={statusFilter === "stopped"}
											dotClass="bg-zinc-500"
											onClick={() => setStatusFilter("stopped")}
										/>
										<FilterChip
											label="Failed"
											count={failed}
											active={statusFilter === "error"}
											dotClass="bg-rose-400"
											onClick={() => setStatusFilter("error")}
										/>
									</div>
								) : null}

								{notice ? (
									<div
										className={cx(
											"mb-4 flex animate-slide-down items-start gap-3 rounded-xl border px-3.5 py-2.5 text-[11.5px] shadow-lg",
											notice.kind === "ok"
												? "border-emerald-400/25 bg-emerald-400/[0.07] text-emerald-200 shadow-emerald-500/10"
												: "border-rose-500/25 bg-rose-500/[0.08] text-rose-200 shadow-rose-500/10",
										)}
									>
										<span className="min-w-0 flex-1 break-words">
											{notice.text}
										</span>
										<button
											type="button"
											onClick={() => setNotice(null)}
											aria-label="Dismiss"
											className="shrink-0 rounded-md opacity-60 transition-opacity hover:opacity-100"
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
									<div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
										{[0, 1, 2].map((item) => (
											<div
												key={item}
												style={{ animationDelay: `${item * 90}ms` }}
												className="shimmer h-[184px] animate-pulse rounded-xl border border-white/[0.06]"
											/>
										))}
									</div>
								) : bots.length === 0 ? (
									<div className="relative flex min-h-[440px] animate-fade-up flex-col items-center justify-center overflow-hidden rounded-2xl border border-dashed border-white/[0.1] bg-[#0a0b10]/70 px-6 py-14 text-center">
										<span
											aria-hidden
											className="pointer-events-none absolute -top-24 left-1/2 size-72 -translate-x-1/2 animate-drift rounded-full bg-violet-500/15 blur-[80px]"
										/>
										<div className="relative animate-float">
											<BrandMark size="lg" />
										</div>
										<h2 className="relative mt-5 text-[16px] font-semibold text-zinc-50">
											Deploy your first private service
										</h2>
										<p className="relative mt-1.5 max-w-md text-[12.5px] leading-relaxed text-zinc-500">
											Run Python, Go, or Node.js bots with AES-256-GCM encrypted
											secrets, zero disk .env files, and automatic log redaction.
										</p>
										<Button
											variant="gradient"
											size="lg"
											className="relative mt-6"
											disabled={!runtimes}
											onClick={openNewService}
										>
											<Plus className="size-4" /> New service
										</Button>
									</div>
								) : filteredBots.length === 0 ? (
									<div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-white/[0.08] bg-[#0a0b10]/50 px-6 py-14 text-center">
										<p className="text-sm font-medium text-zinc-300">
											No matching services
										</p>
										<p className="mt-1 text-xs text-zinc-500">
											Try clearing your search or status filter.
										</p>
										<Button
											variant="secondary"
											size="sm"
											className="mt-4"
											onClick={() => {
												setSearch("");
												setStatusFilter("all");
											}}
										>
											Reset filters
										</Button>
									</div>
								) : viewMode === "canvas" ? (
									<ProjectCanvas
										bots={filteredBots}
										runtimes={runtimes}
										selectedId={selectedId}
										onSelect={(id) => setSelectedId(id)}
										onChanged={updateBot}
										onCreateNew={openNewService}
									/>
								) : (
									<div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
										{filteredBots.map((bot, index) => (
											<ServiceCard
												key={bot.id}
												bot={bot}
												selected={selectedId === bot.id}
												onSelect={() => setSelectedId(bot.id)}
												onChanged={updateBot}
												style={{
													animationDelay: `${Math.min(index, 8) * 45}ms`,
												}}
												className="animate-fade-up"
											/>
										))}
									</div>
								)}
							</div>
						)}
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
								servers={servers}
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
		</div>
	);
};

const FilterChip = ({
	label,
	count,
	active,
	dotClass,
	onClick,
}: {
	label: string;
	count: number;
	active: boolean;
	dotClass: string;
	onClick: () => void;
}) => (
	<button
		type="button"
		onClick={onClick}
		className={cx(
			"inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-all duration-200",
			active
				? "border-violet-400/40 bg-violet-500/[0.12] text-violet-100"
				: "border-white/[0.07] bg-[#0d0e14] text-zinc-400 hover:border-white/[0.15] hover:text-zinc-200",
		)}
	>
		<span className={cx("size-1.5 rounded-full", dotClass)} />
		{label}
		<span className="font-mono text-[10.5px] opacity-75">{count}</span>
	</button>
);

const summaryText = (bots: BotType[] | null) => {
	if (!bots) return "Loading private services…";
	const running = bots.filter((bot) => bot.status === "running").length;
	const total = bots.length;
	if (total === 0) {
		return "Private services with AES-256-GCM encryption and zero disk secrets.";
	}
	if (running === 0) {
		return `${total} private service${total === 1 ? "" : "s"}, none running.`;
	}
	if (running === total) {
		return `All ${total} private service${total === 1 ? "" : "s"} online.`;
	}
	return `${running} of ${total} private services online.`;
};
