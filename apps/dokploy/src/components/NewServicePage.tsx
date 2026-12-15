import { useEffect, useRef, useState, type FormEvent } from "react";
import {
	AlertTriangle,
	ArrowLeft,
	CheckCircle2,
	Cpu,
	Eye,
	EyeOff,
	FileText,
	FileUp,
	GitBranch,
	Globe2,
	HardDrive,
	KeyRound,
	Link2,
	Loader2,
	Lock,
	Plus,
	RefreshCw,
	Rocket,
	ShieldCheck,
	Sparkles,
	Trash2,
	Upload,
	X,
} from "lucide-react";
import { api, ApiError } from "../api";
import type {
	Bot,
	EnvEntryInput,
	NodeResources,
	RepoInspection,
	RestartPolicy,
	Runtime,
	RuntimeInfo,
	ServerNode,
} from "../types";
import { cx, formatBytes } from "../format";
import {
	formatDiskSummary,
	formatRamSummary,
	ServerCapacityPanel,
} from "./ServerCapacityPanel";
import { SshKeyPanel } from "./SshKeyPanel";
import { parseEnvLines } from "./VariablesManager";
import {
	Button,
	ErrorNote,
	Field,
	Input,
	PrivateVaultBadge,
	RuntimeBadge,
	Segmented,
	Textarea,
} from "./ui";

type GitVisibility = "public" | "private";
type PrivateAuthMethod = "token" | "ssh";

const isSshGitUrl = (url: string) =>
	/^(?:git\+)?ssh:\/\/[^\s]+$/i.test(url) ||
	/^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:[^\s]+$/.test(url);

