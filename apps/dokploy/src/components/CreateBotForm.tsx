import { useEffect, useRef, useState, type FormEvent } from "react";
import {
	AlertTriangle,
	FileUp,
	GitBranch,
	Globe2,
	KeyRound,
	Loader2,
	Lock,
	Plus,
	RefreshCw,
	Sparkles,
	Upload,
	X,
} from "lucide-react";
import { api, ApiError } from "../api";
import type { Bot, RepoInspection, Runtime, RuntimeInfo } from "../types";
import { cx, formatBytes } from "../format";
import { SshKeyPanel } from "./SshKeyPanel";
import {
	Button,
	ErrorNote,
	Field,
	Input,
	RuntimeBadge,
	Segmented,
	Textarea,
} from "./ui";

type GitVisibility = "public" | "private";

const isSshGitUrl = (url: string) =>
	/^(?:git\+)?ssh:\/\/[^\s]+$/i.test(url) ||
	/^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:[^\s]+$/.test(url);

const toHttpsGitUrl = (raw: string) => {
	const url = raw.trim();
	if (!url) return url;
	const scp = url.match(/^[A-Za-z0-9._-]+@([A-Za-z0-9.-]+):(.+)$/);
	if (scp && !url.includes("://")) {
		const [, host, repo] = scp;
		if (host && repo) return `https://${host}/${repo}`;
	}
	const ssh = url.match(/^(?:git\+)?ssh:\/\/(?:[^@/\s]+@)?([^/\s]+)\/(.+)$/i);
	if (ssh) {
		const [, host, repo] = ssh;
		if (host && repo) return `https://${host}/${repo}`;
	}
	return url;
};

const toSshGitUrl = (raw: string) => {
	const url = raw.trim();
	if (!url) return url;
	const https = url.match(/^https?:\/\/(?:[^@/\s]+@)?([^/\s]+)\/(.+?)\/?$/i);
	if (https) {
		const [, host, path] = https;
		if (host && path) {
			const repo = path.replace(/\.git$/i, "");
			return `git@${host}:${repo}.git`;
		}
	}
	return url;
};

const normalizeGitUrl = (raw: string, visibility: GitVisibility) =>
	visibility === "public" ? toHttpsGitUrl(raw) : toSshGitUrl(raw);

const hasCompletePrivateKey = (key: string) =>
	/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]+-----END [A-Z ]*PRIVATE KEY-----/.test(
		key,
	);

type InspectState =
	| { status: "idle" }
	| { status: "waiting" }
	| { status: "loading" }
	| { status: "ready"; result: RepoInspection }
	| { status: "error"; message: string };

const RUNTIME_OPTIONS: { value: Runtime; label: string; placeholder: string }[] =
	[
		{ value: "python", label: "Python", placeholder: "main.py" },
		{ value: "go", label: "Go", placeholder: "main.go" },
		{ value: "node", label: "Node.js", placeholder: "index.js" },
	];

const runtimeLabelFor = (runtime: Runtime) =>
	RUNTIME_OPTIONS.find((option) => option.value === runtime)?.label ?? runtime;

const shortVersion = (version: string | null | undefined) =>
	version?.match(/\d+\.\d+(?:\.\d+)?/)?.[0] ?? "available";

const MAX_FILES = 200;
const MAX_FILE_SIZE = 5 * 1024 * 1024;
const MAX_TOTAL_SIZE = 10 * 1024 * 1024;

