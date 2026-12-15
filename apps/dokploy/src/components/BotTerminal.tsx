import { useEffect, useRef, useState, type FormEvent } from "react";
import { Play, Square, Terminal, Trash2 } from "lucide-react";
import type { Bot } from "../types";
import { Button, IconButton } from "./ui";

const MAX_OUTPUT = 200_000;

export const BotTerminal = ({ bot }: { bot: Bot }) => {
	const [output, setOutput] = useState("");
	const [command, setCommand] = useState("");
	const [running, setRunning] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const controller = useRef<AbortController | null>(null);
	const view = useRef<HTMLPreElement>(null);
	const input = useRef<HTMLInputElement>(null);

	useEffect(
		() => () => {
			controller.current?.abort();
		},
		[],
	);

	useEffect(() => {
		const element = view.current;
		if (element) element.scrollTop = element.scrollHeight;
	}, [output]);

	useEffect(() => {
		input.current?.focus();
	}, []);

	const append = (text: string) =>
		setOutput((previous) => (previous + text).slice(-MAX_OUTPUT));

	const run = async (event: FormEvent) => {
		event.preventDefault();
		const trimmed = command.trim();
		if (!trimmed || running) return;

		const session = new AbortController();
		controller.current = session;
		setRunning(true);
		setError(null);
		setCommand("");

		try {
			const response = await fetch(`/api/bots/${bot.id}/exec`, {
				method: "POST",
				credentials: "same-origin",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ command: trimmed }),
				signal: session.signal,
			});
			if (!response.ok) {
				const text = await response.text();
				let message = `Request failed (${response.status})`;
				try {
					const parsed = JSON.parse(text) as { error?: string };
					if (parsed.error) message = parsed.error;
				} catch {}
				throw new Error(message);
			}
			if (!response.body) {
				throw new Error("This browser cannot stream command output.");
			}
			const reader = response.body.getReader();
			const decoder = new TextDecoder();
			while (true) {
				const { value, done } = await reader.read();
				if (done) break;
				append(decoder.decode(value, { stream: true }));
			}
		} catch (cause) {
			if (cause instanceof DOMException && cause.name === "AbortError") {
				append("\n[dockyard] command aborted\n");
			} else {
				setError(
					cause instanceof Error ? cause.message : "The command could not run",
				);
			}
		} finally {
			if (controller.current === session) controller.current = null;
			setRunning(false);
		}
	};

	const stop = () => controller.current?.abort();

	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<div className="flex h-8 shrink-0 items-center justify-between border-b border-white/[0.04] px-4 text-[10px] text-zinc-600">
				<span className="inline-flex items-center gap-1.5">
					<Terminal className="size-3" /> Command runner
					{running ? (
						<span className="ml-1 inline-flex animate-pulse items-center gap-1 text-violet-300">
							<span className="size-1 rounded-full bg-violet-400" /> running
						</span>
					) : null}
				</span>
				<span className="font-mono">app/</span>
			</div>
			<pre
				ref={view}
				className="min-h-0 flex-1 overflow-auto bg-[#080809] p-4 font-mono text-[11.5px] leading-[1.7] whitespace-pre-wrap break-words text-zinc-400"
			>
				{output ||
					`Run a command in this service's directory.
Environment variables from the service are available.
Output streams here live; commands stop after 5 minutes.`}
			</pre>
			{error ? (
				<p className="shrink-0 animate-slide-down border-t border-rose-500/15 bg-rose-500/[0.07] px-4 py-2 text-[11px] text-rose-300">
					{error}
				</p>
			) : null}
			<form
				onSubmit={run}
				className="flex shrink-0 items-center gap-2 border-t border-white/[0.06] bg-white/[0.01] p-3"
			>
				<span
					className={
						running
							? "animate-pulse font-mono text-xs text-violet-300"
							: "font-mono text-xs text-zinc-500 transition-colors"
					}
				>
					$
				</span>
				<input
					ref={input}
					value={command}
					onChange={(event) => setCommand(event.target.value)}
					placeholder="ls -la"
					autoComplete="off"
					spellCheck={false}
					disabled={running}
					className="h-8 min-w-0 flex-1 rounded-lg border border-white/[0.08] bg-black/40 px-2.5 font-mono text-[12px] text-zinc-100 shadow-[inset_0_1px_0_rgba(255,255,255,0.04)] placeholder:text-zinc-600 transition-all duration-200 ease-out-expo hover:border-white/[0.16] focus:border-violet-400/60 focus:ring-4 focus:ring-violet-400/10 focus:outline-none disabled:opacity-50"
				/>
				{running ? (
					<Button type="button" variant="danger" onClick={stop}>
						<Square className="size-3" /> Stop
					</Button>
				) : (
					<Button type="submit" disabled={!command.trim()}>
						<Play className="size-3 transition-transform duration-200 group-hover/btn:scale-125" />{" "}
						Run
					</Button>
				)}
				<IconButton
					label="Clear output"
					type="button"
					disabled={running || !output}
					onClick={() => setOutput("")}
				>
					<Trash2 className="size-3.5" />
				</IconButton>
			</form>
		</div>
	);
};
