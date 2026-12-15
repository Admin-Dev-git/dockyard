import { useEffect, useState } from "react";
import {
	CheckCircle2,
	Cpu,
	EyeOff,
	FileX2,
	FolderLock,
	KeyRound,
	Lock,
	RefreshCw,
	ShieldCheck,
	Trash2,
} from "lucide-react";
import { api, ApiError } from "../api";
import type { Runtime, RuntimeInfo, SecurityStatus } from "../types";
import { cx } from "../format";
import { RUNTIME_META } from "../runtime";
import { Button, RuntimeBadge } from "./ui";

export const SecurityPage = ({
	runtimes,
	onBack,
}: {
	runtimes: Record<Runtime, RuntimeInfo> | null;
	onBack: () => void;
}) => {
	const [status, setStatus] = useState<SecurityStatus | null>(null);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);

	const load = async () => {
		setLoading(true);
		setError(null);
		try {
			setStatus(await api.security());
		} catch (cause) {
			setError(
				cause instanceof ApiError
					? cause.message
					: "Could not load security status",
			);
		} finally {
			setLoading(false);
		}
	};

	useEffect(() => {
		void load();
	}, []);

	const protections = [
		{
			icon: <Lock className="size-4 text-violet-300" />,
			title: "AES-256-GCM Service Vault",
			badge: status?.algorithm ?? "AES-256-GCM",
			desc: "Every service's environment variables and private SSH deploy keys are encrypted at rest in PostgreSQL using authenticated AES-256-GCM with unique random IVs.",
		},
		{
			icon: <FileX2 className="size-4 text-emerald-300" />,
			title: "Zero .env Files on Disk",
			badge: "In-Memory Only",
			desc: "Variables are never written to .env files on disk. Dockyard injects secrets directly into the child process environment in memory on startup.",
		},
		{
			icon: <EyeOff className="size-4 text-sky-300" />,
			title: "Automatic Log & Terminal Redaction",
			badge: "Active",
			desc: "Variable values, SSH keys, and host secrets are scrubbed to [REDACTED] before writing to bot.log, storing crash output, or streaming interactive terminal sessions.",
		},
		{
			icon: <Trash2 className="size-4 text-rose-300" />,
			title: "Secure Shred & Orphan Sweep on Delete",
			badge: "Zero-Fill + Wipe",
			desc: "Deleting a service kills active processes and terminals, blocks concurrent log writes, overwrites sensitive files with zeros before unlinking, and removes the entire folder.",
		},
		{
			icon: <FolderLock className="size-4 text-amber-300" />,
			title: "Private Service Isolation",
			badge: `chmod ${status?.directoryMode ?? "0700"}`,
			desc: "All services are strictly private behind authenticated dashboard sessions, with 0700 directory permissions and strict host environment allowlisting.",
		},
	];

	return (
		<div className="mx-auto w-full max-w-5xl animate-fade-in px-4 pb-16 pt-7 sm:px-7">
			<div className="mb-6 flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.07] pb-5">
				<div>
					<div className="flex items-center gap-2.5">
						<h1 className="text-[22px] font-semibold tracking-tight text-white">
							Security & Vault
						</h1>
						<span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/25 bg-emerald-400/10 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300">
							<ShieldCheck className="size-3.5" /> Protected
						</span>
					</div>
					<p className="mt-1 text-[12.5px] text-zinc-500">
						Encryption, disk isolation, and log privacy controls across all
						private services.
					</p>
				</div>
				<div className="flex items-center gap-2">
					<Button variant="secondary" size="sm" onClick={() => void load()}>
						<RefreshCw className={cx("size-3.5", loading && "animate-spin")} />{" "}
						Refresh
					</Button>
					<Button variant="ghost" size="sm" onClick={onBack}>
						Back to services
					</Button>
				</div>
			</div>

			{error ? (
				<div className="mb-4 rounded-xl border border-rose-500/25 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
					{error}
				</div>
			) : null}

			{/* Summary Stats */}
			<div className="mb-6 grid gap-3 sm:grid-cols-3">
				<div className="rounded-xl border border-white/[0.08] bg-[#0d0e14] p-4">
					<p className="text-[11px] text-zinc-500">Private Services</p>
					<p className="mt-1 text-2xl font-semibold text-white">
						{status ? status.serviceCount : "—"}
					</p>
					<p className="mt-1 text-[11px] text-emerald-300/90">
						100% authenticated & private
					</p>
				</div>
				<div className="rounded-xl border border-white/[0.08] bg-[#0d0e14] p-4">
					<p className="text-[11px] text-zinc-500">Encrypted Variables</p>
					<p className="mt-1 text-2xl font-semibold text-white">
						{status ? status.encryptedVariableCount : "—"}
					</p>
					<p className="mt-1 text-[11px] text-violet-300/90">
						Masked by default · AES-256-GCM
					</p>
				</div>
				<div className="rounded-xl border border-white/[0.08] bg-[#0d0e14] p-4">
					<p className="text-[11px] text-zinc-500">Master Key Mode</p>
					<p className="mt-1 flex items-center gap-1.5 text-[15px] font-semibold text-white">
						<KeyRound className="size-4 text-violet-300" />
						{status
							? status.explicitKeyConfigured
								? "Explicit Key"
								: "Derived HKDF Key"
							: "—"}
					</p>
					<p className="mt-1 text-[11px] text-zinc-500">
						{status?.explicitKeyConfigured
							? "Using configured secret key"
							: "Set DOCKYARD_ENCRYPTION_KEY for custom root"}
					</p>
				</div>
			</div>

			{/* Protection Cards */}
			<div className="grid gap-3 sm:grid-cols-2">
				{protections.map((item) => (
					<div
						key={item.title}
						className="rounded-xl border border-white/[0.08] bg-[#0d0e14] p-4 shadow-[inset_0_1px_0_rgba(255,255,255,0.03)]"
					>
						<div className="flex items-start justify-between gap-2">
							<div className="flex items-center gap-2.5">
								<span className="flex size-8 items-center justify-center rounded-lg border border-white/[0.08] bg-white/[0.03]">
									{item.icon}
								</span>
								<h2 className="text-[13px] font-semibold text-zinc-100">
									{item.title}
								</h2>
							</div>
							<span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/20 bg-emerald-400/[0.08] px-2 py-0.5 text-[10px] font-medium text-emerald-300">
								<CheckCircle2 className="size-3" />
								{item.badge}
							</span>
						</div>
						<p className="mt-2.5 text-[11.5px] leading-relaxed text-zinc-400">
							{item.desc}
						</p>
					</div>
				))}
			</div>

			{/* Host Runtimes */}
			<div className="mt-6 rounded-xl border border-white/[0.08] bg-[#0d0e14] p-4">
				<div className="mb-3 flex items-center gap-2">
					<Cpu className="size-4 text-sky-300" />
					<h2 className="text-[13px] font-semibold text-zinc-100">
						Host Runtime Toolchains
					</h2>
				</div>
				<div className="grid gap-2.5 sm:grid-cols-3">
					{(["python", "go", "node"] as const).map((rt) => {
						const info = runtimes?.[rt];
						return (
							<div
								key={rt}
								className="flex items-center gap-3 rounded-lg border border-white/[0.07] bg-[#090a0f] px-3 py-2.5"
							>
								<RuntimeBadge runtime={rt} size="sm" />
								<div className="min-w-0 flex-1">
									<p className="text-[12px] font-medium text-zinc-200">
										{RUNTIME_META[rt].label}
									</p>
									<p className="truncate font-mono text-[10.5px] text-zinc-500">
										{info?.available ? info.version : "Not installed"}
									</p>
								</div>
							</div>
						);
					})}
				</div>
			</div>
		</div>
	);
};
