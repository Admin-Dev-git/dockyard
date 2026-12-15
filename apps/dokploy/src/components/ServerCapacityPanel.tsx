import { Cpu, Globe2, HardDrive, Link2, Server } from "lucide-react";
import type { NodeResources, Runtime, RuntimeInfo, ServerNode } from "../types";
import { cx } from "../format";
import { RUNTIME_META } from "../runtime";

const formatGb = (bytes: number) =>
	`${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;

const pctUsed = (total: number | null | undefined, free: number | null | undefined) => {
	if (!total || total <= 0 || free === null || free === undefined) return null;
	const used = Math.max(0, total - free);
	return Math.min(100, Math.max(0, Math.round((used / total) * 100)));
};

const barTone = (pct: number) => {
	if (pct >= 90) return "bg-rose-400";
	if (pct >= 75) return "bg-amber-400";
	return "bg-gradient-to-r from-violet-400 to-indigo-400";
};

export const formatDiskSummary = (res: NodeResources | null | undefined) => {
	if (
		!res ||
		res.diskFreeBytes === null ||
		res.diskTotalBytes === null ||
		res.diskTotalBytes <= 0
	) {
		return null;
	}
	return `${formatGb(res.diskFreeBytes)} free / ${formatGb(res.diskTotalBytes)}`;
};

export const formatRamSummary = (res: NodeResources | null | undefined) => {
	if (!res || res.ramTotalBytes <= 0) return null;
	return `${formatGb(res.ramFreeBytes)} free / ${formatGb(res.ramTotalBytes)}`;
};

export const ServerCapacityPanel = ({
	selectedServer,
	localResources,
	localRuntimes,
	localBotCount,
}: {
	selectedServer: ServerNode | null;
	localResources: NodeResources | null;
	localRuntimes: Record<Runtime, RuntimeInfo>;
	localBotCount: number;
}) => {
	const isLocal = !selectedServer;
	const res = isLocal ? localResources : (selectedServer.resources ?? null);
	const runtimes = (isLocal ? localRuntimes : selectedServer.runtimes) ?? localRuntimes;
	const online = isLocal || selectedServer.status === "online";
	const botCount = isLocal ? localBotCount : (selectedServer.botCount ?? 0);

	const diskPct = pctUsed(res?.diskTotalBytes, res?.diskFreeBytes);
	const ramPct = pctUsed(res?.ramTotalBytes, res?.ramFreeBytes);

	return (
		<div className="rounded-xl border border-white/[0.08] bg-[#090a0f] p-3.5">
			<div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] pb-2.5">
				<div className="flex min-w-0 items-center gap-2">
					<span
						className={cx(
							"flex size-7 shrink-0 items-center justify-center rounded-lg border",
							online
								? "border-violet-400/30 bg-violet-500/15 text-violet-200"
								: "border-rose-400/25 bg-rose-500/10 text-rose-300",
						)}
					>
						{isLocal ? (
							<Cpu className="size-3.5" />
						) : selectedServer.mode === "outbound" ? (
							<Link2 className="size-3.5" />
						) : (
							<Globe2 className="size-3.5" />
						)}
					</span>
					<div className="min-w-0">
						<div className="flex flex-wrap items-center gap-1.5">
							<span className="truncate text-[12px] font-semibold text-zinc-100">
								{isLocal ? "Primary Server (Local)" : selectedServer.name}
							</span>
							<span
								className={cx(
									"inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[9.5px] font-medium",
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
								{isLocal
									? "Built-in host"
									: selectedServer.mode === "outbound"
										? "Reverse Link"
										: "Direct"}
							</span>
						</div>
						<p className="truncate text-[10.5px] text-zinc-500">
							{res?.osInfo ??
								selectedServer?.osInfo ??
								"Waiting for node telemetry"}{" "}
							· {botCount} service{botCount === 1 ? "" : "s"}
						</p>
					</div>
				</div>

				<div className="flex flex-wrap gap-1">
					{(["python", "go", "node"] as const).map((rt) => (
						<span
							key={rt}
							className={cx(
								"rounded border px-1.5 py-0.5 font-mono text-[9.5px]",
								runtimes[rt]?.available
									? "border-white/[0.08] bg-white/[0.03] text-zinc-300"
									: "border-amber-400/20 bg-amber-400/[0.05] text-amber-300/80",
							)}
						>
							{RUNTIME_META[rt].short}:{" "}
							{runtimes[rt]?.version?.match(/\d+\.\d+(?:\.\d+)?/)?.[0] ?? "n/a"}
						</span>
					))}
				</div>
			</div>

			<div className="mt-3 grid gap-3 sm:grid-cols-2">
				{/* Storage / Disk Space */}
				<div className="rounded-lg border border-white/[0.06] bg-[#0d0e14] p-2.5">
					<div className="flex items-center justify-between text-[11px]">
						<span className="inline-flex items-center gap-1.5 font-medium text-zinc-300">
							<HardDrive className="size-3.5 text-violet-300" />
							Disk Space
						</span>
						<span className="font-mono text-[10.5px] text-zinc-300">
							{formatDiskSummary(res) ?? "Pending update"}
						</span>
					</div>
					<div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-white/[0.07]">
						<div
							className={cx(
								"h-full rounded-full transition-all duration-300",
								diskPct !== null ? barTone(diskPct) : "bg-zinc-700",
							)}
							style={{ width: `${diskPct ?? 0}%` }}
						/>
					</div>
					<p className="mt-1.5 flex items-center justify-between text-[10px] text-zinc-500">
						<span>
							{res?.diskTotalBytes != null && res?.diskFreeBytes != null
								? `${formatGb(res.diskTotalBytes - res.diskFreeBytes)} used`
								: isLocal
									? "Inspecting filesystem…"
									: "Redeploy worker for disk stats"}
						</span>
						{diskPct !== null ? (
							<span className="font-mono text-zinc-400">{diskPct}% used</span>
						) : null}
					</p>
				</div>

				{/* Memory / RAM */}
				<div className="rounded-lg border border-white/[0.06] bg-[#0d0e14] p-2.5">
					<div className="flex items-center justify-between text-[11px]">
						<span className="inline-flex items-center gap-1.5 font-medium text-zinc-300">
							<Server className="size-3.5 text-indigo-300" />
							Memory &amp; CPU
						</span>
						<span className="font-mono text-[10.5px] text-zinc-300">
							{formatRamSummary(res) ?? "Waiting"}
						</span>
					</div>
					<div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-white/[0.07]">
						<div
							className={cx(
								"h-full rounded-full transition-all duration-300",
								ramPct !== null ? barTone(ramPct) : "bg-zinc-700",
							)}
							style={{ width: `${ramPct ?? 0}%` }}
						/>
					</div>
					<p className="mt-1.5 flex items-center justify-between text-[10px] text-zinc-500">
						<span>
							{res
								? `${res.cpus} vCPU · ${formatGb(res.ramTotalBytes - res.ramFreeBytes)} used`
								: isLocal
									? "Loading host stats…"
									: selectedServer?.osInfo ?? "Offline"}
						</span>
						{ramPct !== null ? (
							<span className="font-mono text-zinc-400">{ramPct}% used</span>
						) : null}
					</p>
				</div>
			</div>
		</div>
	);
};
