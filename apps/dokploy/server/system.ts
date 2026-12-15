import { existsSync, statfsSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export type NodeResources = {
	osInfo: string;
	cpus: number;
	ramTotalBytes: number;
	ramFreeBytes: number;
	diskTotalBytes: number | null;
	diskFreeBytes: number | null;
};

const resolveStatTarget = (preferredPath: string): string => {
	let current = path.resolve(preferredPath);
	while (current && !existsSync(current)) {
		const parent = path.dirname(current);
		if (parent === current) break;
		current = parent;
	}
	return existsSync(current) ? current : "/";
};

const formatGb = (bytes: number) =>
	(bytes / (1024 * 1024 * 1024)).toFixed(1);

export const getNodeResources = (storagePath: string): NodeResources => {
	const cpus = Math.max(1, os.cpus().length);
	const ramTotalBytes = os.totalmem();
	const ramFreeBytes = os.freemem();

	let diskTotalBytes: number | null = null;
	let diskFreeBytes: number | null = null;
	try {
		const stats = statfsSync(resolveStatTarget(storagePath));
		const blockSize = Number(stats.bsize) || 0;
		const blocks = Number(stats.blocks) || 0;
		const bavail = Number(stats.bavail) || 0;
		if (blockSize > 0 && blocks > 0) {
			diskTotalBytes = blockSize * blocks;
			diskFreeBytes = blockSize * bavail;
		}
	} catch {
		// statfs unavailable on this platform/filesystem
	}

	const diskSummary =
		diskFreeBytes !== null && diskTotalBytes !== null
			? ` · ${formatGb(diskFreeBytes)}/${formatGb(diskTotalBytes)} GB disk free`
			: "";

	return {
		osInfo: `${os.platform()} ${os.arch()} · ${cpus} vCPU · ${formatGb(ramTotalBytes)} GB RAM${diskSummary}`,
		cpus,
		ramTotalBytes,
		ramFreeBytes,
		diskTotalBytes,
		diskFreeBytes,
	};
};