const stripBrowserTreePath = (raw: string) => {
	const trimmed = raw.trim();
	const match = trimmed.match(
		/^(https?:\/\/[^/\s]+\/[^/\s]+\/[^/\s]+?)\/tree\/([^/\s#?]+).*$/i,
	);
	if (match) {
		return {
			url: `${match[1]}.git`,
			branch: decodeURIComponent(match[2] ?? ""),
		};
	}
	return { url: trimmed, branch: null as string | null };
};

const extractEmbeddedTokenFromUrl = (raw: string) => {
	if (!/^https?:\/\//i.test(raw.trim())) {
		return { cleanUrl: raw.trim(), token: null as string | null };
	}
	try {
		const parsed = new URL(raw.trim());
		const embedded = parsed.password || parsed.username || "";
		if (!embedded) return { cleanUrl: raw.trim(), token: null };
		parsed.username = "";
		parsed.password = "";
		return {
			cleanUrl: parsed.toString(),
			token: decodeURIComponent(embedded),
		};
	} catch {
		return { cleanUrl: raw.trim(), token: null };
	}
};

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

const normalizeGitUrl = (
	raw: string,
	visibility: GitVisibility,
	privateMethod: PrivateAuthMethod,
) =>
	visibility === "private" && privateMethod === "ssh"
		? toSshGitUrl(raw)
		: toHttpsGitUrl(raw);

const suggestNameFromUrl = (raw: string) => {
	const cleaned = raw.trim().replace(/\.git$/i, "").replace(/\/+$/, "");
	const tail = cleaned.split(/[/:]/).pop() ?? "";
	return tail.replace(/[^A-Za-z0-9_-]/g, "-").slice(0, 60);
};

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

const RUNTIME_OPTIONS: {
	value: Runtime;
	label: string;
	placeholder: string;
	desc: string;
}[] = [
	{
		value: "python",
		label: "Python",
		placeholder: "main.py",
		desc: "Auto-creates .venv & installs requirements.txt",
	},
	{
		value: "go",
		label: "Go",
		placeholder: "main.go",
		desc: "Compiles go.mod binary or runs go run",
	},
	{
		value: "node",
		label: "Node.js",
		placeholder: "index.js",
		desc: "Installs production deps from package.json",
	},
];

const runtimeLabelFor = (runtime: Runtime) =>
	RUNTIME_OPTIONS.find((option) => option.value === runtime)?.label ?? runtime;

const shortVersion = (version: string | null | undefined) =>
	version?.match(/\d+\.\d+(?:\.\d+)?/)?.[0] ?? "available";

const MAX_FILES = 200;
const MAX_FILE_SIZE = 5 * 1024 * 1024;
const MAX_TOTAL_SIZE = 10 * 1024 * 1024;

type DraftVar = {
	id: string;
	key: string;
	value: string;
	revealed: boolean;
};

const isEnvFilename = (filename: string) => {
	const base = filename.split("/").pop() ?? filename;
	return base === ".env" || base.startsWith(".env.");
};

export const NewServicePage = ({
	runtimes,
	localResources,
	localBotCount,
	servers,
	onCreated,
	onBack,
}: {
	runtimes: Record<Runtime, RuntimeInfo>;
	localResources: NodeResources | null;
	localBotCount: number;
	servers: ServerNode[];
	onCreated: (bot: Bot) => void;
	onBack: () => void;
}) => {
	const [name, setName] = useState("");
	const [serverId, setServerId] = useState<string>("");
	const [runtime, setRuntime] = useState<Runtime>("python");
	const [sourceType, setSourceType] = useState<"git" | "files">("git");
	const [files, setFiles] = useState<File[]>([]);
	const [envImportNotice, setEnvImportNotice] = useState<string | null>(null);
	const [gitUrl, setGitUrl] = useState("");
	const [gitBranch, setGitBranch] = useState("");
	const [gitVisibility, setGitVisibility] = useState<GitVisibility>("public");
	const [privateMethod, setPrivateMethod] =
		useState<PrivateAuthMethod>("token");
	const [gitToken, setGitToken] = useState("");
	const [showGitToken, setShowGitToken] = useState(false);
	const [sshPrivateKey, setSshPrivateKey] = useState("");
	const [sshPublicKey, setSshPublicKey] = useState("");
	const [sshFingerprint, setSshFingerprint] = useState("");
	const [sshNeedsSetupConfirm, setSshNeedsSetupConfirm] = useState(false);
	const [manualKey, setManualKey] = useState(false);
	const [generatingKey, setGeneratingKey] = useState(false);
	const [keyError, setKeyError] = useState<string | null>(null);
	const [entrypoint, setEntrypoint] = useState("");
	const [startCommand, setStartCommand] = useState("");
	const [restartPolicy, setRestartPolicy] = useState<RestartPolicy>("on-failure");
	const [syncEnvFile, setSyncEnvFile] = useState(true);
	const [variables, setVariables] = useState<DraftVar[]>([]);
	const [varKey, setVarKey] = useState("");
	const [varValue, setVarValue] = useState("");
	const [showVarValue, setShowVarValue] = useState(false);
	const [showRawEnv, setShowRawEnv] = useState(false);
	const [rawEnvText, setRawEnvText] = useState("");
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
	const nameManual = useRef(false);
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
		const url = normalizeGitUrl(rawUrl, gitVisibility, privateMethod);
		const usingSsh = gitVisibility === "private" && privateMethod === "ssh";
		const usingToken =
			gitVisibility === "private" && privateMethod === "token";
		const valid = usingSsh
			? isSshGitUrl(url)
			: /^https:\/\/[^\s]+$/i.test(url);
		if (!rawUrl || !valid) {
			lastRequestedUrl.current = "";
			setInspectState({ status: "idle" });
			return;
		}
		if (usingSsh && (!hasCompletePrivateKey(sshPrivateKey) || sshNeedsSetupConfirm)) {
			lastRequestedUrl.current = url;
			setInspectState({ status: "waiting" });
			return;
		}
		if (usingToken && !gitToken.trim()) {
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
						sshKey: usingSsh ? sshPrivateKey : undefined,
						token: usingToken ? gitToken.trim() : undefined,
						serverId: serverId || undefined,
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
	}, [
		sourceType,
		gitUrl,
		gitVisibility,
		privateMethod,
		gitToken,
		sshPrivateKey,
		sshNeedsSetupConfirm,
		serverId,
		inspectRevision,
	]);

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
		const { url: withoutTree, branch: treeBranch } =
			stripBrowserTreePath(value);
		const { cleanUrl, token: embeddedToken } =
			extractEmbeddedTokenFromUrl(withoutTree);
		let nextVisibility = gitVisibility;
		let nextMethod = privateMethod;

		if (embeddedToken) {
			nextVisibility = "private";
			nextMethod = "token";
			setGitVisibility("private");
			setPrivateMethod("token");
			setGitToken(embeddedToken);
		} else if (isSshGitUrl(cleanUrl)) {
			nextVisibility = "private";
			nextMethod = "ssh";
			setGitVisibility("private");
			setPrivateMethod("ssh");
		}

		const next = normalizeGitUrl(cleanUrl, nextVisibility, nextMethod);
		if (!nameManual.current) {
			const suggested = suggestNameFromUrl(cleanUrl);
			if (suggested) setName(suggested);
		}
		if (next !== lastRequestedUrl.current) {
			manualFields.current = {
				branch: Boolean(treeBranch),
				entrypoint: false,
				startCommand: false,
			};
			branchRef.current = treeBranch ?? "";
			setGitBranch(treeBranch ?? "");
			setEntrypoint("");
			setStartCommand("");
			clearInspection();
		}
		setGitUrl(embeddedToken ? cleanUrl : treeBranch ? cleanUrl : value);
	};

	const blurGitUrl = () => {
		if (busy) return;
		const normalized = normalizeGitUrl(gitUrl, gitVisibility, privateMethod);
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
		setSshNeedsSetupConfirm(false);
		immediateInspect.current = true;
		setInspectRevision((current) => current + 1);
	};

	const changeVisibility = (value: GitVisibility) => {
		setGitVisibility(value);
		setKeyError(null);
		setGitUrl((current) => normalizeGitUrl(current, value, privateMethod));
		immediateInspect.current = true;
		setInspectRevision((current) => current + 1);
	};

	const changePrivateMethod = (method: PrivateAuthMethod) => {
		setPrivateMethod(method);
		setKeyError(null);
		setGitUrl((current) => normalizeGitUrl(current, gitVisibility, method));
		immediateInspect.current = true;
		setInspectRevision((current) => current + 1);
	};

	const generateSshKey = async () => {
		if (generatingKey) return;
		setGeneratingKey(true);
		setKeyError(null);
		try {
			const pair = await api.generateSshKey();
			setSshNeedsSetupConfirm(true);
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
		setSshNeedsSetupConfirm(false);
		setSshPrivateKey("");
		setSshPublicKey("");
		setSshFingerprint("");
	};

	const editPrivateKey = (value: string) => {
		immediateInspect.current = true;
		setSshNeedsSetupConfirm(false);
		setSshPrivateKey(value);
		setSshPublicKey("");
		setSshFingerprint("");
	};

	const addFiles = async (list: FileList | null) => {
		if (!list) return;
		const incoming = Array.from(list);
		const regularFiles: File[] = [];
		let importedCount = 0;

		for (const file of incoming) {
			if (isEnvFilename(file.name)) {
				const text = await file.text();
				const parsed = parseEnvLines(text);
				if (parsed.length > 0) {
					setVariables((current) => {
						const map = new Map(current.map((item) => [item.key, item]));
						for (const entry of parsed) {
							map.set(entry.key, {
								id: `envfile:${entry.key}:${Date.now()}`,
								key: entry.key,
								value: entry.value,
								revealed: false,
							});
						}
						return [...map.values()];
					});
					importedCount += parsed.length;
				}
			} else {
				regularFiles.push(file);
			}
		}

		if (importedCount > 0) {
			setEnvImportNotice(
				`Imported ${importedCount} variable${importedCount === 1 ? "" : "s"} from .env directly into the Encrypted Vault (excluded from disk upload).`,
			);
		}

		const next = [...files];
		for (const file of regularFiles) {
			if (!next.some((existing) => existing.name === file.name)) {
				next.push(file);
			}
		}
		setFiles(next.slice(0, MAX_FILES));
		if (fileInput.current) fileInput.current.value = "";
	};

	const addVariable = () => {
		const trimmed = varKey.trim();
		if (!trimmed) return;
		if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(trimmed)) {
			setError(
				`Invalid variable name "${trimmed}". Use letters, numbers, and underscores only.`,
			);
			return;
		}
		setError(null);
		setVariables((current) => [
			...current.filter((item) => item.key !== trimmed),
			{
				id: `var:${trimmed}:${Date.now()}`,
				key: trimmed,
				value: varValue,
				revealed: false,
			},
		]);
		setVarKey("");
		setVarValue("");
	};

	const importRawVariables = () => {
		const parsed = parseEnvLines(rawEnvText);
		if (parsed.length === 0) {
			setError("No valid KEY=value lines found to import.");
			return;
		}
		setError(null);
		setVariables((current) => {
			const map = new Map(current.map((item) => [item.key, item]));
			for (const entry of parsed) {
				map.set(entry.key, {
					id: `raw:${entry.key}:${Date.now()}`,
					key: entry.key,
					value: entry.value,
					revealed: false,
				});
			}
			return [...map.values()];
		});
		setRawEnvText("");
		setShowRawEnv(false);
	};

	const submit = async (event: FormEvent) => {
		event.preventDefault();
		if (busy) return;
		setError(null);

		const trimmedName = name.trim();
		if (!trimmedName) {
			setError("Give the service a name.");
			return;
		}
		if (sourceType === "files") {
			if (files.length === 0) {
				setError("Choose at least one source file to upload.");
				return;
			}
			const total = files.reduce((sum, file) => sum + file.size, 0);
			if (files.some((file) => file.size > MAX_FILE_SIZE)) {
				setError(
					`Each file must be smaller than ${formatBytes(MAX_FILE_SIZE)}.`,
				);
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
			gitUrlForSubmit = normalizeGitUrl(
				gitUrlForSubmit,
				gitVisibility,
				privateMethod,
			);
			const usingSsh = gitVisibility === "private" && privateMethod === "ssh";
			const usingToken =
				gitVisibility === "private" && privateMethod === "token";

			if (!usingSsh) {
				if (!/^https:\/\/[^\s]+$/i.test(gitUrlForSubmit)) {
					setError(
						"HTTPS repositories need an https:// URL, for example https://github.com/you/bot.git",
					);
					return;
				}
				if (usingToken && !gitToken.trim()) {
					setError(
						"Enter a Personal Access Token (PAT) for this private repository, or switch to SSH Deploy Key.",
					);
					return;
				}
			} else {
				if (!isSshGitUrl(gitUrlForSubmit)) {
					setError(
						"SSH repositories need an SSH URL, for example git@github.com:you/bot.git",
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

		const pendingMap = new Map<string, string>();
		for (const item of variables) {
			pendingMap.set(item.key, item.value);
		}
		if (rawEnvText.trim()) {
			for (const entry of parseEnvLines(rawEnvText)) {
				pendingMap.set(entry.key, entry.value);
			}
		}
		if (varKey.trim() && /^[A-Za-z_][A-Za-z0-9_]*$/.test(varKey.trim())) {
			pendingMap.set(varKey.trim(), varValue);
		}
		const pendingVariables: EnvEntryInput[] = [...pendingMap.entries()].map(
			([key, value]) => ({ key, value }),
		);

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
								gitVisibility === "private" && privateMethod === "ssh"
									? sshPrivateKey.trim() || undefined
									: undefined,
							token:
								gitVisibility === "private" && privateMethod === "token"
									? gitToken.trim() || undefined
									: undefined,
						};

			const bot = await api.createBot({
				name: trimmedName,
				runtime,
				entrypoint: entrypoint.trim() || undefined,
				startCommand: startCommand.trim() || undefined,
				syncEnvFile,
				restartPolicy,
				serverId: serverId || undefined,
				variables: pendingVariables,
				source,
			});

			onCreated(bot);
		} catch (cause) {
			setError(
				cause instanceof ApiError
					? cause.message
					: "Could not create the service. Check the inputs and try again.",
			);
		} finally {
			setBusy(false);
		}
	};

	return (
		<div className="mx-auto w-full max-w-6xl animate-fade-in px-4 pb-20 pt-6 sm:px-7">
			{/* Top Page Header */}
			<div className="mb-6 flex flex-wrap items-center justify-between gap-4 border-b border-white/[0.07] pb-5">
				<div className="flex items-start gap-3">
					<button
						type="button"
						onClick={onBack}
						className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg border border-white/[0.08] bg-white/[0.03] text-zinc-400 transition-all hover:border-white/[0.18] hover:bg-white/[0.07] hover:text-white"
						aria-label="Back to services"
					>
						<ArrowLeft className="size-4" />
					</button>
					<div>
						<div className="flex flex-wrap items-center gap-2.5">
							<h1 className="text-[20px] font-semibold tracking-tight text-white">
								New Service
							</h1>
							<PrivateVaultBadge />
						</div>
						<p className="mt-1 text-[12.5px] text-zinc-500">
							Deploy a private Python, Go, or Node.js service with AES-256-GCM
							encrypted secrets.
						</p>
					</div>
				</div>
				<Button variant="ghost" onClick={onBack}>
					Cancel
				</Button>
			</div>

			<form
				onSubmit={submit}
				className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_330px]"
			>
				{/* Left Column: Step-by-step Configuration */}
				<div className="flex flex-col gap-5">
					{/* 1. Source Selector */}
					<section className="rounded-2xl border border-white/[0.08] bg-[#0d0e14] p-5 shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]">
						<div className="mb-3.5 flex items-center justify-between">
							<h2 className="text-[13px] font-semibold text-zinc-100">
								1. Choose Deployment Source
							</h2>
							<span className="text-[11px] text-zinc-500">
								Auto-detects runtime & startup
							</span>
						</div>
						<div className="grid gap-3 sm:grid-cols-2">
							<button
								type="button"
								onClick={() => setSourceType("git")}
								className={cx(
									"flex items-start gap-3 rounded-xl border p-4 text-left transition-all duration-200",
									sourceType === "git"
										? "border-violet-400/50 bg-violet-500/[0.09] shadow-[0_12px_30px_-16px_rgba(139,92,246,0.65)]"
										: "border-white/[0.08] bg-[#090a0f] hover:border-white/[0.16] hover:bg-white/[0.03]",
								)}
							>
								<span
									className={cx(
										"flex size-9 shrink-0 items-center justify-center rounded-lg border",
										sourceType === "git"
											? "border-violet-400/35 bg-violet-500/20 text-violet-200"
											: "border-white/[0.08] bg-white/[0.04] text-zinc-400",
									)}
								>
									<GitBranch className="size-4" />
								</span>
								<div>
									<p className="text-[13px] font-semibold text-zinc-100">
										Git Repository
									</p>
									<p className="mt-0.5 text-[11px] leading-relaxed text-zinc-500">
										Clone public HTTPS or private SSH repos with 1-click upgrade
									</p>
								</div>
							</button>

							<button
								type="button"
								onClick={() => setSourceType("files")}
								className={cx(
									"flex items-start gap-3 rounded-xl border p-4 text-left transition-all duration-200",
									sourceType === "files"
										? "border-violet-400/50 bg-violet-500/[0.09] shadow-[0_12px_30px_-16px_rgba(139,92,246,0.65)]"
										: "border-white/[0.08] bg-[#090a0f] hover:border-white/[0.16] hover:bg-white/[0.03]",
								)}
							>
								<span
									className={cx(
										"flex size-9 shrink-0 items-center justify-center rounded-lg border",
										sourceType === "files"
											? "border-violet-400/35 bg-violet-500/20 text-violet-200"
											: "border-white/[0.08] bg-white/[0.04] text-zinc-400",
									)}
								>
									<Upload className="size-4" />
								</span>
								<div>
									<p className="text-[13px] font-semibold text-zinc-100">
										Upload Source Files
									</p>
									<p className="mt-0.5 text-[11px] leading-relaxed text-zinc-500">
										Drag & drop bot scripts; .env files import straight to Vault
									</p>
								</div>
							</button>
						</div>

						{/* Source Details */}
						<div className="mt-4 border-t border-white/[0.06] pt-4">
							{sourceType === "git" ? (
								<div className="flex animate-fade-in flex-col gap-3.5">
									<div className="flex flex-wrap items-center justify-between gap-2">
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
													label: "Private Repo",
													icon: <Lock className="size-3" />,
												},
											]}
											className="w-full max-w-[260px]"
										/>
									</div>

									{gitVisibility === "private" ? (
										<div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/[0.07] bg-[#090a0f] px-3 py-2.5">
											<span className="text-[11px] font-medium text-zinc-400">
												Private authentication
											</span>
											<Segmented
												value={privateMethod}
												onChange={changePrivateMethod}
												options={[
													{
														value: "token",
														label: "Access Token (HTTPS)",
														icon: <KeyRound className="size-3" />,
													},
													{
														value: "ssh",
														label: "SSH Deploy Key",
														icon: <Lock className="size-3" />,
													},
												]}
												className="w-full max-w-[340px]"
											/>
										</div>
									) : null}

									<div className="grid gap-3 sm:grid-cols-[2fr_1fr]">
										<Field
											label="Repository URL"
											hint={
												gitVisibility === "public"
													? "Public repository — clones via https://"
													: privateMethod === "token"
														? "Private HTTPS URL — e.g. https://github.com/you/private-bot.git"
														: "Private SSH URL — e.g. git@github.com:you/private-bot.git"
											}
										>
											<Input
												placeholder={
													gitVisibility === "private" &&
													privateMethod === "ssh"
														? "git@github.com:you/bot.git"
														: "https://github.com/you/bot.git"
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
											hint="Optional — auto-detected"
										>
											<Input
												placeholder="main"
												value={gitBranch}
												onChange={(event) =>
													changeGitBranch(event.target.value)
												}
												onBlur={blurGitBranch}
												className="font-mono text-xs"
											/>
										</Field>
									</div>

									{gitVisibility === "private" && privateMethod === "token" ? (
										<Field
											label="Personal Access Token (PAT)"
											hint="Encrypted with AES-256-GCM; injected only during clone/upgrade and never stored in git config or logs"
										>
											<div className="relative">
												<Input
													type={showGitToken ? "text" : "password"}
													placeholder="ghp_... / github_pat_... / glpat-..."
													value={gitToken}
													onChange={(event) => setGitToken(event.target.value)}
													spellCheck={false}
													autoComplete="new-password"
													className="pr-9 font-mono text-xs"
												/>
												<button
													type="button"
													aria-label={showGitToken ? "Hide token" : "Show token"}
													onClick={() => setShowGitToken((v) => !v)}
													className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-200"
												>
													{showGitToken ? (
														<EyeOff className="size-3.5" />
													) : (
														<Eye className="size-3.5" />
													)}
												</button>
											</div>
										</Field>
									) : null}

									{inspectState.status !== "idle" ? (
										<div
											key={inspectState.status}
											className={cx(
												"flex animate-slide-down items-start gap-2.5 rounded-xl border px-3.5 py-2.5",
												inspectState.status === "loading" &&
													"border-violet-400/25 bg-violet-400/[0.06]",
												inspectState.status === "ready" &&
													"border-emerald-400/20 bg-emerald-400/[0.05]",
												inspectState.status === "waiting" &&
													"border-amber-400/20 bg-amber-400/[0.04]",
												inspectState.status === "error" &&
													"border-rose-500/25 bg-rose-500/[0.07]",
											)}
										>
											<span className="mt-0.5 shrink-0">
												{inspectState.status === "loading" ? (
													<Loader2 className="size-4 animate-spin text-violet-300" />
												) : inspectState.status === "ready" ? (
													<Sparkles className="size-4 text-emerald-300" />
												) : inspectState.status === "waiting" ? (
													<KeyRound className="size-4 text-amber-300" />
												) : (
													<AlertTriangle className="size-4 text-rose-300" />
												)}
											</span>
											<div className="min-w-0 flex-1">
												{inspectState.status === "loading" ? (
													<p className="text-[11.5px] font-medium text-violet-100">
														Inspecting repository branch and startup files…
													</p>
												) : inspectState.status === "ready" ? (
													<>
														<p className="text-[11.5px] font-medium text-emerald-100">
															Detected{" "}
															<span className="font-mono text-emerald-200">
																{inspectState.result.branch ?? "default"}
															</span>
														</p>
														<p className="mt-0.5 truncate font-mono text-[11px] text-zinc-400">
															{[
																inspectState.result.runtime
																	? runtimeLabelFor(inspectState.result.runtime)
																	: null,
																inspectState.result.entrypoint,
																inspectState.result.startCommand,
															]
																.filter(Boolean)
																.join(" · ") || "No startup file detected"}
														</p>
													</>
												) : inspectState.status === "waiting" ? (
													<div className="flex flex-wrap items-center justify-between gap-2">
														<p className="text-[11.5px] text-amber-200">
															{privateMethod === "token"
																? "Enter your Personal Access Token above to scan and import this private repository."
																: sshNeedsSetupConfirm && sshPublicKey
																	? "Deploy key ready — add the public key to GitHub Deploy Keys, then verify."
																	: "Add or generate an SSH deploy key below to inspect this private repository."}
														</p>
														{privateMethod === "ssh" &&
														hasCompletePrivateKey(sshPrivateKey) ? (
															<Button
																size="sm"
																variant="secondary"
																onClick={retryInspection}
															>
																<RefreshCw className="size-3" /> Verify & Scan
															</Button>
														) : null}
													</div>
												) : (
													<p className="text-[11.5px] break-words text-rose-200">
														{inspectState.message}
													</p>
												)}
											</div>
											{inspectState.status === "ready" ||
											inspectState.status === "error" ? (
												<button
													type="button"
													onClick={retryInspection}
													title="Re-scan repository"
													className="flex size-6 shrink-0 items-center justify-center rounded-md border border-white/[0.08] bg-white/[0.04] text-zinc-400 hover:text-white"
												>
													<RefreshCw className="size-3" />
												</button>
											) : null}
										</div>
									) : null}

									{gitVisibility === "private" && privateMethod === "ssh" ? (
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
							) : (
								<div className="flex animate-fade-in flex-col gap-3">
									<label
										className={cx(
											"group flex cursor-pointer flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed px-4 py-8 text-center transition-all duration-300",
											dragging
												? "scale-[1.01] border-violet-400/70 bg-violet-400/[0.08]"
												: "border-white/[0.12] bg-[#090a0f] hover:border-violet-400/40 hover:bg-violet-400/[0.03]",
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
											void addFiles(event.dataTransfer.files);
										}}
									>
										<span className="mb-1 flex size-11 items-center justify-center rounded-full border border-white/[0.09] bg-white/[0.04] text-zinc-400 transition-transform group-hover:scale-110 group-hover:text-violet-300">
											<FileUp className="size-5" />
										</span>
										<span className="text-[12.5px] font-medium text-zinc-200">
											Choose files or drag & drop here
										</span>
										<span className="text-[11px] text-zinc-500">
											Up to {formatBytes(MAX_TOTAL_SIZE)} · Any{" "}
											<code className="font-mono text-zinc-400">.env</code> file
											is automatically moved to the Encrypted Vault
										</span>
										<input
											ref={fileInput}
											type="file"
											multiple
											className="hidden"
											onChange={(event) => void addFiles(event.target.files)}
										/>
									</label>

									{envImportNotice ? (
										<div className="flex items-center gap-2 rounded-lg border border-emerald-400/25 bg-emerald-400/[0.07] px-3 py-2 text-[11.5px] text-emerald-200">
											<CheckCircle2 className="size-4 shrink-0 text-emerald-300" />
											<span className="flex-1">{envImportNotice}</span>
											<button
												type="button"
												onClick={() => setEnvImportNotice(null)}
												className="text-emerald-300/70 hover:text-emerald-100"
											>
												<X className="size-3.5" />
											</button>
										</div>
									) : null}

									{files.length > 0 ? (
										<ul className="flex max-h-44 flex-col divide-y divide-white/[0.05] overflow-y-auto rounded-xl border border-white/[0.08] bg-[#090a0f]">
											{files.map((file) => (
												<li
													key={file.name}
													className="flex items-center justify-between gap-2 px-3 py-2 text-[11.5px]"
												>
													<span className="truncate font-mono text-zinc-200">
														{file.name}
													</span>
													<span className="flex shrink-0 items-center gap-2.5 text-zinc-500">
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
															className="text-zinc-500 hover:text-rose-300"
															aria-label={`Remove ${file.name}`}
														>
															<X className="size-3.5" />
														</button>
													</span>
												</li>
											))}
										</ul>
									) : null}
								</div>
							)}
						</div>
					</section>

					{/* 2. Service Identity & Runtime */}
					<section className="rounded-2xl border border-white/[0.08] bg-[#0d0e14] p-5 shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]">
						<h2 className="mb-3.5 text-[13px] font-semibold text-zinc-100">
							2. Service Identity & Runtime
						</h2>
						<div className="flex flex-col gap-4">
							<div>
								<div className="mb-1.5 flex items-center justify-between gap-2">
									<span className="text-[11px] font-medium tracking-wide text-zinc-400">
										Choose Server
									</span>
									<span className="text-[10.5px] text-zinc-500">
										{servers.length + 1} node{servers.length === 0 ? "" : "s"}{" "}
										available
									</span>
								</div>

								<div className="grid gap-2.5 sm:grid-cols-2">
									{/* Local Primary Server Box */}
									{(() => {
										const active = serverId === "";
										const diskText = formatDiskSummary(localResources);
										const ramText = formatRamSummary(localResources);
										return (
											<button
												type="button"
												onClick={() => setServerId("")}
												aria-pressed={active}
												className={cx(
													"flex flex-col gap-2 rounded-xl border p-3 text-left transition-all duration-200",
													active
														? "border-violet-400/50 bg-violet-500/[0.1] shadow-[0_10px_24px_-14px_rgba(139,92,246,0.7)]"
														: "border-white/[0.08] bg-[#090a0f] hover:border-white/[0.16]",
												)}
											>
												<div className="flex items-start justify-between gap-2">
													<div className="flex min-w-0 items-center gap-2">
														<span className="flex size-7 shrink-0 items-center justify-center rounded-lg border border-violet-400/30 bg-violet-500/15 text-violet-200">
															<Cpu className="size-3.5" />
														</span>
														<div className="min-w-0">
															<p className="truncate text-[12.5px] font-semibold text-zinc-100">
																Primary Server (Local)
															</p>
															<p className="text-[10px] text-zinc-500">
																Local host · {localBotCount} service
																{localBotCount === 1 ? "" : "s"}
															</p>
														</div>
													</div>
													<span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-emerald-400/25 bg-emerald-400/10 px-1.5 py-0.5 text-[9.5px] font-medium text-emerald-300">
														<span className="size-1.5 rounded-full bg-emerald-400" />
														Online
													</span>
												</div>
												<div className="flex flex-wrap items-center justify-between gap-1.5 border-t border-white/[0.05] pt-2 font-mono text-[10px] text-zinc-400">
													<span className="inline-flex items-center gap-1">
														<HardDrive className="size-3 text-violet-300" />
														{diskText ?? "Loading disk…"}
													</span>
													{ramText ? (
														<span className="text-zinc-500">{ramText}</span>
													) : null}
												</div>
											</button>
										);
									})()}

									{/* Connected Worker Boxes */}
									{servers.map((srv) => {
										const active = serverId === srv.id;
										const online = srv.status === "online";
										const diskText = formatDiskSummary(srv.resources);
										const ramText = formatRamSummary(srv.resources);
										const count = srv.botCount ?? 0;
										return (
											<button
												key={srv.id}
												type="button"
												onClick={() => setServerId(srv.id)}
												aria-pressed={active}
												className={cx(
													"flex flex-col gap-2 rounded-xl border p-3 text-left transition-all duration-200",
													active
														? "border-violet-400/50 bg-violet-500/[0.1] shadow-[0_10px_24px_-14px_rgba(139,92,246,0.7)]"
														: "border-white/[0.08] bg-[#090a0f] hover:border-white/[0.16]",
												)}
											>
												<div className="flex items-start justify-between gap-2">
													<div className="flex min-w-0 items-center gap-2">
														<span
															className={cx(
																"flex size-7 shrink-0 items-center justify-center rounded-lg border",
																online
																	? "border-indigo-400/30 bg-indigo-500/15 text-indigo-200"
																	: "border-rose-400/25 bg-rose-500/10 text-rose-300",
															)}
														>
															{srv.mode === "outbound" ? (
																<Link2 className="size-3.5" />
															) : (
																<Globe2 className="size-3.5" />
															)}
														</span>
														<div className="min-w-0">
															<p className="truncate text-[12.5px] font-semibold text-zinc-100">
																{srv.name}
															</p>
															<p className="truncate text-[10px] text-zinc-500">
																{srv.mode === "outbound"
																	? "Reverse Link"
																	: "Direct URL"}{" "}
																· {count} service{count === 1 ? "" : "s"}
															</p>
														</div>
													</div>
													<span
														className={cx(
															"inline-flex shrink-0 items-center gap-1 rounded-full border px-1.5 py-0.5 text-[9.5px] font-medium",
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
												</div>
												<div className="flex flex-wrap items-center justify-between gap-1.5 border-t border-white/[0.05] pt-2 font-mono text-[10px] text-zinc-400">
													<span className="inline-flex items-center gap-1">
														<HardDrive className="size-3 text-indigo-300" />
														{diskText ??
															srv.osInfo ??
															"Waiting for worker"}
													</span>
													{ramText ? (
														<span className="text-zinc-500">{ramText}</span>
													) : null}
												</div>
											</button>
										);
									})}
								</div>

								{/* Selected Server Space & Specs Box */}
								<div className="mt-2.5">
									<ServerCapacityPanel
										selectedServer={
											serverId
												? (servers.find((s) => s.id === serverId) ?? null)
												: null
										}
										localResources={localResources}
										localRuntimes={runtimes}
										localBotCount={localBotCount}
									/>
								</div>
							</div>

							<Field
								label="Service Name"
								hint="Unique name for this private service"
							>
								<Input
									placeholder="telegram-support-bot"
									value={name}
									onChange={(event) => {
										nameManual.current = true;
										setName(event.target.value);
									}}
									maxLength={80}
								/>
							</Field>

							<div>
								<span className="mb-1.5 block text-[11px] font-medium tracking-wide text-zinc-400">
									Runtime
								</span>
								<div className="grid gap-2.5 sm:grid-cols-3">
									{RUNTIME_OPTIONS.map((option) => {
										const activeRuntimes =
											(serverId
												? servers.find((s) => s.id === serverId)?.runtimes
												: null) ?? runtimes;
										const info = activeRuntimes[option.value];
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
													"flex flex-col gap-2 rounded-xl border p-3 text-left transition-all duration-200",
													active
														? "border-violet-400/50 bg-violet-500/[0.1] shadow-[0_10px_24px_-14px_rgba(139,92,246,0.7)]"
														: "border-white/[0.08] bg-[#090a0f] hover:border-white/[0.16]",
												)}
											>
												<div className="flex items-center justify-between gap-2">
													<span className="flex items-center gap-2 text-[12.5px] font-semibold text-zinc-100">
														<RuntimeBadge runtime={option.value} size="sm" />
														{option.label}
													</span>
													<span
														className={cx(
															"font-mono text-[10px]",
															info?.available
																? "text-emerald-300/90"
																: "text-amber-400/80",
														)}
													>
														{info?.available
															? shortVersion(info.version)
															: "missing"}
													</span>
												</div>
												<p className="text-[10.5px] leading-relaxed text-zinc-500">
													{option.desc}
												</p>
											</button>
										);
									})}
								</div>
							</div>

							<div className="grid gap-4 sm:grid-cols-2">
								<Field
									label="Entrypoint"
									hint="Optional — auto-detected from source"
								>
									<Input
										placeholder={placeholder}
										value={entrypoint}
										onChange={(event) => {
											manualFields.current.entrypoint = true;
											setEntrypoint(event.target.value);
										}}
										className="font-mono text-xs"
									/>
								</Field>
								<Field
									label="Start Command"
									hint="Optional — overrides default runtime command"
								>
									<Input
										placeholder={
											runtime === "node"
												? "npm start"
												: runtime === "go"
													? "./.dockyard-bot"
													: "python3 -u main.py"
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
								label="Bot Runner Restart Policy"
								hint="Controls automatic crash recovery in the Bot Runner supervisor"
							>
								<Segmented
									value={restartPolicy}
									onChange={setRestartPolicy}
									options={[
										{ value: "on-failure", label: "On Failure" },
										{ value: "always", label: "Always" },
										{ value: "never", label: "Never" },
									]}
									className="max-w-sm"
								/>
							</Field>
						</div>
					</section>

					{/* 3. Encrypted Environment Variables */}
					<section className="rounded-2xl border border-white/[0.08] bg-[#0d0e14] p-5 shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]">
						<div className="mb-3 flex flex-wrap items-center justify-between gap-2">
							<div>
								<h2 className="text-[13px] font-semibold text-zinc-100">
									3. Encrypted Environment Variables
								</h2>
								<p className="mt-0.5 text-[11px] text-zinc-500">
									Encrypted with AES-256-GCM · Never written to disk · Never
									logged
								</p>
							</div>
							<button
								type="button"
								onClick={() => setShowRawEnv((v) => !v)}
								className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.08] bg-white/[0.03] px-2.5 py-1 text-[11px] font-medium text-zinc-300 hover:border-white/[0.18] hover:text-white"
							>
								<FileText className="size-3" />
								{showRawEnv ? "Close Raw Paste" : "Paste .env"}
							</button>
						</div>

						{showRawEnv ? (
							<div className="mb-4 animate-slide-down rounded-xl border border-white/[0.09] bg-[#090a0f] p-3">
								<Textarea
									rows={4}
									value={rawEnvText}
									onChange={(event) => setRawEnvText(event.target.value)}
									placeholder={"BOT_TOKEN=...\nDATABASE_URL=..."}
									className="font-mono text-xs"
								/>
								<div className="mt-2 flex items-center justify-between gap-2">
									<span className="text-[10.5px] text-zinc-500">
										Also auto-imported on deploy if left open
									</span>
									<div className="flex gap-2">
										<Button
											size="sm"
											variant="ghost"
											onClick={() => {
												setRawEnvText("");
												setShowRawEnv(false);
											}}
										>
											Cancel
										</Button>
										<Button
											size="sm"
											disabled={!rawEnvText.trim()}
											onClick={importRawVariables}
										>
											Add to Encrypted List
										</Button>
									</div>
								</div>
							</div>
						) : null}

						<div className="flex flex-col gap-2 sm:flex-row sm:items-center">
							<Input
								placeholder="BOT_TOKEN"
								value={varKey}
								onChange={(event) => setVarKey(event.target.value)}
								onKeyDown={(event) => {
									if (event.key === "Enter") {
										event.preventDefault();
										addVariable();
									}
								}}
								spellCheck={false}
								autoComplete="off"
								className="h-9 font-mono text-xs sm:w-[40%]"
							/>
							<div className="relative flex-1">
								<Input
									type={showVarValue ? "text" : "password"}
									placeholder="secret value"
									value={varValue}
									onChange={(event) => setVarValue(event.target.value)}
									onKeyDown={(event) => {
										if (event.key === "Enter") {
											event.preventDefault();
											addVariable();
										}
									}}
									spellCheck={false}
									autoComplete="new-password"
									className="h-9 pr-9 font-mono text-xs"
								/>
								<button
									type="button"
									aria-label={showVarValue ? "Hide value" : "Show value"}
									onClick={() => setShowVarValue((v) => !v)}
									className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-200"
								>
									{showVarValue ? (
										<EyeOff className="size-3.5" />
									) : (
										<Eye className="size-3.5" />
									)}
								</button>
							</div>
							<Button
								variant="secondary"
								onClick={addVariable}
								disabled={!varKey.trim()}
								className="h-9"
							>
								<Plus className="size-3.5" /> Add
							</Button>
						</div>

						{variables.length > 0 ? (
							<div className="mt-3 divide-y divide-white/[0.05] overflow-hidden rounded-xl border border-white/[0.08] bg-[#090a0f]">
								{variables.map((item) => (
									<div
										key={item.id}
										className="flex items-center justify-between gap-3 px-3 py-2"
									>
										<div className="flex min-w-0 flex-1 items-center gap-2">
											<Lock className="size-3 shrink-0 text-violet-400" />
											<span className="truncate font-mono text-[11.5px] font-medium text-zinc-200">
												{item.key}
											</span>
											<span className="text-zinc-600">=</span>
											<span className="truncate font-mono text-[11.5px] text-zinc-400">
												{item.revealed
													? item.value || "—"
													: "•".repeat(Math.min(Math.max(item.value.length, 6), 14))}
											</span>
										</div>
										<div className="flex shrink-0 items-center gap-1">
											<button
												type="button"
												aria-label={item.revealed ? "Hide" : "Reveal"}
												onClick={() =>
													setVariables((current) =>
														current.map((v) =>
															v.id === item.id
																? { ...v, revealed: !v.revealed }
																: v,
														),
													)
												}
												className="rounded p-1 text-zinc-500 hover:bg-white/[0.06] hover:text-zinc-200"
											>
												{item.revealed ? (
													<EyeOff className="size-3.5" />
												) : (
													<Eye className="size-3.5" />
												)}
											</button>
											<button
												type="button"
												aria-label={`Remove ${item.key}`}
												onClick={() =>
													setVariables((current) =>
														current.filter((v) => v.id !== item.id),
													)
												}
												className="rounded p-1 text-zinc-500 hover:bg-rose-500/10 hover:text-rose-300"
											>
												<Trash2 className="size-3.5" />
											</button>
										</div>
									</div>
								))}
							</div>
						) : null}

						<label className="mt-4 flex cursor-pointer items-start gap-2.5 rounded-xl border border-white/[0.07] bg-[#090a0f] px-3 py-2.5">
							<input
								type="checkbox"
								checked={syncEnvFile}
								onChange={(event) => setSyncEnvFile(event.target.checked)}
								className="mt-0.5 size-3.5 rounded border-white/20 accent-violet-500"
							/>
							<span className="text-[11px] leading-relaxed text-zinc-400">
								<strong className="font-medium text-zinc-200">
									Runtime .env bridge (recommended)
								</strong>{" "}
								— Syncs encrypted variables into an ephemeral{" "}
								<code className="font-mono text-zinc-300">0600</code>{" "}
								<code className="font-mono text-zinc-300">.env</code> file while
								the bot runs so <code className="font-mono text-zinc-300">dotenv</code>{" "}
								readers find them, then zero-shreds it on stop or delete.
							</span>
						</label>
					</section>

					{error ? <ErrorNote>{error}</ErrorNote> : null}
				</div>

				{/* Right Column: Live Service Summary & Deploy Action */}
				<aside className="lg:sticky lg:top-6 lg:self-start">
					<div className="relative overflow-hidden rounded-2xl border border-white/[0.09] bg-[#0d0e14] p-5 shadow-[0_24px_60px_-24px_rgba(0,0,0,0.9),inset_0_1px_0_rgba(255,255,255,0.05)]">
						<span
							aria-hidden
							className="pointer-events-none absolute inset-x-8 top-0 h-px bg-gradient-to-r from-transparent via-violet-400/60 to-transparent"
						/>
						<div className="flex items-center gap-3">
							<RuntimeBadge runtime={runtime} size="lg" />
							<div className="min-w-0 flex-1">
								<p className="truncate text-[14px] font-semibold text-white">
									{name.trim() || "untitled-service"}
								</p>
								<p className="mt-0.5 text-[11px] text-zinc-500">
									{runtimeLabelFor(runtime)} ·{" "}
									{entrypoint.trim() || placeholder}
								</p>
							</div>
						</div>

						<dl className="mt-5 divide-y divide-white/[0.05] rounded-xl border border-white/[0.06] bg-[#090a0f] text-[11.5px]">
							<div className="flex items-center justify-between px-3 py-2.5">
								<dt className="text-zinc-500">Server</dt>
								<dd className="text-zinc-200">
									{serverId
										? (servers.find((s) => s.id === serverId)?.name ?? "Worker")
										: "Local"}
								</dd>
							</div>
							<div className="flex items-center justify-between px-3 py-2.5">
								<dt className="text-zinc-500">Visibility</dt>
								<dd className="flex items-center gap-1 font-medium text-violet-200">
									<Lock className="size-3 text-violet-300" /> Private
								</dd>
							</div>
							<div className="flex items-center justify-between px-3 py-2.5">
								<dt className="text-zinc-500">Encryption</dt>
								<dd className="font-mono text-[11px] text-emerald-300">
									AES-256-GCM
								</dd>
							</div>
							<div className="flex items-center justify-between px-3 py-2.5">
								<dt className="text-zinc-500">Source</dt>
								<dd className="text-zinc-300">
									{sourceType === "git"
										? gitVisibility === "private"
											? privateMethod === "ssh"
												? "Private Git (SSH)"
												: "Private Git (Token)"
											: "Public Git"
										: `${files.length} file${files.length === 1 ? "" : "s"}`}
								</dd>
							</div>
							<div className="flex items-center justify-between px-3 py-2.5">
								<dt className="text-zinc-500">Encrypted vars</dt>
								<dd className="font-mono text-zinc-300">
									{
										new Set([
											...variables.map((v) => v.key),
											...(rawEnvText.trim()
												? parseEnvLines(rawEnvText).map((e) => e.key)
												: []),
											...(varKey.trim() ? [varKey.trim()] : []),
										]).size
									}
								</dd>
							</div>
							<div className="flex items-center justify-between px-3 py-2.5">
								<dt className="text-zinc-500">Runtime .env</dt>
								<dd className="text-emerald-300">
									{syncEnvFile ? "Ephemeral 0600" : "Memory only"}
								</dd>
							</div>
						</dl>

						<div className="mt-4 rounded-xl border border-emerald-400/15 bg-emerald-400/[0.04] p-3 text-[11px] leading-relaxed text-zinc-400">
							<span className="flex items-center gap-1.5 font-medium text-emerald-200">
								<ShieldCheck className="size-3.5 text-emerald-300" />
								Privacy & Shred Guarantee
							</span>
							Secrets are injected into memory only, masked in logs, and
							zero-shredded from disk if you delete this service.
						</div>

						{error ? (
							<div className="mt-4">
								<ErrorNote>{error}</ErrorNote>
							</div>
						) : null}

						<Button
							type="submit"
							variant="gradient"
							size="lg"
							busy={busy}
							disabled={!name.trim()}
							className="mt-5 w-full"
						>
							{!busy ? <Rocket className="size-4" /> : null}
							{busy ? "Deploying Private Service…" : "Deploy Service"}
						</Button>
					</div>
				</aside>
			</form>
		</div>
	);
};
