import {
	existsSync,
	readdirSync,
	readFileSync,
	readlinkSync,
} from "node:fs";
import path from "node:path";

const trackedPgids = new Map<string, Set<number>>();

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export const trackBotPgid = (botId: string, pid: number | undefined) => {
	if (!pid || pid <= 1) return;
	let set = trackedPgids.get(botId);
	if (!set) {
		set = new Set();
		trackedPgids.set(botId, set);
	}
	set.add(pid);
};

const safeKillGroupOrPid = (pid: number, signal: NodeJS.Signals) => {
	try {
		process.kill(-pid, signal);
	} catch {
		// ignore if group already gone
	}
	try {
		process.kill(pid, signal);
	} catch {
		// ignore if pid already exited
	}
};

const pathMatchesRoot = (candidate: string, root: string) =>
	candidate === root || candidate.startsWith(`${root}${path.sep}`);

const readParentPid = (pidStr: string): number | null => {
	try {
		const stat = readFileSync(`/proc/${pidStr}/stat`, "utf8");
		const closeParen = stat.lastIndexOf(")");
		if (closeParen === -1) return null;
		const rest = stat.slice(closeParen + 2).trim().split(/\s+/);
		// rest[0] is state, rest[1] is ppid
		const ppid = Number.parseInt(rest[1] ?? "", 10);
		return Number.isFinite(ppid) ? ppid : null;
	} catch {
		return null;
	}
};

/**
 * Scans Linux /proc for any running foreground/background/daemonized processes
 * tied to a bot (by cwd, HOME, DOCKYARD_SERVICE_ID, cmdline, or descendant PPID tree).
 */
export const findBotProcesses = (
	botRootDir: string,
	botId?: string,
): number[] => {
	if (!existsSync("/proc")) return [];
	const root = path.resolve(botRootDir);
	const homeMarker = `HOME=${root}`;
	const serviceMarker = botId ? `DOCKYARD_SERVICE_ID=${botId}` : null;
	const matched = new Set<number>();
	const childrenByParent = new Map<number, number[]>();

	let entries: string[];
	try {
		entries = readdirSync("/proc");
	} catch {
		return [];
	}

	for (const entry of entries) {
		if (!/^\d+$/.test(entry)) continue;
		const pid = Number.parseInt(entry, 10);
		if (!Number.isFinite(pid) || pid <= 1 || pid === process.pid) continue;

		const ppid = readParentPid(entry);
		if (ppid && ppid > 1) {
			let list = childrenByParent.get(ppid);
			if (!list) {
				list = [];
				childrenByParent.set(ppid, list);
			}
			list.push(pid);
		}

		try {
			const rawCwd = readlinkSync(`/proc/${entry}/cwd`);
			const cleanCwd = rawCwd.replace(/ \(deleted\)$/, "");
			if (pathMatchesRoot(cleanCwd, root)) {
				matched.add(pid);
				continue;
			}
		} catch {
			// ignore exited or unreadable process
		}

		try {
			const envRaw = readFileSync(`/proc/${entry}/environ`, "utf8");
			const vars = envRaw.split("\0");
			if (
				vars.includes(homeMarker) ||
				(serviceMarker !== null && vars.includes(serviceMarker))
			) {
				matched.add(pid);
				continue;
			}
		} catch {
			// ignore exited or unreadable process
		}

		try {
			const cmdRaw = readFileSync(`/proc/${entry}/cmdline`, "utf8");
			if (cmdRaw.includes(root)) {
				matched.add(pid);
			}
		} catch {
			// ignore exited or unreadable process
		}
	}

	// Include any descendant children spawned by matched wrapper/daemon processes
	const queue = [...matched];
	while (queue.length > 0) {
		const parent = queue.shift() as number;
		for (const childPid of childrenByParent.get(parent) ?? []) {
			if (!matched.has(childPid) && childPid !== process.pid) {
				matched.add(childPid);
				queue.push(childPid);
			}
		}
	}

	return [...matched];
};

export const sumProcessMemoryBytes = (pids: number[]): number | null => {
	let total = 0;
	let any = false;
	for (const pid of pids) {
		try {
			const statm = readFileSync(`/proc/${pid}/statm`, "utf8")
				.trim()
				.split(/\s+/);
			const rssPages = Number.parseInt(statm[1] ?? "", 10);
			if (Number.isFinite(rssPages) && rssPages > 0) {
				total += rssPages * 4096;
				any = true;
			}
		} catch {
			// ignore exited process
		}
	}
	return any ? total : null;
};

/**
 * Terminates all tracked process groups and any orphaned/daemonized child
 * processes belonging to a bot (even after a wrapper script like start.sh exits).
 */
export const killBotProcesses = async (
	botRootDir: string,
	botId?: string,
): Promise<number> => {
	const pgids = botId ? [...(trackedPgids.get(botId) ?? [])] : [];
	const initialPids = findBotProcesses(botRootDir, botId);
	if (pgids.length === 0 && initialPids.length === 0) {
		if (botId) trackedPgids.delete(botId);
		return 0;
	}

	const killedSet = new Set<number>(initialPids);

	for (const pgid of pgids) safeKillGroupOrPid(pgid, "SIGTERM");
	for (const pid of initialPids) {
		try {
			process.kill(pid, "SIGTERM");
		} catch {}
	}

	for (let i = 0; i < 6; i++) {
		await sleep(250);
		if (findBotProcesses(botRootDir, botId).length === 0) break;
	}

	const remaining = findBotProcesses(botRootDir, botId);
	for (const pid of remaining) killedSet.add(pid);
	for (const pgid of pgids) safeKillGroupOrPid(pgid, "SIGKILL");
	for (const pid of remaining) {
		try {
			process.kill(pid, "SIGKILL");
		} catch {}
	}

	if (botId) trackedPgids.delete(botId);
	return killedSet.size;
};
