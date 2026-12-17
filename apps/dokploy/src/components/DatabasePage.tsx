import { useCallback, useEffect, useState } from "react";
import {
	Activity,
	AlertTriangle,
	ArrowLeftRight,
	CheckCircle2,
	Clock,
	Database,
	HardDrive,
	Lock,
	Network,
	RefreshCw,
	Server,
	ShieldCheck,
	Trash2,
} from "lucide-react";
import { api, ApiError } from "../api";
import type { DatabaseHealth, TcpDbTestResult } from "../types";
import { cx, formatBytes, formatRelative } from "../format";
import { Button, Input } from "./ui";

type ProbeSample = {
	at: string;
	ok: boolean;
	latencyMs: number | null;
};

const formatDuration = (seconds: number | null) => {
	if (seconds === null || !Number.isFinite(seconds)) return "—";
	if (seconds < 60) return `${seconds}s`;
	const mins = Math.floor(seconds / 60);
	if (mins < 60) return `${mins}m ${seconds % 60}s`;
	const hours = Math.floor(mins / 60);
	if (hours < 24) return `${hours}h ${mins % 60}m`;
	const days = Math.floor(hours / 24);
	return `${days}d ${hours % 24}h`;
};

export const DatabasePage = ({ onBack }: { onBack: () => void }) => {
	const [health, setHealth] = useState<DatabaseHealth | null>(null);
	const [samples, setSamples] = useState<ProbeSample[]>([]);
	const [loading, setLoading] = useState(true);
	const [autoRefresh, setAutoRefresh] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const [backupUrl, setBackupUrl] = useState("");
	const [testingTcp, setTestingTcp] = useState(false);
	const [tcpResult, setTcpResult] = useState<TcpDbTestResult | null>(null);
	const [savingBackup, setSavingBackup] = useState(false);
	const [syncingBackup, setSyncingBackup] = useState(false);
	const [switchingTarget, setSwitchingTarget] = useState(false);
	const [backupNotice, setBackupNotice] = useState<string | null>(null);

	const runProbe = useCallback(async () => {
		setLoading(true);
		setError(null);
		try {
			const data = await api.dbHealth();
			setHealth(data);
			setSamples((prev) => [
				...prev.slice(-23),
				{
					at: data.checkedAt,
					ok: data.connected,
					latencyMs: data.latencyMs,
				},
			]);
		} catch (cause) {
			setError(
				cause instanceof ApiError
					? cause.message
					: "Could not reach Dockyard API for database probe",
			);
		} finally {
			setLoading(false);
		}
	}, []);

	useEffect(() => {
		void runProbe();
	}, [runProbe]);

	useEffect(() => {
		if (!autoRefresh) return;
		const timer = setInterval(() => {
			if (!document.hidden) void runProbe();
		}, 5000);
		return () => clearInterval(timer);
	}, [autoRefresh, runProbe]);

	const testTcp = async () => {
		if (!backupUrl.trim() || testingTcp) return;
		setTestingTcp(true);
		setTcpResult(null);
		setBackupNotice(null);
		setError(null);
		try {
			setTcpResult(await api.testBackupDb(backupUrl));
		} catch (cause) {
			setError(
				cause instanceof ApiError ? cause.message : "TCP test request failed",
			);
		} finally {
			setTestingTcp(false);
		}
	};

	const saveBackup = async () => {
		if (!backupUrl.trim() || savingBackup) return;
		setSavingBackup(true);
		setError(null);
		setBackupNotice(null);
		try {
			const updated = await api.saveBackupDb(backupUrl);
			setHealth(updated);
			setBackupUrl("");
			setTcpResult(null);
			setBackupNotice("Backup TCP database verified, encrypted, and synced.");
		} catch (cause) {
			setError(
				cause instanceof ApiError
					? cause.message
					: "Could not save backup database",
			);
		} finally {
			setSavingBackup(false);
		}
	};

	const removeBackup = async () => {
		if (savingBackup) return;
		setSavingBackup(true);
		setError(null);
		setBackupNotice(null);
		try {
			const updated = await api.removeBackupDb();
			setHealth(updated);
			setBackupNotice("Removed saved backup database configuration.");
		} catch (cause) {
			setError(
				cause instanceof ApiError
					? cause.message
					: "Could not remove backup database",
			);
		} finally {
			setSavingBackup(false);
		}
	};

	const syncNow = async () => {
		if (syncingBackup) return;
		setSyncingBackup(true);
		setError(null);
		setBackupNotice(null);
		try {
			const res = await api.syncBackupDb();
			await runProbe();
			if (res.synced) {
				setBackupNotice("Backup database synced cleanly with Main DB.");
			} else if (res.error) {
				setError(res.error);
			}
		} catch (cause) {
			setError(
				cause instanceof ApiError ? cause.message : "Backup sync failed",
			);
		} finally {
			setSyncingBackup(false);
		}
	};

	const switchTarget = async (target: "main" | "backup") => {
		if (switchingTarget) return;
		setSwitchingTarget(true);
		setError(null);
		setBackupNotice(null);
		try {
			const updated = await api.switchDbTarget(target);
			setHealth(updated);
			setBackupNotice(
				target === "main"
					? "Switched active database back to Main DB."
					: "Switched active database to Backup DB.",
			);
		} catch (cause) {
			setError(
				cause instanceof ApiError ? cause.message : "Could not switch DB",
			);
		} finally {
			setSwitchingTarget(false);
		}
	};

	const latencies = samples
		.map((s) => s.latencyMs)
		.filter((v): v is number => v !== null);
	const maxLatency = Math.max(10, ...latencies);
	const avgLatency =
		latencies.length > 0
			? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length)
			: null;

	const connRatio =
		health?.activeConnections !== null &&
		health?.activeConnections !== undefined &&
		health?.maxConnections
			? Math.min(
					100,
					Math.round(
						(health.activeConnections / health.maxConnections) * 100,
					),
				)
			: 0;

	return (
		<div className="mx-auto w-full max-w-5xl animate-fade-in px-4 pb-16 pt-7 sm:px-7">
			{/* Header */}
			<div className="mb-6 flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.07] pb-5">
				<div>
					<div className="flex flex-wrap items-center gap-2.5">
						<h1 className="text-[22px] font-semibold tracking-tight text-white">
							Database Health
						</h1>
						{health ? (
							health.connected ? (
								<span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/25 bg-emerald-400/10 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300">
									<span className="relative flex size-1.5">
										<span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-400 opacity-60" />
										<span className="relative inline-flex size-1.5 rounded-full bg-emerald-400" />
									</span>
									PostgreSQL Healthy
								</span>
							) : (
								<span className="inline-flex items-center gap-1.5 rounded-full border border-rose-400/25 bg-rose-500/10 px-2.5 py-0.5 text-[11px] font-medium text-rose-300">
									<AlertTriangle className="size-3" /> Unreachable
								</span>
							)
						) : null}
					</div>
					<p className="mt-1 text-[12.5px] text-zinc-500">
						Live PostgreSQL connectivity, round-trip query latency, connection
						pool, and encrypted table health.
					</p>
				</div>

				<div className="flex flex-wrap items-center gap-2">
					<button
						type="button"
						onClick={() => setAutoRefresh((v) => !v)}
						className={cx(
							"inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium transition-colors",
							autoRefresh
								? "border-violet-400/35 bg-violet-500/15 text-violet-200"
								: "border-white/[0.08] bg-white/[0.03] text-zinc-400 hover:text-zinc-200",
						)}
					>
						<Activity className="size-3.5" />
						Auto-probe (5s)
					</button>
					<Button
						variant="secondary"
						size="sm"
						busy={loading}
						onClick={() => void runProbe()}
					>
						{!loading ? <RefreshCw className="size-3.5" /> : null}
						Run Probe
					</Button>
					<Button variant="ghost" size="sm" onClick={onBack}>
						Back to services
					</Button>
				</div>
			</div>

			{error ? (
				<div className="mb-5 rounded-xl border border-rose-500/25 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
					{error}
				</div>
			) : null}

			{health && !health.connected && health.error ? (
				<div className="mb-5 rounded-xl border border-rose-500/25 bg-rose-500/[0.08] p-4">
					<p className="text-[12.5px] font-semibold text-rose-200">
						PostgreSQL Connection Error
					</p>
					<p className="mt-1 font-mono text-[11.5px] text-rose-300/90">
						{health.error}
					</p>
				</div>
			) : null}

			{/* Connection Banner */}
			<div className="mb-6 rounded-2xl border border-white/[0.08] bg-[#0d0e14] p-4 shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]">
				<div className="flex flex-wrap items-center justify-between gap-4">
					<div className="flex items-center gap-3">
						<span
							className={cx(
								"flex size-10 items-center justify-center rounded-xl border",
								health?.connected
									? "border-emerald-400/25 bg-emerald-400/10 text-emerald-300"
									: "border-rose-400/25 bg-rose-500/10 text-rose-300",
							)}
						>
							<Database className="size-5" />
						</span>
						<div>
							<div className="flex flex-wrap items-center gap-2">
								<p className="text-[14px] font-semibold text-white">
									{health?.serverVersion ?? "PostgreSQL"}
								</p>
								{health?.databaseName ? (
									<span className="rounded border border-white/[0.08] bg-white/[0.04] px-2 py-0.5 font-mono text-[10.5px] text-zinc-300">
										db: {health.databaseName}
									</span>
								) : null}
								{health ? (
									<span
										className={cx(
											"rounded-full border px-2 py-0.5 text-[10px] font-medium",
											health.activeTarget === "backup"
												? "border-amber-400/35 bg-amber-400/10 text-amber-200"
												: "border-violet-400/30 bg-violet-500/10 text-violet-200",
										)}
									>
										{health.activeTarget === "backup"
											? "Backup Failover Active"
											: "Main DB Active"}
									</span>
								) : null}
							</div>
							<p className="mt-0.5 font-mono text-[11px] text-zinc-500">
								{health ? `${health.host}:${health.port}` : "Probing host…"} ·
								credentials hidden
							</p>
						</div>
					</div>
					<div className="flex items-center gap-4 text-[11.5px] text-zinc-400">
						<span className="inline-flex items-center gap-1.5">
							<Clock className="size-3.5 text-zinc-500" />
							Uptime: {formatDuration(health?.uptimeSeconds ?? null)}
						</span>
						<span className="inline-flex items-center gap-1.5">
							<CheckCircle2
								className={cx(
									"size-3.5",
									health?.schemaReady ? "text-emerald-300" : "text-amber-300",
								)}
							/>
							Schema: {health?.schemaReady ? "Ready" : "Pending"}
						</span>
					</div>
				</div>
			</div>

			{/* 4 Metric Cards */}
			<div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
				<div className="rounded-xl border border-white/[0.08] bg-[#0d0e14] p-4">
					<div className="flex items-center justify-between text-[11px] text-zinc-500">
						<span>Query Latency</span>
						<Activity className="size-3.5 text-violet-300" />
					</div>
					<p className="mt-2 font-mono text-2xl font-semibold text-white">
						{health?.latencyMs !== null && health?.latencyMs !== undefined
							? `${health.latencyMs} ms`
							: "—"}
					</p>
					<p className="mt-1 text-[11px] text-zinc-500">
						{avgLatency !== null ? `Avg ${avgLatency} ms` : "Waiting for probe"}
					</p>
				</div>

				<div className="rounded-xl border border-white/[0.08] bg-[#0d0e14] p-4">
					<div className="flex items-center justify-between text-[11px] text-zinc-500">
						<span>Connections</span>
						<Network className="size-3.5 text-sky-300" />
					</div>
					<p className="mt-2 font-mono text-2xl font-semibold text-white">
						{health?.activeConnections ?? "—"}{" "}
						<span className="text-sm font-normal text-zinc-500">
							/ {health?.maxConnections ?? "—"}
						</span>
					</p>
					<div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-white/[0.06]">
						<div
							className="h-full rounded-full bg-gradient-to-r from-sky-400 to-violet-400 transition-all duration-300"
							style={{ width: `${connRatio}%` }}
						/>
					</div>
				</div>

				<div className="rounded-xl border border-white/[0.08] bg-[#0d0e14] p-4">
					<div className="flex items-center justify-between text-[11px] text-zinc-500">
						<span>Database Size</span>
						<HardDrive className="size-3.5 text-emerald-300" />
					</div>
					<p className="mt-2 font-mono text-2xl font-semibold text-white">
						{health?.databaseSizeBytes !== null &&
						health?.databaseSizeBytes !== undefined
							? formatBytes(health.databaseSizeBytes)
							: "—"}
					</p>
					<p className="mt-1 text-[11px] text-zinc-500">
						bots table:{" "}
						{health?.tableSizeBytes !== null &&
						health?.tableSizeBytes !== undefined
							? formatBytes(health.tableSizeBytes)
							: "—"}
					</p>
				</div>

				<div className="rounded-xl border border-white/[0.08] bg-[#0d0e14] p-4">
					<div className="flex items-center justify-between text-[11px] text-zinc-500">
						<span>Encrypted Rows</span>
						<ShieldCheck className="size-3.5 text-violet-300" />
					</div>
					<p className="mt-2 font-mono text-2xl font-semibold text-white">
						{health ? `${health.services.encryptedRows}/${health.services.total}` : "—"}
					</p>
					<p className="mt-1 flex items-center gap-1 text-[11px] text-emerald-300/90">
						<Lock className="size-3" /> AES-256-GCM verified
					</p>
				</div>
			</div>

			{/* Latency Probe Timeline + Service Breakdown */}
			<div className="grid gap-4 lg:grid-cols-[1.5fr_1fr]">
				<section className="rounded-2xl border border-white/[0.08] bg-[#0d0e14] p-5">
					<div className="mb-4 flex items-center justify-between">
						<div>
							<h2 className="text-[13px] font-semibold text-zinc-100">
								Probe Latency History
							</h2>
							<p className="mt-0.5 text-[11px] text-zinc-500">
								Last {samples.length} health checks (SELECT 1 round-trip)
							</p>
						</div>
						{health?.checkedAt ? (
							<span className="font-mono text-[10.5px] text-zinc-500">
								Last: {new Date(health.checkedAt).toLocaleTimeString()}
							</span>
						) : null}
					</div>

					<div className="flex h-36 items-end gap-1.5 rounded-xl border border-white/[0.06] bg-[#090a0f] px-3 pb-3 pt-6">
						{samples.length === 0 ? (
							<div className="flex w-full items-center justify-center self-center text-xs text-zinc-600">
								Collecting probe samples…
							</div>
						) : (
							samples.map((sample, idx) => {
								const heightPct = sample.ok
									? Math.max(
											14,
											Math.round(((sample.latencyMs ?? 1) / maxLatency) * 100),
										)
									: 100;
								return (
									<div
										key={`${sample.at}-${idx}`}
										title={`${new Date(sample.at).toLocaleTimeString()} · ${
											sample.ok ? `${sample.latencyMs} ms` : "Failed"
										}`}
										className="group relative flex h-full flex-1 items-end"
									>
										<div
											style={{ height: `${heightPct}%` }}
											className={cx(
												"w-full rounded-t-sm transition-all duration-300",
												sample.ok
													? "bg-gradient-to-t from-violet-500/50 to-emerald-400/80 group-hover:brightness-125"
													: "bg-rose-500/80",
											)}
										/>
									</div>
								);
							})
						)}
					</div>
				</section>

				<section className="rounded-2xl border border-white/[0.08] bg-[#0d0e14] p-5">
					<div className="mb-3 flex items-center gap-2">
						<Server className="size-4 text-violet-300" />
						<h2 className="text-[13px] font-semibold text-zinc-100">
							Persisted Service Records
						</h2>
					</div>
					<dl className="divide-y divide-white/[0.05] rounded-xl border border-white/[0.06] bg-[#090a0f] text-[12px]">
						<div className="flex items-center justify-between px-3.5 py-2.5">
							<dt className="text-zinc-400">Running</dt>
							<dd className="font-mono font-medium text-emerald-300">
								{health?.services.running ?? 0}
							</dd>
						</div>
						<div className="flex items-center justify-between px-3.5 py-2.5">
							<dt className="text-zinc-400">Starting</dt>
							<dd className="font-mono font-medium text-amber-300">
								{health?.services.starting ?? 0}
							</dd>
						</div>
						<div className="flex items-center justify-between px-3.5 py-2.5">
							<dt className="text-zinc-400">Stopped</dt>
							<dd className="font-mono font-medium text-zinc-300">
								{health?.services.stopped ?? 0}
							</dd>
						</div>
						<div className="flex items-center justify-between px-3.5 py-2.5">
							<dt className="text-zinc-400">Failed</dt>
							<dd className="font-mono font-medium text-rose-300">
								{health?.services.error ?? 0}
							</dd>
						</div>
					</dl>
				</section>
			</div>

			{/* Backup Database & TCP Failover */}
			<section className="mt-4 rounded-2xl border border-white/[0.08] bg-[#0d0e14] p-5 shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]">
				<div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.06] pb-3.5">
					<div>
						<div className="flex flex-wrap items-center gap-2">
							<h2 className="text-[13.5px] font-semibold text-white">
								Backup Database Failover (TCP)
							</h2>
							{health?.backupConfigured ? (
								<span
									className={cx(
										"inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium",
										health.backupConnected
											? "border-emerald-400/25 bg-emerald-400/10 text-emerald-300"
											: "border-rose-400/25 bg-rose-500/10 text-rose-300",
									)}
								>
									<span
										className={cx(
											"size-1.5 rounded-full",
											health.backupConnected ? "bg-emerald-400" : "bg-rose-400",
										)}
									/>
									{health.backupConnected ? "Backup Ready" : "Backup Offline"}
								</span>
							) : (
								<span className="rounded-full border border-white/[0.08] bg-white/[0.04] px-2 py-0.5 text-[10px] text-zinc-400">
									Not Configured
								</span>
							)}
						</div>
						<p className="mt-1 text-[11.5px] text-zinc-500">
							Supports any PostgreSQL TCP URL (auto-handles TLS &amp; strips
							incompatible query parameters). Dockyard mirrors bots &amp;
							secrets every 30s and fails over automatically if the main DB
							stops responding.
						</p>
					</div>

					{health?.backupConfigured ? (
						<div className="flex flex-wrap items-center gap-2">
							{health.activeTarget === "main" ? (
								<Button
									variant="secondary"
									size="sm"
									busy={syncingBackup}
									onClick={() => void syncNow()}
								>
									{!syncingBackup ? <RefreshCw className="size-3.5" /> : null}
									Sync Now
								</Button>
							) : null}
							{health.activeTarget === "backup" && health.mainConnected ? (
								<Button
									variant="primary"
									size="sm"
									busy={switchingTarget}
									onClick={() => void switchTarget("main")}
								>
									<ArrowLeftRight className="size-3.5" />
									Switch Back to Main
								</Button>
							) : null}
							{health.backupSource === "ui" ? (
								<Button
									variant="ghost"
									size="sm"
									disabled={savingBackup}
									onClick={() => void removeBackup()}
								>
									<Trash2 className="size-3.5 text-rose-300" />
									Remove
								</Button>
							) : null}
						</div>
					) : null}
				</div>

				{backupNotice ? (
					<div className="mt-3 flex items-center gap-2 rounded-xl border border-emerald-400/25 bg-emerald-400/[0.08] px-3.5 py-2 text-xs text-emerald-200">
						<CheckCircle2 className="size-4 shrink-0 text-emerald-300" />
						{backupNotice}
					</div>
				) : null}

				{health?.lastFailoverReason ? (
					<div className="mt-3 rounded-xl border border-amber-400/25 bg-amber-400/[0.07] px-3.5 py-2.5 text-xs text-amber-200">
						<strong>Failover active:</strong> {health.lastFailoverReason}
						{health.lastFailoverAt
							? ` (${formatRelative(health.lastFailoverAt)})`
							: ""}
					</div>
				) : null}

				<div className="mt-3.5 grid gap-3 sm:grid-cols-2">
					<div className="rounded-xl border border-white/[0.06] bg-[#090a0f] p-3">
						<div className="flex items-center justify-between text-[11px]">
							<span className="font-medium text-zinc-300">Main DB</span>
							<span
								className={cx(
									"font-mono text-[10.5px]",
									health?.mainConnected ? "text-emerald-300" : "text-rose-300",
								)}
							>
								{health?.mainConnected ? "Connected" : "Unreachable"}
							</span>
						</div>
						<p className="mt-1 truncate font-mono text-[11px] text-zinc-500">
							{health ? `${health.mainHost}:${health.mainPort}` : "—"}
						</p>
					</div>

					<div className="rounded-xl border border-white/[0.06] bg-[#090a0f] p-3">
						<div className="flex items-center justify-between text-[11px]">
							<span className="font-medium text-zinc-300">
								Backup DB ({health?.backupSource ?? "none"})
							</span>
							<span className="font-mono text-[10.5px] text-zinc-400">
								{health?.lastBackupSyncAt
									? `synced ${formatRelative(health.lastBackupSyncAt)}`
									: health?.backupConfigured
										? "pending sync"
										: "not set"}
							</span>
						</div>
						<p className="mt-1 truncate font-mono text-[11px] text-zinc-500">
							{health?.backupHost
								? `${health.backupHost}:${health.backupPort}`
								: "Set BACKUP_POSTGRES_URL in .env or paste below"}
						</p>
						{health?.lastBackupSyncError ? (
							<p className="mt-1 font-mono text-[10.5px] text-rose-300">
								Sync error: {health.lastBackupSyncError}
							</p>
						) : null}
					</div>
				</div>

				<div className="mt-4 flex flex-col gap-2.5 sm:flex-row">
					<Input
						type="password"
						autoComplete="new-password"
						placeholder="postgres://user:pass@tcp-host:port/dbname"
						value={backupUrl}
						onChange={(event) => {
							setBackupUrl(event.target.value);
							setTcpResult(null);
						}}
						spellCheck={false}
						className="flex-1 font-mono text-xs"
					/>
					<div className="flex shrink-0 gap-2">
						<Button
							type="button"
							variant="secondary"
							busy={testingTcp}
							disabled={!backupUrl.trim()}
							onClick={() => void testTcp()}
						>
							Test TCP URL
						</Button>
						<Button
							type="button"
							variant="gradient"
							busy={savingBackup}
							disabled={!backupUrl.trim()}
							onClick={() => void saveBackup()}
						>
							Save Backup DB
						</Button>
					</div>
				</div>

				{tcpResult ? (
					<div
						className={cx(
							"mt-2.5 rounded-xl border px-3.5 py-2 font-mono text-[11px]",
							tcpResult.ok
								? "border-emerald-400/25 bg-emerald-400/[0.07] text-emerald-200"
								: "border-rose-500/25 bg-rose-500/[0.07] text-rose-200",
						)}
					>
						{tcpResult.ok
							? `TCP OK (${tcpResult.host}:${tcpResult.port}) · ${tcpResult.version ?? "PostgreSQL"} · ${tcpResult.latencyMs} ms`
							: `TCP Error (${tcpResult.host}:${tcpResult.port}): ${tcpResult.error}`}
					</div>
				) : null}
			</section>
		</div>
	);
};
