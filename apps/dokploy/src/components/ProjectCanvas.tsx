import {
	Cpu,
	Lock,
	Plus,
	ShieldCheck,
	Sparkles,
} from "lucide-react";
import type { Bot, Runtime, RuntimeInfo } from "../types";
import { cx } from "../format";
import { ServiceCard } from "./ServiceCard";

export const ProjectCanvas = ({
	bots,
	runtimes,
	selectedId,
	onSelect,
	onChanged,
	onCreateNew,
}: {
	bots: Bot[];
	runtimes: Record<Runtime, RuntimeInfo> | null;
	selectedId: string | null;
	onSelect: (id: string) => void;
	onChanged: (bot: Bot) => void;
	onCreateNew: () => void;
}) => {
	const running = bots.filter((bot) => bot.status === "running").length;
	const totalVars = bots.reduce((sum, bot) => sum + bot.variableCount, 0);

	return (
		<div className="rail-canvas-dots relative overflow-hidden rounded-2xl border border-white/[0.08] bg-[#090a0f] p-5 shadow-[inset_0_1px_0_rgba(255,255,255,0.04)] sm:p-7">
			<span
				aria-hidden
				className="pointer-events-none absolute -top-28 left-1/2 size-80 -translate-x-1/2 rounded-full bg-violet-600/12 blur-[100px]"
			/>

			{/* Central Railway-style Vault & Runtime Hub Node */}
			<div className="relative mx-auto flex max-w-2xl flex-col items-center">
				<div className="relative w-full rounded-xl border border-violet-400/25 bg-[#10111a]/95 px-4 py-3.5 shadow-[0_16px_40px_-20px_rgba(139,92,246,0.5),inset_0_1px_0_rgba(255,255,255,0.06)] backdrop-blur-md">
					<span
						aria-hidden
						className="pointer-events-none absolute inset-x-10 top-0 h-px bg-gradient-to-r from-transparent via-violet-400/60 to-transparent"
					/>
					<div className="flex flex-wrap items-center justify-between gap-3">
						<div className="flex items-center gap-3">
							<span className="flex size-9 items-center justify-center rounded-lg border border-violet-400/30 bg-violet-500/15 text-violet-200">
								<ShieldCheck className="size-4.5" />
							</span>
							<div>
								<div className="flex items-center gap-2">
									<p className="text-[12.5px] font-semibold text-zinc-100">
										Private Service Mesh & Encrypted Vault
									</p>
									<span className="rounded-full border border-emerald-400/25 bg-emerald-400/10 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
										AES-256-GCM
									</span>
								</div>
								<p className="mt-0.5 text-[11px] text-zinc-500">
									In-memory env injection · Zero disk .env files · Automatic log redaction
								</p>
							</div>
						</div>

						<div className="flex flex-wrap items-center gap-2 text-[10.5px]">
							<span className="inline-flex items-center gap-1 rounded-md border border-white/[0.08] bg-white/[0.03] px-2 py-1 text-zinc-300">
								<Lock className="size-3 text-violet-300" />
								{totalVars} encrypted secret{totalVars === 1 ? "" : "s"}
							</span>
							<span className="inline-flex items-center gap-1 rounded-md border border-white/[0.08] bg-white/[0.03] px-2 py-1 text-zinc-300">
								<Cpu className="size-3 text-sky-300" />
								{running}/{bots.length} online
							</span>
						</div>
					</div>

					{runtimes ? (
						<div className="mt-3 flex flex-wrap items-center gap-2 border-t border-white/[0.06] pt-2.5 text-[10.5px] text-zinc-500">
							<span className="inline-flex items-center gap-1 text-zinc-400">
								<Sparkles className="size-3 text-violet-400" /> Host runtimes:
							</span>
							{(["python", "go", "node"] as const).map((rt) => (
								<span
									key={rt}
									className={cx(
										"rounded border px-1.5 py-0.5 font-mono text-[10px]",
										runtimes[rt]?.available
											? "border-white/[0.08] bg-white/[0.03] text-zinc-300"
											: "border-amber-400/20 bg-amber-400/[0.05] text-amber-300/80",
									)}
								>
									{rt}:{" "}
									{runtimes[rt]?.version?.match(/\d+\.\d+(?:\.\d+)?/)?.[0] ??
										"unavailable"}
								</span>
							))}
						</div>
					) : null}

					{/* Bottom connector port dot */}
					<span
						aria-hidden
						className="absolute -bottom-1.5 left-1/2 size-3 -translate-x-1/2 rounded-full border-2 border-violet-400 bg-[#090a0f]"
					/>
				</div>

				{/* Animated Railway connector stem */}
				<div aria-hidden className="relative h-8 w-full">
					<svg
						className="h-full w-full"
						viewBox="0 0 200 32"
						preserveAspectRatio="none"
					>
						<line
							x1="100"
							y1="0"
							x2="100"
							y2="32"
							stroke="rgba(167,139,250,0.45)"
							strokeWidth="1.5"
							strokeDasharray="4 4"
							className="animate-flow"
						/>
					</svg>
				</div>
			</div>

			{/* Service Nodes Grid on Canvas */}
			<div className="relative grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
				{bots.map((bot, index) => (
					<div key={bot.id} className="relative pt-2">
						{/* Top node port indicator */}
						<span
							aria-hidden
							className={cx(
								"absolute top-0.5 left-6 z-10 size-2.5 rounded-full border-2 bg-[#090a0f]",
								bot.status === "running"
									? "border-emerald-400"
									: bot.status === "error"
										? "border-rose-400"
										: "border-zinc-500",
							)}
						/>
						<ServiceCard
							bot={bot}
							selected={selectedId === bot.id}
							onSelect={() => onSelect(bot.id)}
							onChanged={onChanged}
							style={{
								animationDelay: `${Math.min(index, 8) * 45}ms`,
							}}
							className="animate-fade-up"
						/>
					</div>
				))}

				{/* Add Service Canvas Node */}
				<div className="relative pt-2">
					<button
						type="button"
						onClick={onCreateNew}
						className="group flex h-full min-h-[184px] w-full flex-col items-center justify-center gap-2.5 rounded-xl border border-dashed border-white/[0.12] bg-white/[0.015] p-6 text-center transition-all duration-300 ease-out-expo hover:-translate-y-0.5 hover:border-violet-400/50 hover:bg-violet-500/[0.05] hover:shadow-[0_20px_40px_-20px_rgba(139,92,246,0.4)] focus-visible:outline-2 focus-visible:outline-violet-400/60"
					>
						<span className="flex size-10 items-center justify-center rounded-xl border border-white/[0.1] bg-white/[0.04] text-zinc-400 transition-all duration-300 ease-out-expo group-hover:scale-110 group-hover:border-violet-400/40 group-hover:bg-violet-500/15 group-hover:text-violet-200">
							<Plus className="size-5 transition-transform duration-300 group-hover:rotate-90" />
						</span>
						<div>
							<p className="text-[13px] font-medium text-zinc-200 group-hover:text-white">
								Deploy new service
							</p>
							<p className="mt-0.5 text-[11px] text-zinc-500">
								Git repository or file upload · Private & encrypted
							</p>
						</div>
					</button>
				</div>
			</div>
		</div>
	);
};
