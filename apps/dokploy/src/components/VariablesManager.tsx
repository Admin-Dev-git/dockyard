import { useEffect, useState } from "react";
import {
	Check,
	Copy,
	Eye,
	EyeOff,
	FileText,
	Loader2,
	Lock,
	Pencil,
	Plus,
	RotateCw,
	ShieldCheck,
	Trash2,
} from "lucide-react";
import { api, ApiError } from "../api";
import type { Bot, EnvEntryInput } from "../types";
import { Button, ErrorNote, IconButton, Input, Textarea } from "./ui";

export const parseEnvLines = (
	text: string,
): { key: string; value: string }[] => {
	const map = new Map<string, string>();
	const clean = text.replace(/^\uFEFF/, "");
	for (const rawLine of clean.split(/\r?\n/)) {
		let line = rawLine.replace(/^\uFEFF/, "").trim();
		if (!line || line.startsWith("#")) continue;
		if (line.startsWith("export ")) line = line.slice(7).trim();
		const index = line.indexOf("=");
		if (index <= 0) continue;
		const key = line.slice(0, index).trim();
		if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
		let value = line.slice(index + 1).trim();
		if (
			value.length >= 2 &&
			((value.startsWith('"') && value.endsWith('"')) ||
				(value.startsWith("'") && value.endsWith("'")))
		) {
			if (value.startsWith('"')) {
				try {
					const parsed = JSON.parse(value);
					if (typeof parsed === "string") value = parsed;
				} catch {
					value = value.slice(1, -1);
				}
			} else {
				value = value.slice(1, -1);
			}
		}
		map.set(key, value);
	}
	return [...map.entries()].map(([key, value]) => ({ key, value }));
};

type DraftRow = {
	id: string;
	key: string;
	value: string;
	masked: string;
	keepExisting: boolean;
	editing: boolean;
};

const toDrafts = (bot: Bot): DraftRow[] =>
	bot.variables.map((v) => ({
		id: `existing:${v.key}`,
		key: v.key,
		value: "",
		masked: v.masked,
		keepExisting: true,
		editing: false,
	}));

const copyText = async (text: string) => {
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
};