export const CreateBotForm = ({
	runtimes,
	onCreated,
	onCancel,
}: {
	runtimes: Record<Runtime, RuntimeInfo>;
	onCreated: (bot: Bot) => void;
	onCancel?: () => void;
}) => {
	const [name, setName] = useState("");
	const [runtime, setRuntime] = useState<Runtime>("python");
	const [sourceType, setSourceType] = useState<"files" | "git">("files");
	const [files, setFiles] = useState<File[]>([]);
	const [gitUrl, setGitUrl] = useState("");
	const [gitBranch, setGitBranch] = useState("");
	const [gitVisibility, setGitVisibility] = useState<GitVisibility>("public");
	const [sshPrivateKey, setSshPrivateKey] = useState("");
	const [sshPublicKey, setSshPublicKey] = useState("");
	const [sshFingerprint, setSshFingerprint] = useState("");
	const [manualKey, setManualKey] = useState(false);
	const [generatingKey, setGeneratingKey] = useState(false);
	const [keyError, setKeyError] = useState<string | null>(null);
	const [entrypoint, setEntrypoint] = useState("");
	const [startCommand, setStartCommand] = useState("");
	const [envText, setEnvText] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [dragging, setDragging] = useState(false);
	const [inspectState, setInspectState] = useState<InspectState>({
		status: "idle",
	});
	const [inspectRevision, setInspectRevision] = useState(0);
	const fileInput = useRef<HTMLInputElement>(null);
	const inspectAbort = useRef<AbortController | null>(null);
	const inspectToken = useRef(0);
	const immediateInspect = useRef(false);
	const lastRequestedUrl = useRef("");
	const branchRef = useRef("");
	const runtimeManual = useRef(false);
	const manualFields = useRef({
		branch: false,
		entrypoint: false,
		startCommand: false,
	});

	const placeholder =
		RUNTIME_OPTIONS.find((option) => option.value === runtime)?.placeholder ??
		"main.py";

	useEffect(() => {
		if (sourceType !== "git") {
			setInspectState({ status: "idle" });
			return;
		}
		const rawUrl = gitUrl.trim();
		const url = normalizeGitUrl(rawUrl, gitVisibility);
		const valid =
			gitVisibility === "public"
				? /^https:\/\/[^\s]+$/i.test(url)
				: isSshGitUrl(url);
		if (!rawUrl || !valid) {
			lastRequestedUrl.current = "";
			setInspectState({ status: "idle" });
			return;
		}
		if (gitVisibility === "private" && !hasCompletePrivateKey(sshPrivateKey)) {
			lastRequestedUrl.current = url;
			setInspectState({ status: "waiting" });
			return;
		}

		lastRequestedUrl.current = url;
		const token = ++inspectToken.current;
		const controller = new AbortController();
		inspectAbort.current = controller;
		const immediate = immediateInspect.current;
		immediateInspect.current = false;
		setInspectState({ status: "loading" });

		const timer = window.setTimeout(() => {
			api
				.inspectGitRepo(
					{
						url,
						branch:
							manualFields.current.branch && branchRef.current.trim()
								? branchRef.current.trim()
								: undefined,
						sshKey:
							gitVisibility === "private" ? sshPrivateKey : undefined,
					},
					controller.signal,
				)
				.then((result) => {
					if (token !== inspectToken.current || controller.signal.aborted) {
						return;
					}
					setInspectState({ status: "ready", result });
				})
				.catch((cause: unknown) => {
					if (token !== inspectToken.current || controller.signal.aborted) {
						return;
					}
					if (cause instanceof DOMException && cause.name === "AbortError") {
						return;
					}
					setInspectState({
						status: "error",
						message:
							cause instanceof ApiError
								? cause.message
								: "Could not inspect this repository",
					});
				});
		}, immediate ? 0 : 420);

		return () => {
			window.clearTimeout(timer);
			controller.abort();
			if (inspectAbort.current === controller) inspectAbort.current = null;
		};
	}, [sourceType, gitUrl, gitVisibility, sshPrivateKey, inspectRevision]);

	useEffect(() => {
		if (inspectState.status !== "ready") return;
		const result = inspectState.result;
		const activeRuntime =
			!runtimeManual.current && result.runtime ? result.runtime : runtime;
		const detection = result.runtimes[activeRuntime] ?? {
			entrypoint: result.entrypoint,
			startCommand: result.startCommand,
		};
		if (!manualFields.current.branch) {
			const branch = result.branch ?? "";
			branchRef.current = branch;
			setGitBranch(branch);
		}
		if (!manualFields.current.entrypoint) {
			setEntrypoint(detection.entrypoint ?? "");
		}
		if (!manualFields.current.startCommand) {
			setStartCommand(detection.startCommand ?? "");
		}
		if (activeRuntime !== runtime) setRuntime(activeRuntime);
	}, [inspectState, runtime]);

	const clearInspection = () => {
		inspectAbort.current?.abort();
		inspectAbort.current = null;
		inspectToken.current += 1;
		setInspectState({ status: "idle" });
	};

	const changeGitUrl = (value: string) => {
		const next = normalizeGitUrl(value, gitVisibility);
		if (next !== lastRequestedUrl.current) {
			manualFields.current = {
				branch: false,
				entrypoint: false,
				startCommand: false,
			};
			branchRef.current = "";
			setGitBranch("");
			setEntrypoint("");
			setStartCommand("");
			clearInspection();
		}
		setGitUrl(value);
	};

	const blurGitUrl = () => {
		if (busy) return;
		const normalized = normalizeGitUrl(gitUrl, gitVisibility);
		if (normalized !== gitUrl) {
			immediateInspect.current = true;
			setGitUrl(normalized);
			return;
		}
		if (
			gitUrl.trim() &&
			inspectState.status !== "ready" &&
			inspectState.status !== "loading"
		) {
			immediateInspect.current = true;
			setInspectRevision((current) => current + 1);
		}
	};

	const changeGitBranch = (value: string) => {
		manualFields.current.branch = true;
		branchRef.current = value;
		setGitBranch(value);
		if (!manualFields.current.entrypoint) setEntrypoint("");
		if (!manualFields.current.startCommand) setStartCommand("");
		clearInspection();
	};

	const blurGitBranch = () => {
		if (!manualFields.current.branch || !gitUrl.trim()) return;
		immediateInspect.current = true;
		setInspectRevision((current) => current + 1);
	};

	const retryInspection = () => {
		if (!gitUrl.trim()) return;
		immediateInspect.current = true;
		setInspectRevision((current) => current + 1);
	};

	const changeVisibility = (value: GitVisibility) => {
		setGitVisibility(value);
		setKeyError(null);
		setGitUrl((current) => normalizeGitUrl(current, value));
		immediateInspect.current = true;
		setInspectRevision((current) => current + 1);
	};

	const generateSshKey = async () => {
		if (generatingKey) return;
		setGeneratingKey(true);
		setKeyError(null);
		try {
			const pair = await api.generateSshKey();
			immediateInspect.current = true;
			setSshPrivateKey(pair.privateKey);
			setSshPublicKey(pair.publicKey);
			setSshFingerprint(pair.fingerprint);
			setManualKey(false);
		} catch (cause) {
			setKeyError(
				cause instanceof ApiError
					? cause.message
					: "Could not generate an SSH key",
			);
		} finally {
			setGeneratingKey(false);
		}
	};

	const useManualKey = (next: boolean) => {
		setManualKey(next);
		setKeyError(null);
		setSshPrivateKey("");
		setSshPublicKey("");
		setSshFingerprint("");
	};

	const editPrivateKey = (value: string) => {
		immediateInspect.current = true;
		setSshPrivateKey(value);
		setSshPublicKey("");
		setSshFingerprint("");
	};

	const addFiles = (list: FileList | null) => {
		if (!list) return;
		const incoming = Array.from(list);
		const next = [...files];
		for (const file of incoming) {
			if (!next.some((existing) => existing.name === file.name)) {
				next.push(file);
			}
		}
		setFiles(next.slice(0, MAX_FILES));
		if (fileInput.current) fileInput.current.value = "";
	};

	const submit = async (event: FormEvent) => {
		event.preventDefault();
		if (busy) return;
		setError(null);

		const trimmedName = name.trim();
		if (!trimmedName) {
			setError("Give the bot a name.");
			return;
		}
		if (sourceType === "files") {
			if (files.length === 0) {
				setError("Choose at least one file to upload.");
				return;
			}
			const total = files.reduce((sum, file) => sum + file.size, 0);
			if (files.some((file) => file.size > MAX_FILE_SIZE)) {
				setError(`Each file must be smaller than ${formatBytes(MAX_FILE_SIZE)}.`);
				return;
			}
			if (total > MAX_TOTAL_SIZE) {
				setError(
					`The upload must be smaller than ${formatBytes(MAX_TOTAL_SIZE)}.`,
				);
				return;
			}
		}

		let gitUrlForSubmit = gitUrl.trim();
		if (sourceType === "git") {
			if (!gitUrlForSubmit) {
				setError("Enter the git repository URL.");
				return;
			}
			gitUrlForSubmit = normalizeGitUrl(gitUrlForSubmit, gitVisibility);
			if (gitVisibility === "public") {
				if (!/^https:\/\/[^\s]+$/i.test(gitUrlForSubmit)) {
					setError(
						"Public repositories need an https:// URL, for example https://github.com/you/bot.git",
					);
					return;
				}
			} else {
				if (!isSshGitUrl(gitUrlForSubmit)) {
					setError(
						"Private repositories need an SSH URL, for example git@github.com:you/bot.git",
					);
					return;
				}
				if (!sshPrivateKey.trim()) {
					setError(
						"Generate an SSH key, or paste an existing private key, for this private repository.",
					);
					return;
				}
			}
			if (gitUrlForSubmit !== gitUrl) setGitUrl(gitUrlForSubmit);
		}

		setBusy(true);
		try {
			const source =
				sourceType === "files"
					? {
							type: "files" as const,
							files: await Promise.all(
								files.map(async (file) => ({
									path: file.name,
									content: await file.text(),
									encoding: "utf8" as const,
								})),
							),
						}
					: {
							type: "git" as const,
							url: gitUrlForSubmit,
							branch: gitBranch.trim() || undefined,
							sshKey:
								gitVisibility === "private"
									? sshPrivateKey.trim() || undefined
									: undefined,
						};

			const bot = await api.createBot({
				name: trimmedName,
				runtime,
				entrypoint: entrypoint.trim() || undefined,
				startCommand: startCommand.trim() || undefined,
				env: envText,
				source,
			});

			inspectAbort.current?.abort();
			inspectAbort.current = null;
			inspectToken.current += 1;
			manualFields.current = {
				branch: false,
				entrypoint: false,
				startCommand: false,
			};
			runtimeManual.current = false;
			branchRef.current = "";
			lastRequestedUrl.current = "";
			setInspectState({ status: "idle" });
			setInspectRevision(0);
			setName("");
			setFiles([]);
			setGitUrl("");
			setGitBranch("");
			setGitVisibility("public");
			setSshPrivateKey("");
			setSshPublicKey("");
			setSshFingerprint("");
			setManualKey(false);
			setKeyError(null);
			setEntrypoint("");
			setStartCommand("");
			setEnvText("");
			onCreated(bot);
		} catch (cause) {
			setError(
				cause instanceof ApiError
					? cause.message
					: "Could not create the bot. Check the inputs and try again.",
			);
		} finally {
			setBusy(false);
		}
	};

	return (
		<div className="flex flex-col">
			<div className="flex items-start justify-between gap-4 border-b border-white/[0.06] px-5 py-4 sm:px-6">
				<div>
					<h2 className="text-sm font-semibold text-zinc-100">New service</h2>
					<p className="mt-0.5 text-[11.5px] text-zinc-500">
						Deploy a bot from uploaded files or a Git repository.
					</p>
				</div>
				{onCancel ? (
					<button
						type="button"
						onClick={onCancel}
						aria-label="Close"
						className="flex size-7 shrink-0 items-center justify-center rounded-lg border border-white/[0.06] bg-white/[0.03] text-zinc-500 transition-all duration-300 ease-out-expo hover:rotate-90 hover:border-white/[0.16] hover:bg-white/[0.08] hover:text-zinc-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/40 active:scale-90"
					>
						<X className="size-4" />
					</button>
				) : null}
			</div>

			<form onSubmit={submit} className="flex flex-col gap-5 px-5 py-5 sm:px-6 sm:py-6">
				<div className="grid gap-4 sm:grid-cols-2">
					<Field label="Name">
						<Input
							placeholder="support-bot"
							value={name}
							onChange={(event) => setName(event.target.value)}
							maxLength={80}
						/>
					</Field>
					<Field label="Runtime">
						<div className="grid grid-cols-3 gap-1 rounded-xl border border-white/[0.07] bg-black/40 p-1 shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]">
							{RUNTIME_OPTIONS.map((option) => {
								const info = runtimes[option.value];
								const active = runtime === option.value;
								return (
									<button
										key={option.value}
										type="button"
										onClick={() => {
											runtimeManual.current = true;
											setRuntime(option.value);
										}}
										aria-pressed={active}
										className={cx(
											"flex flex-col items-center rounded-lg border px-1 py-1.5 text-[11.5px] font-medium transition-all duration-200 ease-out-expo hover:-translate-y-px focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-400/60 active:scale-[0.96]",
											active
												? "border-violet-400/35 bg-violet-400/[0.13] text-violet-100 shadow-[0_10px_22px_-12px_rgba(139,92,246,0.7),inset_0_1px_0_rgba(255,255,255,0.06)]"
												: "border-transparent text-zinc-500 hover:bg-white/[0.05] hover:text-zinc-200",
										)}
										title={
											info?.version
												? `${option.label} ${info.version}`
												: `${option.label} is not installed on the host`
										}
									>
										<span className="flex items-center gap-1.5">
											<RuntimeBadge runtime={option.value} size="sm" />
											{option.label}
										</span>
										<span
											className={cx(
												"mt-1 max-w-full truncate text-[9px] font-normal transition-colors",
												info?.available ? "text-zinc-600" : "text-amber-400/80",
											)}
										>
											{info?.available
												? shortVersion(info.version)
												: "not installed"}
										</span>
									</button>
								);
							})}
						</div>
					</Field>
				</div>

				<div className="flex flex-col gap-2">
					<Segmented
						value={sourceType}
						onChange={setSourceType}
						options={[
							{
								value: "files",
								label: "Upload files",
								icon: <Upload className="size-3" />,
							},
							{
								value: "git",
								label: "Git repository",
								icon: <GitBranch className="size-3" />,
							},
						]}
						className="w-full max-w-[320px] sm:w-[320px]"
					/>

					{sourceType === "files" ? (
						<div
							key="files"
							className="flex animate-fade-in flex-col gap-2"
						>
							<label
								className={cx(
									"group flex cursor-pointer flex-col items-center justify-center gap-1 rounded-xl border border-dashed px-4 py-6 text-center transition-all duration-300 ease-out-expo hover:-translate-y-px focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-violet-400/60",
									dragging
										? "scale-[1.01] border-violet-400/70 bg-violet-400/[0.07] shadow-[0_0_36px_-8px_rgba(139,92,246,0.55)]"
										: "border-white/[0.1] bg-white/[0.01] hover:border-violet-400/35 hover:bg-violet-400/[0.03] hover:shadow-[0_16px_32px_-20px_rgba(139,92,246,0.5)]",
								)}
								onDragEnter={(event) => {
									event.preventDefault();
									setDragging(true);
								}}
								onDragOver={(event) => event.preventDefault()}
								onDragLeave={() => setDragging(false)}
								onDrop={(event) => {
									event.preventDefault();
									setDragging(false);
									addFiles(event.dataTransfer.files);
								}}
							>
								<span
									className={cx(
										"mb-1 flex size-10 items-center justify-center rounded-full border border-white/[0.07] bg-white/[0.04] transition-all duration-300 ease-out-expo group-hover:scale-110 group-hover:border-violet-400/30",
										dragging && "animate-float border-violet-400/40 bg-violet-400/15",
									)}
								>
									<FileUp className="size-5 text-zinc-400 transition-colors duration-200 group-hover:text-violet-300" />
								</span>
								<span className="text-[11.5px] font-medium text-zinc-300">
									Choose files or drop them here
								</span>
								<span className="text-[10.5px] text-zinc-600">
									Text files only · up to {formatBytes(MAX_TOTAL_SIZE)} in total
								</span>
								<input
									ref={fileInput}
									type="file"
									multiple
									className="hidden"
									onChange={(event) => addFiles(event.target.files)}
								/>
							</label>
							{files.length > 0 ? (
								<ul className="flex max-h-36 animate-fade-in flex-col divide-y divide-white/[0.04] overflow-y-auto rounded-lg border border-white/[0.07] bg-black/40">
									{files.map((file, index) => (
										<li
											key={file.name}
											style={{ animationDelay: `${index * 30}ms` }}
											className="flex animate-fade-up items-center justify-between gap-2 px-3 py-1.5 text-[11px] transition-colors duration-200 hover:bg-white/[0.03]"
										>
											<span className="truncate font-mono text-zinc-300">
												{file.name}
											</span>
											<span className="flex shrink-0 items-center gap-2 text-zinc-600">
												{formatBytes(file.size)}
												<button
													type="button"
													onClick={() =>
														setFiles((current) =>
															current.filter(
																(item) => item.name !== file.name,
															),
														)
													}
													className="text-zinc-600 transition-all duration-200 ease-out-expo hover:scale-125 hover:text-rose-300 focus-visible:outline-2 focus-visible:outline-rose-400/60 active:scale-90"
													aria-label={`Remove ${file.name}`}
												>
													<X className="size-3" />
												</button>
											</span>
										</li>
									))}
								</ul>
							) : null}
						</div>
					) : (
						<div key="git" className="flex animate-fade-in flex-col gap-3">
							<div className="flex flex-col gap-1.5">
								<span className="text-[11px] font-medium tracking-wide text-zinc-400">
									Repository access
								</span>
								<Segmented
									value={gitVisibility}
									onChange={changeVisibility}
									options={[
										{
											value: "public",
											label: "Public",
											icon: <Globe2 className="size-3" />,
										},
										{
											value: "private",
											label: "Private",
											icon: <Lock className="size-3" />,
										},
									]}
									className="w-full max-w-[320px] sm:w-[320px]"
								/>
							</div>

							<div className="grid gap-3 sm:grid-cols-[2fr_1fr]">
								<Field
									label="Repository URL"
									hint={
										gitVisibility === "public"
											? "Public repository — https:// URLs clone without credentials"
											: "Private repository — links are converted to SSH automatically"
									}
								>
									<Input
										placeholder={
											gitVisibility === "public"
												? "https://github.com/you/bot.git"
												: "git@github.com:you/bot.git"
										}
										value={gitUrl}
										onChange={(event) => changeGitUrl(event.target.value)}
										onBlur={blurGitUrl}
										onPaste={() => {
											immediateInspect.current = true;
										}}
										spellCheck={false}
										autoComplete="off"
										className="font-mono text-xs"
									/>
								</Field>
								<Field
									label="Branch"
									hint="Optional — the default branch is detected automatically"
								>
									<Input
										placeholder="main"
										value={gitBranch}
										onChange={(event) => changeGitBranch(event.target.value)}
										onBlur={blurGitBranch}
									/>
								</Field>
							</div>

							{inspectState.status !== "idle" ? (
								<div
									key={inspectState.status}
									className={cx(
										"flex animate-slide-down items-start gap-2.5 rounded-xl border px-3 py-2 shadow-[inset_0_1px_0_rgba(255,255,255,0.035)]",
										inspectState.status === "loading" &&
											"border-violet-400/20 bg-violet-400/[0.05]",
										inspectState.status === "ready" &&
											"border-emerald-400/[0.16] bg-emerald-400/[0.045]",
										inspectState.status === "waiting" &&
											"border-amber-400/[0.14] bg-amber-400/[0.035]",
										inspectState.status === "error" &&
											"border-rose-500/20 bg-rose-500/[0.06]",
									)}
								>
									<span
										className={cx(
											"mt-px flex size-6 shrink-0 items-center justify-center rounded-md border",
											inspectState.status === "loading" &&
												"border-violet-400/25 bg-violet-400/10 text-violet-300",
											inspectState.status === "ready" &&
												"border-emerald-400/25 bg-emerald-400/10 text-emerald-300",
											inspectState.status === "waiting" &&
												"border-amber-400/20 bg-amber-400/[0.08] text-amber-300/90",
											inspectState.status === "error" &&
												"border-rose-500/25 bg-rose-500/10 text-rose-300",
										)}
									>
										{inspectState.status === "loading" ? (
											<Loader2 className="size-3.5 animate-spin" />
										) : inspectState.status === "ready" ? (
											<Sparkles className="size-3.5" />
										) : inspectState.status === "waiting" ? (
											<KeyRound className="size-3.5" />
										) : (
											<AlertTriangle className="size-3.5" />
										)}
									</span>
									<div className="min-w-0 flex-1 pt-px">
										{inspectState.status === "loading" ? (
											<>
												<p className="text-[11px] font-medium text-violet-100/90">
													Inspecting repository…
												</p>
												<p className="mt-0.5 text-[10.5px] text-zinc-500">
													Reading the branch and startup files — fields
													fill in automatically.
												</p>
											</>
										) : inspectState.status === "ready" ? (
											<>
												<p className="text-[11px] font-medium text-emerald-100/90">
													Auto-filled from{" "}
													<span className="font-mono text-[10.5px] text-emerald-200/80">
														{inspectState.result.branch ?? "the default branch"}
													</span>
												</p>
												<p className="mt-0.5 truncate font-mono text-[10.5px] text-zinc-500">
													{[
														inspectState.result.runtime
															? runtimeLabelFor(
																	inspectState.result.runtime,
																)
															: null,
														inspectState.result.entrypoint,
														inspectState.result.startCommand,
													]
														.filter(Boolean)
														.join(" · ") ||
														"No startup file detected"}
												</p>
												{!inspectState.result.entrypoint &&
												!inspectState.result.startCommand ? (
													<p className="mt-0.5 text-[10.5px] text-amber-300/80">
														No startup file detected — set an entrypoint
														or start command manually.
													</p>
												) : null}
											</>
										) : inspectState.status === "waiting" ? (
											<>
												<p className="text-[11px] font-medium text-amber-100/85">
													Waiting for an SSH deploy key
												</p>
												<p className="mt-0.5 text-[10.5px] leading-relaxed text-zinc-500">
													Add a key below, then the branch and startup
													files are detected automatically.
												</p>
											</>
										) : (
											<>
												<p className="text-[11px] font-medium text-rose-100/90">
													Could not inspect this repository
												</p>
												<p className="mt-0.5 text-[10.5px] leading-relaxed break-words text-rose-200/60">
													{inspectState.message}
												</p>
											</>
										)}
									</div>
									{inspectState.status === "ready" ||
									inspectState.status === "error" ? (
										<button
											type="button"
											onClick={retryInspection}
											aria-label="Detect repository again"
											title="Detect repository again"
											className="mt-px flex size-6 shrink-0 items-center justify-center rounded-md border border-white/[0.07] bg-white/[0.03] text-zinc-500 transition-all duration-200 ease-out-expo hover:rotate-45 hover:border-white/[0.16] hover:bg-white/[0.08] hover:text-zinc-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/40 active:scale-90"
										>
											<RefreshCw className="size-3" />
										</button>
									) : null}
								</div>
							) : null}

							{gitVisibility === "private" ? (
								<SshKeyPanel
									generating={generatingKey}
									error={keyError}
									privateKey={sshPrivateKey}
									publicKey={sshPublicKey}
									fingerprint={sshFingerprint}
									manual={manualKey}
									onGenerate={() => void generateSshKey()}
									onUseManual={useManualKey}
									onPrivateKeyChange={editPrivateKey}
								/>
							) : null}
						</div>
					)}
				</div>

				<div className="grid gap-4 sm:grid-cols-2">
					<Field
						label="Entrypoint"
						hint={
							runtime === "python"
								? "Optional — detected from the source when left blank"
								: runtime === "go"
									? "Optional — package main detected when left blank"
									: "Optional — detected from the source when left blank"
						}
					>
						<Input
							placeholder={placeholder}
							value={entrypoint}
							onChange={(event) => {
								manualFields.current.entrypoint = true;
								setEntrypoint(event.target.value);
							}}
						/>
					</Field>
					<Field
						label="Start command"
						hint="Optional — auto-detected from package.json scripts or go.mod"
					>
						<Input
							placeholder={
								runtime === "node"
									? "npm start"
									: runtime === "go"
										? "./.dockyard-bot"
										: "python -u main.py"
							}
							value={startCommand}
							onChange={(event) => {
								manualFields.current.startCommand = true;
								setStartCommand(event.target.value);
							}}
							className="font-mono text-xs"
						/>
					</Field>
				</div>
				<Field
					label="Environment variables"
					hint="One KEY=value per line; applied on every start"
				>
					<Textarea
						rows={3}
						placeholder={"BOT_TOKEN=...\nDEBUG=1"}
						value={envText}
						onChange={(event) => setEnvText(event.target.value)}
						className="font-mono text-xs"
					/>
				</Field>

				{error ? <ErrorNote>{error}</ErrorNote> : null}

				<div className="flex items-center justify-between gap-3 border-t border-white/[0.06] pt-4">
					<p className="hidden text-[10.5px] text-zinc-600 sm:block">
						The service starts as soon as it is created.
					</p>
					<div className="ml-auto flex items-center gap-2">
						{onCancel ? (
							<Button variant="ghost" onClick={onCancel}>
								Cancel
							</Button>
						) : null}
						<Button
							type="submit"
							variant="gradient"
							size="lg"
							busy={busy}
							disabled={!name.trim()}
							className="min-w-28"
						>
							{!busy ? (
								<Plus className="size-3.5 transition-transform duration-300 ease-out-expo group-hover/btn:rotate-90" />
							) : null}
							{busy ? "Deploying" : "Deploy bot"}
						</Button>
					</div>
				</div>
			</form>
		</div>
	);
};
