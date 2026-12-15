export const cx = (...values: (string | false | null | undefined)[]) =>
	values.filter(Boolean).join(" ");

export const formatRelative = (iso: string | null) => {
	if (!iso) return null;
	const date = new Date(iso);
	const diff = Date.now() - date.getTime();
	if (Number.isNaN(diff)) return null;
	const minutes = Math.floor(diff / 60_000);
	if (minutes < 1) return "just now";
	if (minutes < 60) return `${minutes}m ago`;
	const hours = Math.floor(minutes / 60);
	if (hours < 24) return `${hours}h ago`;
	const days = Math.floor(hours / 24);
	if (days < 30) return `${days}d ago`;
	return date.toLocaleDateString();
};

export const formatUptime = (startedAt: string | null) => {
	if (!startedAt) return null;
	const diff = Date.now() - new Date(startedAt).getTime();
	if (!Number.isFinite(diff) || diff < 0) return null;
	const seconds = Math.floor(diff / 1000);
	if (seconds < 60) return `${seconds}s`;
	const minutes = Math.floor(seconds / 60);
	if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
	const hours = Math.floor(minutes / 60);
	return `${hours}h ${minutes % 60}m`;
};

export const formatBytes = (bytes: number) => {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};
