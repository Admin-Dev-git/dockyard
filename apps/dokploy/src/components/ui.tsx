import {
	useEffect,
	type ButtonHTMLAttributes,
	type InputHTMLAttributes,
	type ReactNode,
	type TextareaHTMLAttributes,
} from "react";
import { Loader2, Lock, ShieldCheck, X } from "lucide-react";
import { cx } from "../format";
import { RUNTIME_META, STATUS_META } from "../runtime";
import type { BotStatus, Runtime } from "../types";

type ButtonVariant = "primary" | "secondary" | "ghost" | "danger" | "gradient";

const BUTTON_STYLES: Record<ButtonVariant, string> = {
	primary:
		"bg-white text-zinc-950 shadow-[inset_0_1px_0_rgba(255,255,255,0.9),0_10px_24px_-12px_rgba(255,255,255,0.4)] hover:bg-zinc-100 hover:shadow-[inset_0_1px_0_rgba(255,255,255,0.9),0_14px_32px_-12px_rgba(255,255,255,0.45)] [--sheen-color:rgba(124,92,252,0.22)] focus-visible:outline-white/70",
	gradient:
		"bg-gradient-to-r from-violet-500 via-fuchsia-500 to-indigo-500 text-white shadow-[0_10px_28px_-10px_rgba(196,82,252,0.65),inset_0_1px_0_rgba(255,255,255,0.25)] hover:brightness-110 hover:shadow-[0_14px_36px_-10px_rgba(196,82,252,0.75),inset_0_1px_0_rgba(255,255,255,0.25)] focus-visible:outline-fuchsia-300/70",
	secondary:
		"border border-white/[0.09] bg-white/[0.04] text-zinc-200 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] backdrop-blur-sm hover:border-white/[0.2] hover:bg-white/[0.08] hover:text-white hover:shadow-[0_10px_24px_-12px_rgba(255,255,255,0.25),inset_0_1px_0_rgba(255,255,255,0.08)] focus-visible:outline-white/40",
	ghost:
		"text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-50 focus-visible:outline-white/40",
	danger:
		"border border-rose-500/20 bg-rose-500/[0.06] text-rose-300 hover:border-rose-400/35 hover:bg-rose-500/[0.14] hover:text-rose-100 hover:shadow-[0_10px_24px_-12px_rgba(244,63,94,0.55)] focus-visible:outline-rose-400/60",
};

export const Button = ({
	variant = "primary",
	size = "md",
	busy = false,
	className,
	children,
	disabled,
	...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
	variant?: ButtonVariant;
	size?: "sm" | "md" | "lg";
	busy?: boolean;
}) => (
	<button
		type="button"
		disabled={disabled || busy}
		className={cx(
			"btn-sheen group/btn inline-flex shrink-0 items-center justify-center gap-1.5 overflow-hidden rounded-lg font-medium whitespace-nowrap select-none transition-all duration-200 ease-out-expo hover:-translate-y-px focus-visible:outline-2 focus-visible:outline-offset-2 active:translate-y-0 active:scale-[0.97] disabled:pointer-events-none disabled:opacity-40 disabled:hover:translate-y-0",
			size === "sm"
				? "h-7 rounded-md px-2.5 text-xs"
				: size === "lg"
					? "h-9 px-4 text-[13px]"
					: "h-8 px-3 text-[13px]",
			BUTTON_STYLES[variant],
			className,
		)}
		{...props}
	>
		{busy ? (
			<Loader2 className="size-3.5 shrink-0 animate-spin" />
		) : null}
		{children}
	</button>
);

export const IconButton = ({
	label,
	title,
	danger = false,
	className,
	children,
	...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
	label: string;
	danger?: boolean;
}) => (
	<button
		type="button"
		aria-label={label}
		title={title ?? label}
		className={cx(
			"inline-flex size-7 items-center justify-center rounded-lg text-zinc-500 transition-all duration-200 ease-out-expo hover:scale-105 hover:bg-white/[0.08] hover:text-zinc-50 hover:shadow-[0_6px_16px_-6px_rgba(0,0,0,0.7)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/40 active:scale-90 disabled:pointer-events-none disabled:opacity-40 disabled:hover:scale-100",
			danger &&
				"hover:bg-rose-500/[0.12] hover:text-rose-200 hover:shadow-[0_6px_18px_-6px_rgba(244,63,94,0.5)] focus-visible:outline-rose-400/60",
			className,
		)}
		{...props}
	>
		{children}
	</button>
);

