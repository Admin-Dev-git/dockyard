import type { BotStatus, Runtime } from "./types";

export const RUNTIME_META: Record<
	Runtime,
	{ label: string; short: string; tile: string }
> = {
	python: {
		label: "Python",
		short: "py",
		tile: "border-sky-400/25 bg-sky-400/10 text-sky-300",
	},
	go: {
		label: "Go",
		short: "go",
		tile: "border-cyan-400/25 bg-cyan-400/10 text-cyan-300",
	},
	node: {
		label: "Node.js",
		short: "js",
		tile: "border-lime-400/25 bg-lime-400/10 text-lime-300",
	},
};

export const STATUS_META: Record<
	BotStatus,
	{ label: string; dot: string; pill: string; banner: string }
> = {
	running: {
		label: "Running",
		dot: "bg-emerald-400",
		pill: "border-emerald-400/20 bg-emerald-400/10 text-emerald-300",
		banner: "border-emerald-400/15 bg-emerald-400/[0.06]",
	},
	starting: {
		label: "Starting",
		dot: "bg-amber-400 animate-pulse",
		pill: "border-amber-400/20 bg-amber-400/10 text-amber-300",
		banner: "border-amber-400/15 bg-amber-400/[0.06]",
	},
	stopped: {
		label: "Stopped",
		dot: "bg-zinc-500",
		pill: "border-white/[0.08] bg-white/[0.03] text-zinc-400",
		banner: "border-white/[0.07] bg-white/[0.02]",
	},
	error: {
		label: "Failed",
		dot: "bg-rose-400",
		pill: "border-rose-400/20 bg-rose-400/10 text-rose-300",
		banner: "border-rose-400/15 bg-rose-400/[0.06]",
	},
};

export const STATUS_SUBTITLE: Record<BotStatus, string> = {
	running: "The process is live on this host.",
	starting: "Installing dependencies and starting the process.",
	stopped: "This service is not running.",
	error: "The process exited unexpectedly. Check the logs, then restart it.",
};
