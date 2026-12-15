import { spawnSync } from "node:child_process";
import type { Runtime } from "./bots/types";
import { env } from "./env";

export type RuntimeInfo = { available: boolean; version: string | null };

let runtimeCache: { at: number; value: Record<Runtime, RuntimeInfo> } | null =
	null;

const probe = (bin: string, args: string[]): string | null => {
	try {
		const result = spawnSync(bin, args, { encoding: "utf8", timeout: 5000 });
		if (result.status !== 0) return null;
		const text = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();
		return text.split("\n")[0]?.trim() || bin;
	} catch {
		return null;
	}
};

export const detectRuntimes = (): Record<Runtime, RuntimeInfo> => {
	if (runtimeCache && Date.now() - runtimeCache.at < 60_000) {
		return runtimeCache.value;
	}
	const value: Record<Runtime, RuntimeInfo> = {
		python: (() => {
			const version = probe(env.pythonBin, ["--version"]);
			return { available: !!version, version };
		})(),
		go: (() => {
			const version = probe(env.goBin, ["version"]);
			return { available: !!version, version };
		})(),
		node: (() => {
			const version = probe(env.nodeBin, ["--version"]);
			return { available: !!version, version };
		})(),
	};
	runtimeCache = { at: Date.now(), value };
	return value;
};