const FIELD_STYLES =
	"w-full rounded-lg border border-white/[0.09] bg-[#09090e] px-3 py-2 text-sm text-zinc-100 shadow-[inset_0_1px_0_rgba(255,255,255,0.03)] placeholder:text-zinc-600 transition-all duration-200 ease-out-expo hover:border-white/[0.18] focus:border-violet-400/60 focus:bg-[#07070b] focus:ring-4 focus:ring-violet-400/10 focus:outline-none disabled:opacity-50";

export const Input = ({
	className,
	...props
}: InputHTMLAttributes<HTMLInputElement>) => (
	<input className={cx(FIELD_STYLES, className)} {...props} />
);

export const Textarea = ({
	className,
	...props
}: TextareaHTMLAttributes<HTMLTextAreaElement>) => (
	<textarea className={cx(FIELD_STYLES, "resize-y", className)} {...props} />
);

export const Segmented = <T extends string>({
	value,
	options,
	onChange,
	className,
}: {
	value: T;
	options: { value: T; label: string; icon?: ReactNode }[];
	onChange: (value: T) => void;
	className?: string;
}) => {
	const count = Math.max(1, options.length);
	const index = Math.max(
		0,
		options.findIndex((option) => option.value === value),
	);
	return (
		<div
			className={cx(
				"relative grid rounded-lg border border-white/[0.08] bg-[#09090e] p-0.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]",
				className,
			)}
			style={{ gridTemplateColumns: `repeat(${count}, minmax(0, 1fr))` }}
		>
			<span
				aria-hidden
				className="absolute top-[2px] bottom-[2px] left-[2px] rounded-md border border-white/[0.1] bg-white/[0.08] shadow-[0_6px_16px_-8px_rgba(0,0,0,0.8)] transition-transform duration-300 ease-out-expo"
				style={{
					width: `calc((100% - 4px) / ${count})`,
					transform: `translateX(${index * 100}%)`,
				}}
			/>
			{options.map((option) => {
				const active = option.value === value;
				return (
					<button
						key={option.value}
						type="button"
						onClick={() => onChange(option.value)}
						aria-pressed={active}
						className={cx(
							"relative z-10 inline-flex items-center justify-center gap-1.5 rounded-md px-2.5 py-1.5 text-[11.5px] font-medium whitespace-nowrap transition-colors duration-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-400/60",
							active ? "text-zinc-50" : "text-zinc-500 hover:text-zinc-200",
						)}
					>
						{option.icon ? (
							<span
								className={cx(
									"inline-flex transition-transform duration-200",
									active && "-translate-y-px scale-110",
								)}
							>
								{option.icon}
							</span>
						) : null}
						{option.label}
					</button>
				);
			})}
		</div>
	);
};

export const Field = ({
	label,
	hint,
	children,
}: {
	label: string;
	hint?: ReactNode;
	children: ReactNode;
}) => (
	<label className="flex flex-col gap-1.5">
		<span className="text-[11px] font-medium tracking-wide text-zinc-400">
			{label}
		</span>
		{children}
		{hint ? (
			<span className="text-[11px] leading-relaxed text-zinc-600">{hint}</span>
		) : null}
	</label>
);

export const Card = ({
	className,
	children,
}: {
	className?: string;
	children?: ReactNode;
}) => (
	<div
		className={cx(
			"animate-fade-up rounded-xl border border-white/[0.08] bg-[#0e0f15]/95 shadow-[0_24px_60px_-24px_rgba(0,0,0,0.85),inset_0_1px_0_rgba(255,255,255,0.05)] backdrop-blur-xl",
			className,
		)}
	>
		{children}
	</div>
);

