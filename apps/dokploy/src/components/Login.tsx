import { useState, type FormEvent } from "react";
import { ArrowRight, ShieldCheck } from "lucide-react";
import { api, ApiError } from "../api";
import type { LoginResult } from "../types";
import { BrandMark } from "./Brand";
import { Button, ErrorNote, Field, Input } from "./ui";

export const Login = ({
	appName,
	appDescription,
	version,
	onLogin,
}: {
	appName: string;
	appDescription: string;
	version: string;
	onLogin: (result: LoginResult) => void;
}) => {
	const [username, setUsername] = useState("");
	const [password, setPassword] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);

	const submit = async (event: FormEvent) => {
		event.preventDefault();
		if (busy) return;
		setBusy(true);
		setError(null);
		try {
			const result = await api.login(username.trim(), password);
			onLogin(result);
		} catch (cause) {
			setError(
				cause instanceof ApiError ? cause.message : "Could not reach the server",
			);
			setBusy(false);
		}
	};

	return (
		<div className="relative flex min-h-screen items-center justify-center overflow-hidden px-4 py-12">
			{/* Drifting aurora glow, Railway-style */}
			<div
				aria-hidden
				className="pointer-events-none absolute -top-32 left-1/2 size-[560px] -translate-x-1/2 animate-drift rounded-full bg-violet-600/20 blur-[120px]"
			/>
			<div
				aria-hidden
				className="pointer-events-none absolute -right-32 bottom-0 size-[420px] animate-drift-rev rounded-full bg-fuchsia-500/10 blur-[110px]"
			/>
			<div
				aria-hidden
				className="pointer-events-none absolute -left-32 bottom-10 size-[360px] animate-drift rounded-full bg-sky-500/10 blur-[110px]"
			/>
			<div
				aria-hidden
				className="rail-grid pointer-events-none absolute inset-0"
				style={{
					WebkitMaskImage:
						"radial-gradient(65% 55% at 50% 35%, black, transparent 100%)",
					maskImage:
						"radial-gradient(65% 55% at 50% 35%, black, transparent 100%)",
				}}
			/>
			<div className="relative w-full max-w-[360px]">
				<div className="mb-8 flex animate-fade-up flex-col items-center text-center">
					<div className="animate-float">
						<BrandMark size="lg" />
					</div>
					<h1 className="mt-4 text-lg font-semibold tracking-tight text-white">
						{appName}
					</h1>
					<p className="mt-1 max-w-[280px] text-[12.5px] leading-relaxed text-zinc-500">
						{appDescription}
					</p>
				</div>

				<form
					onSubmit={submit}
					style={{ animationDelay: "90ms" }}
					className="relative flex animate-fade-up flex-col gap-4 overflow-hidden rounded-2xl border border-white/[0.08] bg-white/[0.03] p-6 shadow-[0_32px_80px_-24px_rgba(0,0,0,0.85),inset_0_1px_0_rgba(255,255,255,0.06)] backdrop-blur-xl transition-colors duration-300 hover:border-white/[0.14]"
				>
					<span
						aria-hidden
						className="pointer-events-none absolute inset-x-8 top-0 h-px bg-gradient-to-r from-transparent via-violet-400/60 to-transparent"
					/>
					<div>
						<p className="text-[13px] font-medium text-zinc-100">Sign in</p>
						<p className="mt-0.5 text-[11.5px] text-zinc-500">
							to continue to your dashboard
						</p>
					</div>
					<Field label="Username">
						<Input
							autoComplete="username"
							autoFocus
							placeholder="admin"
							value={username}
							onChange={(event) => setUsername(event.target.value)}
						/>
					</Field>
					<Field label="Password">
						<Input
							type="password"
							autoComplete="current-password"
							placeholder="••••••••"
							value={password}
							onChange={(event) => setPassword(event.target.value)}
						/>
					</Field>
					{error ? <ErrorNote>{error}</ErrorNote> : null}
					<Button
						type="submit"
						size="lg"
						disabled={!username.trim() || !password}
						busy={busy}
						className="mt-1 w-full"
					>
						{busy ? "Signing in" : "Sign in"}
						{!busy ? (
							<ArrowRight className="size-3.5 transition-transform duration-300 ease-out-expo group-hover/btn:translate-x-0.5" />
						) : null}
					</Button>
				</form>

				<div
					style={{ animationDelay: "180ms" }}
					className="mt-6 flex animate-fade-up flex-col items-center gap-2 text-center"
				>
					<span className="inline-flex items-center gap-1.5 rounded-full border border-violet-400/20 bg-violet-500/[0.08] px-2.5 py-1 text-[10.5px] font-medium text-violet-200/90">
						<ShieldCheck className="size-3 text-violet-300" />
						Private workspace · AES-256-GCM encrypted vault
					</span>
					<p className="text-[10.5px] text-zinc-600">
						{appName} v{version} · self-hosted
					</p>
				</div>
			</div>
		</div>
	);
};
