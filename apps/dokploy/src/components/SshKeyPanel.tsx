import { useState, type ReactNode } from "react";
import {
	Check,
	Copy,
	Eye,
	EyeOff,
	KeyRound,
	RefreshCw,
} from "lucide-react";
import { cx } from "../format";
import { Button, IconButton, Textarea } from "./ui";

const CopyButton = ({
	copied,
	onClick,
	label = "Copy",
}: {
	copied: boolean;
	onClick: () => void;
	label?: string;
}) => (
	<button
		type="button"
		onClick={onClick}
		className={cx(
			"inline-flex h-6 shrink-0 items-center gap-1 rounded-md border px-2 text-[10.5px] font-medium transition-all duration-200 ease-out-expo focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-400/60 active:scale-95",
			copied
				? "border-emerald-400/30 bg-emerald-400/[0.12] text-emerald-200"
				: "border-white/[0.1] bg-white/[0.05] text-zinc-300 hover:border-white/[0.22] hover:bg-white/[0.09] hover:text-white",
		)}
	>
		{copied ? (
			<Check className="size-3 animate-pop-in" />
		) : (
			<Copy className="size-3" />
		)}
		{copied ? "Copied" : label}
	</button>
);

const LinkButton = ({
	children,
	onClick,
}: {
	children: ReactNode;
	onClick: () => void;
}) => (
	<button
		type="button"
		onClick={onClick}
		className="inline-flex items-center gap-1.5 rounded-md text-[10.5px] text-zinc-500 transition-colors duration-200 hover:text-zinc-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-400/60"
	>
		{children}
	</button>
);