export const ErrorNote = ({ children }: { children: ReactNode }) => (
	<p className="animate-slide-down rounded-lg border border-rose-500/25 bg-rose-500/10 px-3 py-2 text-xs text-rose-200 shadow-[0_10px_24px_-14px_rgba(244,63,94,0.6)]">
		{children}
	</p>
);

export const RuntimeBadge = ({
	runtime,
	size = "md",
}: {
	runtime: Runtime;
	size?: "sm" | "md" | "lg";
}) => {
	const meta = RUNTIME_META[runtime];
	return (
		<span
			className={cx(
				"flex shrink-0 items-center justify-center border font-semibold uppercase shadow-[inset_0_1px_0_rgba(255,255,255,0.08)] transition-transform duration-300 ease-out-expo",
				meta.tile,
				size === "sm"
					? "size-6 rounded-md text-[9px]"
					: size === "lg"
						? "size-10 rounded-lg text-[11px]"
						: "size-8 rounded-lg text-[10px]",
			)}
		>
			{meta.short}
		</span>
	);
};

export const StatusBadge = ({ status }: { status: BotStatus }) => {
	const meta = STATUS_META[status] ?? STATUS_META.stopped;
	return (
		<span
			className={cx(
				"inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] font-medium shadow-[inset_0_1px_0_rgba(255,255,255,0.05)] transition-all duration-300",
				meta.pill,
			)}
		>
			<span className="relative flex size-1.5 shrink-0">
				{status === "running" ? (
					<span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-400 opacity-60" />
				) : null}
				<span
					className={cx(
						"relative inline-flex size-1.5 rounded-full",
						meta.dot,
					)}
				/>
			</span>
			{meta.label}
		</span>
	);
};

export const PrivateVaultBadge = ({ compact = false }: { compact?: boolean }) => (
	<span
		title="Private service with AES-256-GCM encrypted secrets"
		className="inline-flex shrink-0 items-center gap-1 rounded-full border border-violet-400/20 bg-violet-500/[0.08] px-2 py-0.5 text-[10px] font-medium text-violet-200/90"
	>
		{compact ? (
			<Lock className="size-2.5 text-violet-300" />
		) : (
			<ShieldCheck className="size-3 text-violet-300" />
		)}
		{compact ? "Private" : "Private · Encrypted"}
	</span>
);

export const ConfirmDialog = ({
	open,
	title,
	description,
	confirmLabel = "Confirm",
	busy = false,
	danger = false,
	onConfirm,
	onCancel,
}: {
	open: boolean;
	title: string;
	description: string;
	confirmLabel?: string;
	busy?: boolean;
	danger?: boolean;
	onConfirm: () => void;
	onCancel: () => void;
}) => {
	useEffect(() => {
		if (!open) return;
		const onKey = (event: KeyboardEvent) => {
			if (event.key === "Escape" && !busy) onCancel();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [open, busy, onCancel]);

	if (!open) return null;

	return (
		<div
			className="fixed inset-0 z-50 flex animate-fade-in items-center justify-center bg-black/75 px-4 backdrop-blur-md"
			onMouseDown={(event) => {
				if (event.target === event.currentTarget && !busy) onCancel();
			}}
		>
			<div className="relative w-full max-w-md animate-scale-in overflow-hidden rounded-2xl border border-white/[0.1] bg-[#0e0f16] p-6 shadow-[0_32px_96px_-24px_rgba(0,0,0,0.95)] ring-1 ring-white/[0.05]">
				<div className="flex items-start justify-between gap-3">
					<h3 className="text-[15px] font-semibold text-white">{title}</h3>
					<IconButton label="Close dialog" disabled={busy} onClick={onCancel}>
						<X className="size-4" />
					</IconButton>
				</div>
				<p className="mt-2 text-[12.5px] leading-relaxed text-zinc-400">
					{description}
				</p>
				<div className="mt-6 flex items-center justify-end gap-2">
					<Button variant="ghost" disabled={busy} onClick={onCancel}>
						Cancel
					</Button>
					<Button
						variant={danger ? "danger" : "primary"}
						busy={busy}
						onClick={onConfirm}
					>
						{confirmLabel}
					</Button>
				</div>
			</div>
		</div>
	);
};
