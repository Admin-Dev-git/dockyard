import { useState } from "react";
import {
	Activity,
	Cpu,
	MemoryStick,
	Play,
	Plus,
	RefreshCw,
	RotateCw,
	ShieldCheck,
	Square,
	Terminal,
	Zap,
} from "lucide-react";
import { api, ApiError } from "../api";
import type { Bot, RestartPolicy, Runtime, RuntimeInfo } from "../types";
import { cx, formatBytes, formatUptime } from "../format";
import { RUNTIME_META } from "../runtime";
import { Button, IconButton, RuntimeBadge, StatusBadge } from "./ui";

const POLICY_OPTIONS: { value: RestartPolicy; label: string }[] = [
	{ value: "on-failure", label: "On Failure" },
	{ value: "always", label: "Always" },
	{ value: "never", label: "Never" },
];

export const RunnerPage = ({
	bots,
	runtimes,
	onChanged,
	onRefresh,
	onInspect,
	onCreateNew,
}: {
	bots: Bot[] | null;
	runtimes: Record<Runtime, RuntimeInfo> | null;
	onChanged: (bot: Bot) => void;
	onRefresh: () => Promise<void>;
	onInspect: (id: string) => void;
	onCreateNew: () => void;
}) => {
	const [bulkAction, setBulkAction] = useState<
		"start" | "stop" | "restart" | null
	>(null);
	const [rowAction, setRowAction] = useState<string | null>(null);
	const [notice, setNotice] = useState<{
		kind: "ok" | "error";
		text: string;
	} | null>(null);

	const list = bots ?? [];
	const runningCount = list.filter((b) => b.status === "running").length;
	const startingCount = list.filter((b) => b.status === "starting").length;
	const totalMemory = list.reduce((sum, b) => sum + (b.memoryBytes ?? 0), 0);
	const totalRestarts = list.reduce((sum, b) => sum + b.restartCount, 0);

	const runBulk = async (kind: "start" | "stop" | "restart") => {
		if (bulkAction) return;
		setBulkAction(kind);
		setNotice(null);
		try {
			if (kind === "start") {
				const res = await api.startAll();
				setNotice({
					kind: "ok",
					text: `Started ${res.started} service${res.started === 1 ? "" : "s"}.`,
				});
			} else if (kind === "stop") {
				const res = await api.stopAll();
				setNotice({
					kind: "ok",
					text: `Stopped ${res.stopped} active service${res.stopped === 1 ? "" : "s"}.`,
				});
			} else {
				const res = await api.restartAll();
				setNotice({
					kind: "ok",
					text: `Restarted ${res.restarted} running service${res.restarted === 1 ? "" : "s"}.`,
				});
			}
			await onRefresh();
		} catch (cause) {
			setNotice({
				kind: "error",
				text:
					cause instanceof ApiError ? cause.message : "Bulk runner action failed",
			});
		} finally {
			setBulkAction(null);
		}
	};

	const runRow = async (key: string, call: () => Promise<Bot>) => {
		if (rowAction) return;
		setRowAction(key);
		setNotice(null);
		try {
			onChanged(await call());
		} catch (cause) {
			setNotice({
				kind: "error",
				text: cause instanceof ApiError ? cause.message : "Action failed",
			});
		} finally {
			setRowAction(null);
		}
	};

	const changePolicy = async (bot: Bot, restartPolicy: RestartPolicy) => {
		if (bot.restartPolicy === restartPolicy) return;
		await runRow(`policy:${bot.id}`, () =>
			api.updateBot(bot.id, { restartPolicy }),
		);
	};

	return (
		<div className="mx-auto w-full max-w-6xl animate-fade-in px-4 pb-16 pt-7 sm:px-7">
			{/* Header */}
			<div className="mb-6 flex flex-wrap items-center justify-between gap-4 border-b border-white/[0.07] pb-5">
				<div>
					<div className="flex flex-wrap items-center gap-2.5">
						<h1 className="text-[22px] font-semibold tracking-tight text-white">
							Bot Runner
						</h1>
						<span className="inline-flex items-center gap-1.5 rounded-full border border-violet-400/25 bg-violet-500/10 px-2.5 py-0.5 text-[11px] font-medium text-violet-200">
							<Zap className="size-3 text-violet-300" />
							Supervisor & Auto-Recovery
						</span>
					</div>
					<p className="mt-1 text-[12.5px] text-zinc-500">
						Manage live host processes, memory footprints, bulk lifecycle
						controls, and crash auto-restart policies.
					</p>
				</div>

				<div className="flex flex-wrap items-center gap-2">
					<Button
						size="sm"
						variant="secondary"
						disabled={list.length === 0 || Boolean(bulkAction)}
						busy={bulkAction === "start"}
						onClick={() => void runBulk("start")}
					>
						{bulkAction === "start" ? null : (
							<Play className="size-3.5 text-emerald-300" />
						)}
						Start all
					</Button>
					<Button
						size="sm"
						variant="secondary"
						disabled={runningCount === 0 || Boolean(bulkAction)}
						busy={bulkAction === "restart"}
						onClick={() => void runBulk("restart")}
					>
						{bulkAction === "restart" ? null : (
							<RotateCw className="size-3.5 text-violet-300" />
						)}
						Restart all
					</Button>
					<Button
						size="sm"
						variant="danger"
						disabled={
							(runningCount === 0 && startingCount === 0) || Boolean(bulkAction)
						}
						busy={bulkAction === "stop"}
						onClick={() => void runBulk("stop")}
					>
						{bulkAction === "stop" ? null : <Square className="size-3.5" />}
						Stop all
					</Button>
				</div>
			</div>

			{/* Runner Telemetry Cards */}
			<div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
				<div className="rounded-xl border border-white/[0.08] bg-[#0d0e14] p-4">
					<div className="flex items-center justify-between text-[11px] text-zinc-500">
						<span>Active Processes</span>
						<Activity className="size-3.5 text-emerald-300" />
					</div>
					<p className="mt-2 font-mono text-2xl font-semibold text-white">
						{runningCount}{" "}
						<span className="text-sm font-normal text-zinc-500">
							/ {list.length}
						</span>
					</p>
					<p className="mt-1 text-[11px] text-zinc-500">
						{startingCount > 0
							? `${startingCount} starting now`
							: "Native supervised processes"}
					</p>
				</div>

				<div className="rounded-xl border border-white/[0.08] bg-[#0d0e14] p-4">
					<div className="flex items-center justify-between text-[11px] text-zinc-500">
						<span>Memory Footprint (RSS)</span>
						<MemoryStick className="size-3.5 text-sky-300" />
					</div>
					<p className="mt-2 font-mono text-2xl font-semibold text-white">
						{totalMemory > 0 ? formatBytes(totalMemory) : "0 B"}
					</p>
					<p className="mt-1 text-[11px] text-zinc-500">
						Live Linux /proc telemetry
					</p>
				</div>

				<div className="rounded-xl border border-white/[0.08] bg-[#0d0e14] p-4">
					<div className="flex items-center justify-between text-[11px] text-zinc-500">
						<span>Auto-Restarts</span>
						<RefreshCw className="size-3.5 text-violet-300" />
					</div>
					<p className="mt-2 font-mono text-2xl font-semibold text-white">
						{totalRestarts}
					</p>
					<p className="mt-1 text-[11px] text-zinc-500">
						Exponential backoff recovery
					</p>
				</div>

				<div className="rounded-xl border border-white/[0.08] bg-[#0d0e14] p-4">
					<div className="flex items-center justify-between text-[11px] text-zinc-500">
						<span>Host Runtimes</span>
						<Cpu className="size-3.5 text-amber-300" />
					</div>
					<div className="mt-2.5 flex flex-wrap gap-1.5">
						{(["python", "go", "node"] as const).map((rt) => (
							<span
								key={rt}
								className={cx(
									"rounded border px-2 py-0.5 font-mono text-[10.5px]",
									runtimes?.[rt]?.available
										? "border-emerald-400/20 bg-emerald-400/10 text-emerald-200"
										: "border-white/[0.08] bg-white/[0.03] text-zinc-500",
								)}
							>
								{RUNTIME_META[rt].short}
							</span>
						))}
					</div>
					<p className="mt-2 flex items-center gap-1 text-[11px] text-violet-300/90">
						<ShieldCheck className="size-3" /> In-memory secret injection
					</p>
				</div>
			</div>

			{notice ? (
				<div
					className={cx(
						"mb-4 rounded-xl border px-4 py-2.5 text-xs",
						notice.kind === "ok"
							? "border-emerald-400/25 bg-emerald-400/[0.07] text-emerald-200"
							: "border-rose-500/25 bg-rose-500/[0.08] text-rose-200",
					)}
				>
					{notice.text}
				</div>
			) : null}

			{bots === null ? (
				<div className="shimmer h-56 animate-pulse rounded-2xl border border-white/[0.07]" />
			) : list.length === 0 ? (
				<div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-white/[0.1] bg-[#0a0b10]/70 px-6 py-16 text-center">
					<Zap className="size-8 text-violet-300/70" />
					<h2 className="mt-4 text-[15px] font-semibold text-zinc-100">
						No bots registered in the runner
					</h2>
					<p className="mt-1 max-w-sm text-[12px] text-zinc-500">
						Deploy a Python, Go, or Node.js service to supervise its process,
						memory, and auto-restart policy here.
					</p>
					<Button
						variant="gradient"
						size="md"
						className="mt-5"
						onClick={onCreateNew}
					>
						<Plus className="size-4" /> New service
					</Button>
				</div>
			) : (
				<div className="overflow-hidden rounded-2xl border border-white/[0.08] bg-[#0d0e14] shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]">
					<div className="overflow-x-auto">
						<table className="w-full border-collapse text-left text-[12px]">
							<thead>
								<tr className="border-b border-white/[0.07] bg-[#090a0f] text-[10.5px] font-medium uppercase tracking-[0.1em] text-zinc-500">
									<th className="px-4 py-3">Service</th>
									<th className="px-4 py-3">Server</th>
									<th className="px-4 py-3">Status</th>
									<th className="px-4 py-3">PID</th>
									<th className="px-4 py-3">Memory</th>
									<th className="px-4 py-3">Uptime</th>
									<th className="px-4 py-3">Restart Policy</th>
									<th className="px-4 py-3">Restarts</th>
									<th className="px-4 py-3 text-right">Controls</th>
								</tr>
							</thead>
							<tbody className="divide-y divide-white/[0.05]">
								{list.map((bot) => {
									const canStart =
										bot.status === "stopped" || bot.status === "error";
									const canStop =
										bot.status === "running" || bot.status === "starting";
									const uptime =
										bot.status === "running"
											? formatUptime(bot.startedAt)
											: null;
									return (
										<tr
											key={bot.id}
											className="transition-colors hover:bg-white/[0.025]"
										>
											<td className="px-4 py-3">
												<button
													type="button"
													onClick={() => onInspect(bot.id)}
													className="flex items-center gap-2.5 text-left hover:text-white"
												>
													<RuntimeBadge runtime={bot.runtime} size="sm" />
													<div className="min-w-0">
														<p className="truncate font-semibold text-zinc-100">
															{bot.name}
														</p>
														<p className="truncate font-mono text-[10.5px] text-zinc-500">
															{bot.startCommand || bot.entrypoint}
														</p>
													</div>
												</button>
											</td>
											<td className="px-4 py-3">
												<span className="rounded border border-white/[0.08] bg-white/[0.03] px-2 py-0.5 text-[10.5px] text-zinc-300">
													{bot.serverName ?? "Local"}
												</span>
											</td>
											<td className="px-4 py-3">
												<div className="flex flex-col items-start gap-1">
													<StatusBadge status={bot.status} />
													{bot.autoRestartAt ? (
														<span className="font-mono text-[10px] text-amber-300">
															restarting soon…
														</span>
													) : null}
												</div>
											</td>
											<td className="px-4 py-3 font-mono text-[11.5px] text-zinc-300">
												{bot.pid ?? "—"}
											</td>
											<td className="px-4 py-3 font-mono text-[11.5px] text-zinc-300">
												{bot.memoryBytes ? formatBytes(bot.memoryBytes) : "—"}
											</td>
											<td className="px-4 py-3 font-mono text-[11.5px] text-zinc-400">
												{uptime ?? "—"}
											</td>
											<td className="px-4 py-3">
												<select
													aria-label={`Restart policy for ${bot.name}`}
													value={bot.restartPolicy}
													disabled={rowAction === `policy:${bot.id}`}
													onChange={(event) =>
														void changePolicy(
															bot,
															event.target.value as RestartPolicy,
														)
													}
													className="rounded-md border border-white/[0.09] bg-[#090a0f] px-2 py-1 text-[11.5px] text-zinc-200 focus:border-violet-400/60 focus:outline-none disabled:opacity-50"
												>
													{POLICY_OPTIONS.map((opt) => (
														<option key={opt.value} value={opt.value}>
															{opt.label}
														</option>
													))}
												</select>
											</td>
											<td className="px-4 py-3 font-mono text-[11.5px] text-zinc-400">
												{bot.restartCount}
											</td>
											<td className="px-4 py-3">
												<div className="flex items-center justify-end gap-1">
													{canStart ? (
														<IconButton
															label={`Start ${bot.name}`}
															disabled={Boolean(rowAction)}
															onClick={() =>
																void runRow(`start:${bot.id}`, () =>
																	api.startBot(bot.id),
																)
															}
															className="text-emerald-300 hover:bg-emerald-400/15 hover:text-emerald-200"
														>
															<Play className="size-3.5" />
														</IconButton>
													) : null}
													{canStop ? (
														<IconButton
															label={`Stop ${bot.name}`}
															danger
															disabled={Boolean(rowAction)}
															onClick={() =>
																void runRow(`stop:${bot.id}`, () =>
																	api.stopBot(bot.id),
																)
															}
														>
															<Square className="size-3.5" />
														</IconButton>
													) : null}
													<IconButton
														label={`Restart ${bot.name}`}
														disabled={Boolean(rowAction)}
														onClick={() =>
															void runRow(`restart:${bot.id}`, () =>
																api.restartBot(bot.id),
															)
														}
													>
														<RotateCw className="size-3.5" />
													</IconButton>
													<IconButton
														label={`Inspect & Logs for ${bot.name}`}
														onClick={() => onInspect(bot.id)}
													>
														<Terminal className="size-3.5" />
													</IconButton>
												</div>
											</td>
										</tr>
									);
								})}
							</tbody>
						</table>
					</div>
				</div>
			)}
		</div>
	);
};