export const SshKeyPanel = ({
	generating,
	error,
	privateKey,
	publicKey,
	fingerprint,
	manual,
	onGenerate,
	onUseManual,
	onPrivateKeyChange,
}: {
	generating: boolean;
	error: string | null;
	privateKey: string;
	publicKey: string;
	fingerprint: string;
	manual: boolean;
	onGenerate: () => void;
	onUseManual: (manual: boolean) => void;
	onPrivateKeyChange: (value: string) => void;
}) => {
	const [revealed, setRevealed] = useState(false);
	const [copied, setCopied] = useState<"public" | "private" | null>(null);

	const copy = async (text: string, kind: "public" | "private") => {
		try {
			await navigator.clipboard.writeText(text);
		} catch {
			const area = document.createElement("textarea");
			area.value = text;
			area.style.position = "fixed";
			area.style.opacity = "0";
			document.body.appendChild(area);
			area.select();
			document.execCommand("copy");
			document.body.removeChild(area);
		}
		setCopied(kind);
		window.setTimeout(() => {
			setCopied((current) => (current === kind ? null : current));
		}, 1800);
	};

	const ready = Boolean(publicKey && privateKey);

	return (
		<div className="animate-slide-down rounded-xl border border-amber-400/[0.16] bg-[linear-gradient(150deg,rgba(251,191,36,0.05),rgba(139,92,246,0.035))] p-3.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]">
			<div className="flex items-start gap-3">
				<span className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-amber-400/25 bg-amber-400/10 text-amber-300 shadow-[0_8px_20px_-10px_rgba(251,191,36,0.6)]">
					<KeyRound className="size-4" />
				</span>
				<div className="min-w-0 flex-1">
					<div className="flex flex-wrap items-center gap-2">
						<p className="text-[12px] font-semibold text-zinc-100">
							SSH deploy key
						</p>
						<span className="rounded-full border border-amber-400/25 bg-amber-400/[0.08] px-1.5 py-px text-[9.5px] font-medium text-amber-300">
							Private repository
						</span>
					</div>
					<p className="mt-0.5 text-[11px] leading-relaxed text-zinc-500">
						{manual || ready
							? "Dockyard authenticates with this key, then stores it with the service."
							: "Generate a key pair, then add the public key to GitHub. Dockyard keeps the private half and uses it to clone and pull."}
					</p>
				</div>
			</div>

			{manual ? (
				<div className="mt-3 flex flex-col gap-2">
					<label className="flex flex-col gap-1.5">
						<span className="text-[11px] font-medium tracking-wide text-zinc-400">
							Private key
						</span>
						<Textarea
							rows={4}
							placeholder={"-----BEGIN OPENSSH PRIVATE KEY-----\n…"}
							value={privateKey}
							onChange={(event) => onPrivateKeyChange(event.target.value)}
							spellCheck={false}
							autoComplete="off"
							className="font-mono text-[10.5px]"
						/>
						<span className="text-[10.5px] leading-relaxed text-zinc-600">
							Unencrypted PEM or OpenSSH key. Stored with this service and used
							for every clone and upgrade.
						</span>
					</label>
					<LinkButton onClick={() => onUseManual(false)}>
						<RefreshCw className="size-3" /> Generate a new SSH key instead
					</LinkButton>
				</div>
			) : ready ? (
				<div className="mt-3 flex flex-col gap-2">
					<div className="overflow-hidden rounded-lg border border-white/[0.08] bg-black/40">
						<div className="flex items-center justify-between gap-2 border-b border-white/[0.06] px-3 py-2">
							<span className="flex min-w-0 items-center gap-2">
								<span className="flex size-4 shrink-0 items-center justify-center rounded-full bg-white text-[9.5px] font-bold text-zinc-950">
									1
								</span>
								<span className="truncate text-[11px] font-medium text-zinc-200">
									Copy the public key to GitHub
								</span>
							</span>
							<CopyButton
								copied={copied === "public"}
								onClick={() => void copy(publicKey, "public")}
							/>
						</div>
						<pre className="max-h-24 overflow-auto px-3 py-2 font-mono text-[10.5px] leading-relaxed break-all whitespace-pre-wrap text-zinc-300 select-all">
							{publicKey}
						</pre>
						<div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-white/[0.05] bg-white/[0.015] px-3 py-1.5 text-[10px] text-zinc-600">
							<span>
								GitHub → repository → Settings → Deploy keys → Add deploy key
							</span>
							{fingerprint ? (
								<span className="font-mono text-zinc-500">{fingerprint}</span>
							) : null}
						</div>
					</div>

					<div className="overflow-hidden rounded-lg border border-white/[0.08] bg-black/40">
						<div className="flex items-center justify-between gap-2 border-b border-white/[0.06] px-3 py-2">
							<span className="flex min-w-0 flex-wrap items-center gap-2">
								<span className="flex size-4 shrink-0 items-center justify-center rounded-full bg-white text-[9.5px] font-bold text-zinc-950">
									2
								</span>
								<span className="text-[11px] font-medium text-zinc-200">
									Private key stays in Dockyard
								</span>
								<span className="rounded-full border border-emerald-400/20 bg-emerald-400/10 px-1.5 py-px text-[9.5px] font-medium text-emerald-300">
									auto-saved
								</span>
							</span>
							<span className="flex shrink-0 items-center gap-1">
								<IconButton
									label={revealed ? "Hide private key" : "Reveal private key"}
									onClick={() => setRevealed((current) => !current)}
								>
									{revealed ? (
										<EyeOff className="size-3.5" />
									) : (
										<Eye className="size-3.5" />
									)}
								</IconButton>
								<CopyButton
									copied={copied === "private"}
									onClick={() => void copy(privateKey, "private")}
								/>
							</span>
						</div>
						{revealed ? (
							<pre className="max-h-32 animate-fade-in overflow-auto px-3 py-2 font-mono text-[10.5px] leading-relaxed break-all whitespace-pre-wrap text-zinc-400 select-all">
								{privateKey}
							</pre>
						) : (
							<p className="px-3 py-2 font-mono text-[10.5px] tracking-[0.2em] text-zinc-600 select-none">
								••••••••••••••••••••••••••••••••••••
							</p>
						)}
						<p className="border-t border-white/[0.05] bg-white/[0.015] px-3 py-1.5 text-[10px] text-zinc-600">
							Used automatically to clone and pull this repository. Keep it
							secret.
						</p>
					</div>

					<div className="flex flex-wrap items-center gap-3">
						<LinkButton onClick={onGenerate}>
							<RefreshCw
								className={cx(
									"size-3",
									generating && "animate-spin",
								)}
							/>
							Regenerate key
						</LinkButton>
						<span className="text-[10px] text-zinc-800">·</span>
						<LinkButton onClick={() => onUseManual(true)}>
							Paste an existing key instead
						</LinkButton>
					</div>
				</div>
			) : (
				<div className="mt-3 flex flex-wrap items-center gap-2.5">
					<Button
						size="sm"
						busy={generating}
						disabled={generating}
						onClick={onGenerate}
					>
						{generating ? null : <KeyRound className="size-3.5" />}
						{generating ? "Generating" : "Generate SSH key"}
					</Button>
					<LinkButton onClick={() => onUseManual(true)}>
						or paste an existing private key
					</LinkButton>
				</div>
			)}

			{error ? (
				<p className="mt-2 animate-slide-down rounded-md border border-rose-500/25 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-200">
					{error}
				</p>
			) : null}
		</div>
	);
};