export const VariablesManager = ({
	bot,
	onChanged,
}: {
	bot: Bot;
	onChanged: (bot: Bot) => void;
}) => {
	const [rows, setRows] = useState<DraftRow[]>(() => toDrafts(bot));
	const [revealed, setRevealed] = useState<Record<string, string>>({});
	const [loadingKey, setLoadingKey] = useState<string | null>(null);
	const [copiedKey, setCopiedKey] = useState<string | null>(null);
	const [newKey, setNewKey] = useState("");
	const [newValue, setNewValue] = useState("");
	const [showNewValue, setShowNewValue] = useState(false);
	const [showRawImport, setShowRawImport] = useState(false);
	const [rawText, setRawText] = useState("");
	const [saving, setSaving] = useState(false);
	const [restarting, setRestarting] = useState(false);
	const [needsRestart, setNeedsRestart] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [savedNotice, setSavedNotice] = useState<string | null>(null);

	useEffect(() => {
		if (!saving) {
			setRows((current) => {
				const editingRows = new Map(
					current.filter((r) => r.editing).map((r) => [r.key, r]),
				);
				return toDrafts(bot).map((d) => editingRows.get(d.key) ?? d);
			});
		}
	}, [bot, saving]);

	useEffect(() => {
		setRows(toDrafts(bot));
		setRevealed({});
		setError(null);
		setNeedsRestart(false);
		setSavedNotice(null);
	}, [bot.id]);

	const persistRows = async (nextRows: DraftRow[], message: string) => {
		setSaving(true);
		setError(null);
		try {
			const payload: EnvEntryInput[] = nextRows.map((row) =>
				row.keepExisting
					? { key: row.key, keepExisting: true }
					: { key: row.key, value: row.value },
			);
			const updated = await api.updateVariables(bot.id, payload, false);
			setRevealed({});
			setRows(toDrafts(updated));
			onChanged(updated);
			if (updated.status === "running" || updated.status === "starting") {
				setNeedsRestart(true);
			}
			setSavedNotice(message);
			window.setTimeout(() => setSavedNotice(null), 2600);
			return true;
		} catch (cause) {
			setError(
				cause instanceof ApiError
					? cause.message
					: "Could not save environment variables",
			);
			return false;
		} finally {
			setSaving(false);
		}
	};

	const toggleReveal = async (key: string) => {
		if (key in revealed) {
			setRevealed((current) => {
				const next = { ...current };
				delete next[key];
				return next;
			});
			return;
		}
		setLoadingKey(key);
		setError(null);
		try {
			const res = await api.revealVariable(bot.id, key);
			setRevealed((current) => ({ ...current, [key]: res.value }));
		} catch (cause) {
			setError(
				cause instanceof ApiError ? cause.message : "Could not reveal variable",
			);
		} finally {
			setLoadingKey(null);
		}
	};

	const copyVariable = async (row: DraftRow) => {
		try {
			let value = row.keepExisting ? revealed[row.key] : row.value;
			if (value === undefined && row.keepExisting) {
				setLoadingKey(row.key);
				const res = await api.revealVariable(bot.id, row.key);
				value = res.value;
			}
			await copyText(value ?? "");
			setCopiedKey(row.key);
			window.setTimeout(() => {
				setCopiedKey((current) => (current === row.key ? null : current));
			}, 1800);
		} catch (cause) {
			setError(
				cause instanceof ApiError ? cause.message : "Could not copy variable",
			);
		} finally {
			setLoadingKey(null);
		}
	};

	const addVariable = async () => {
		const trimmedKey = newKey.trim();
		if (!trimmedKey || saving) return;
		if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(trimmedKey)) {
			setError(
				`Invalid variable name "${trimmedKey}". Use letters, numbers, and underscores only.`,
			);
			return;
		}
		const nextRows = [
			...rows.filter((item) => item.key !== trimmedKey),
			{
				id: `new:${trimmedKey}:${Date.now()}`,
				key: trimmedKey,
				value: newValue,
				masked: "•".repeat(Math.min(Math.max(newValue.length, 6), 14)),
				keepExisting: false,
				editing: false,
			},
		];
		setRows(nextRows);
		const ok = await persistRows(
			nextRows,
			`Saved ${trimmedKey} to Encrypted Vault.`,
		);
		if (ok) {
			setNewKey("");
			setNewValue("");
		}
	};

	const importRaw = async () => {
		if (saving) return;
		const parsed = parseEnvLines(rawText);
		if (parsed.length === 0) {
			setError("No valid KEY=value lines found to import.");
			return;
		}
		const map = new Map(rows.map((item) => [item.key, item]));
		for (const entry of parsed) {
			map.set(entry.key, {
				id: `import:${entry.key}:${Date.now()}`,
				key: entry.key,
				value: entry.value,
				masked: "•".repeat(Math.min(Math.max(entry.value.length, 6), 14)),
				keepExisting: false,
				editing: false,
			});
		}
		const nextRows = [...map.values()];
		setRows(nextRows);
		const ok = await persistRows(
			nextRows,
			`Encrypted and saved ${parsed.length} variable${parsed.length === 1 ? "" : "s"}.`,
		);
		if (ok) {
			setRawText("");
			setShowRawImport(false);
		}
	};

	const startEditRow = async (row: DraftRow) => {
		let initial = row.value;
		if (row.keepExisting) {
			if (row.key in revealed) {
				initial = revealed[row.key] ?? "";
			} else {
				setLoadingKey(row.key);
				try {
					const res = await api.revealVariable(bot.id, row.key);
					initial = res.value;
					setRevealed((current) => ({ ...current, [row.key]: res.value }));
				} catch (cause) {
					setError(
						cause instanceof ApiError
							? cause.message
							: "Could not load variable for editing",
					);
					setLoadingKey(null);
					return;
				}
				setLoadingKey(null);
			}
		}
		setRows((current) =>
			current.map((item) =>
				item.id === row.id
					? { ...item, value: initial, keepExisting: false, editing: true }
					: item,
			),
		);
	};

	const commitEditRow = async (row: DraftRow) => {
		const nextRows = rows.map((item) =>
			item.id === row.id ? { ...item, editing: false } : item,
		);
		setRows(nextRows);
		await persistRows(nextRows, `Updated ${row.key} in Encrypted Vault.`);
	};

	const removeRow = async (row: DraftRow) => {
		if (saving) return;
		const nextRows = rows.filter((item) => item.id !== row.id);
		setRows(nextRows);
		await persistRows(nextRows, `Removed ${row.key} from Encrypted Vault.`);
	};

	const restartService = async () => {
		if (restarting) return;
		setRestarting(true);
		setError(null);
		try {
			const updated = await api.restartBot(bot.id);
			onChanged(updated);
			setNeedsRestart(false);
			setSavedNotice("Service restarted with updated variables.");
			window.setTimeout(() => setSavedNotice(null), 2600);
		} catch (cause) {
			setError(
				cause instanceof ApiError
					? cause.message
					: "Could not restart the service",
			);
		} finally {
			setRestarting(false);
		}
	};

	return (
		<div className="flex flex-col gap-4 overflow-y-auto p-4">
			<div className="rounded-xl border border-violet-400/20 bg-violet-500/[0.06] p-3">
				<div className="flex items-center gap-2 text-[11.5px] font-medium text-violet-200">
					<ShieldCheck className="size-3.5 text-violet-300" />
					Encrypted Secret Vault (AES-256-GCM)
				</div>
				<p className="mt-1 text-[11px] leading-relaxed text-zinc-400">
					Changes save straight to the encrypted vault.{" "}
					{bot.syncEnvFile
						? "Variables inject into process memory and an ephemeral 0600 .env while running (zero-shredded on stop/delete)."
						: "Variables inject purely into process memory with zero .env files on disk."}{" "}
					Secrets are always redacted from logs.
				</p>
			</div>

			{needsRestart &&
			(bot.status === "running" || bot.status === "starting") ? (
				<div className="flex animate-slide-down items-center justify-between gap-2 rounded-xl border border-amber-400/30 bg-amber-400/[0.08] px-3 py-2.5">
					<span className="text-[11.5px] font-medium text-amber-200">
						Restart service to apply updated variables
					</span>
					<Button
						size="sm"
						variant="gradient"
						busy={restarting}
						onClick={() => void restartService()}
					>
						{!restarting ? <RotateCw className="size-3.5" /> : null}
						Restart Now
					</Button>
				</div>
			) : null}

			<div className="flex flex-wrap items-center justify-between gap-2">
				<span className="text-[11px] font-medium text-zinc-400">
					{rows.length} encrypted variable{rows.length === 1 ? "" : "s"}
				</span>
				<button
					type="button"
					onClick={() => setShowRawImport((current) => !current)}
					className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.08] bg-white/[0.03] px-2.5 py-1 text-[11px] font-medium text-zinc-300 transition-colors hover:border-white/[0.18] hover:text-white"
				>
					<FileText className="size-3" />
					{showRawImport ? "Close Raw Editor" : "Raw .env Import"}
				</button>
			</div>

			{showRawImport ? (
				<div className="animate-slide-down rounded-xl border border-white/[0.09] bg-[#0a0b10] p-3">
					<p className="mb-2 text-[11px] text-zinc-400">
						Paste <code className="font-mono text-zinc-200">KEY=value</code>{" "}
						lines below. Values are encrypted and saved immediately.
					</p>
					<Textarea
						rows={4}
						value={rawText}
						onChange={(event) => setRawText(event.target.value)}
						placeholder={"BOT_TOKEN=...\nAPI_SECRET=..."}
						className="font-mono text-[11.5px]"
					/>
					<div className="mt-2.5 flex justify-end gap-2">
						<Button
							size="sm"
							variant="ghost"
							disabled={saving}
							onClick={() => {
								setRawText("");
								setShowRawImport(false);
							}}
						>
							Cancel
						</Button>
						<Button
							size="sm"
							busy={saving}
							onClick={() => void importRaw()}
							disabled={!rawText.trim() || saving}
						>
							Save to Vault
						</Button>
					</div>
				</div>
			) : null}

			{/* Add single variable */}
			<div className="rounded-xl border border-white/[0.08] bg-[#0a0b10] p-3">
				<p className="mb-2 text-[10.5px] font-medium uppercase tracking-[0.1em] text-zinc-500">
					Add / Update Variable
				</p>
				<div className="flex flex-col gap-2 sm:flex-row sm:items-center">
					<Input
						placeholder="BOT_TOKEN"
						value={newKey}
						onChange={(event) => setNewKey(event.target.value)}
						onKeyDown={(event) => {
							if (event.key === "Enter") {
								event.preventDefault();
								void addVariable();
							}
						}}
						spellCheck={false}
						autoComplete="off"
						className="h-8 font-mono text-[11.5px] sm:w-[42%]"
					/>
					<div className="relative flex-1">
						<Input
							type={showNewValue ? "text" : "password"}
							placeholder="secret value"
							value={newValue}
							onChange={(event) => setNewValue(event.target.value)}
							onKeyDown={(event) => {
								if (event.key === "Enter") {
									event.preventDefault();
									void addVariable();
								}
							}}
							spellCheck={false}
							autoComplete="new-password"
							className="h-8 pr-8 font-mono text-[11.5px]"
						/>
						<button
							type="button"
							aria-label={showNewValue ? "Hide value" : "Show value"}
							onClick={() => setShowNewValue((v) => !v)}
							className="absolute right-2 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-200"
						>
							{showNewValue ? (
								<EyeOff className="size-3.5" />
							) : (
								<Eye className="size-3.5" />
							)}
						</button>
					</div>
					<Button
						size="sm"
						variant="secondary"
						busy={saving}
						onClick={() => void addVariable()}
						disabled={!newKey.trim() || saving}
						className="h-8"
					>
						{!saving ? <Plus className="size-3.5" /> : null} Save
					</Button>
				</div>
			</div>

			{error ? <ErrorNote>{error}</ErrorNote> : null}

			{savedNotice ? (
				<div className="flex animate-slide-down items-center gap-2 rounded-lg border border-emerald-400/25 bg-emerald-400/[0.08] px-3 py-2 text-[11.5px] text-emerald-200">
					<Check className="size-3.5 text-emerald-300" />
					{savedNotice}
				</div>
			) : null}

			{rows.length === 0 ? (
				<div className="flex flex-col items-center gap-1.5 rounded-xl border border-dashed border-white/[0.08] px-4 py-8 text-center">
					<Lock className="size-5 text-zinc-600" />
					<p className="text-xs font-medium text-zinc-400">
						No environment variables
					</p>
					<p className="max-w-[260px] text-[11px] leading-relaxed text-zinc-600">
						Add private secrets above. They save immediately and remain masked
						and encrypted at rest.
					</p>
				</div>
			) : (
				<div className="divide-y divide-white/[0.05] overflow-hidden rounded-xl border border-white/[0.08] bg-[#0a0b10]">
					{rows.map((row) => {
						const isRevealed = row.key in revealed;
						const isLoading = loadingKey === row.key;
						return (
							<div
								key={row.id}
								className="flex flex-col gap-2 px-3 py-2.5 transition-colors hover:bg-white/[0.02]"
							>
								<div className="flex items-center justify-between gap-2">
									<div className="flex min-w-0 items-center gap-2">
										<Lock className="size-3 shrink-0 text-violet-400/80" />
										<span className="truncate font-mono text-[11.5px] font-medium text-zinc-200">
											{row.key}
										</span>
									</div>
									<div className="flex shrink-0 items-center gap-0.5">
										{row.keepExisting ? (
											<IconButton
												label={isRevealed ? "Hide secret" : "Reveal secret"}
												disabled={isLoading}
												onClick={() => void toggleReveal(row.key)}
											>
												{isLoading ? (
													<Loader2 className="size-3.5 animate-spin" />
												) : isRevealed ? (
													<EyeOff className="size-3.5" />
												) : (
													<Eye className="size-3.5" />
												)}
											</IconButton>
										) : null}
										<IconButton
											label="Copy value"
											disabled={isLoading}
											onClick={() => void copyVariable(row)}
										>
											{copiedKey === row.key ? (
												<Check className="size-3.5 text-emerald-300" />
											) : (
												<Copy className="size-3.5" />
											)}
										</IconButton>
										{!row.editing ? (
											<IconButton
												label="Edit value"
												disabled={isLoading || saving}
												onClick={() => void startEditRow(row)}
											>
												<Pencil className="size-3.5" />
											</IconButton>
										) : null}
										<IconButton
											label={`Delete ${row.key}`}
											danger
											disabled={saving}
											onClick={() => void removeRow(row)}
										>
											<Trash2 className="size-3.5" />
										</IconButton>
									</div>
								</div>

								{row.editing ? (
									<div className="flex items-center gap-2">
										<Input
											value={row.value}
											onChange={(event) => {
												const val = event.target.value;
												setRows((current) =>
													current.map((item) =>
														item.id === row.id
															? { ...item, value: val }
															: item,
													),
												);
											}}
											onKeyDown={(event) => {
												if (event.key === "Enter") {
													event.preventDefault();
													void commitEditRow(row);
												}
											}}
											spellCheck={false}
											autoComplete="new-password"
											className="h-7 font-mono text-[11px]"
										/>
										<IconButton
											label="Save edit"
											disabled={saving}
											onClick={() => void commitEditRow(row)}
										>
											<Check className="size-3.5 text-emerald-300" />
										</IconButton>
									</div>
								) : (
									<p className="break-all pl-5 font-mono text-[11px] text-zinc-400">
										{row.keepExisting
											? isRevealed
												? revealed[row.key] || "—"
												: row.masked
											: "•".repeat(Math.min(Math.max(row.value.length, 6), 14))}
									</p>
								)}
							</div>
						);
					})}
				</div>
			)}
		</div>
	);
};
