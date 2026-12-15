import { spawn } from "node:child_process";

const children = [
	spawn("pnpm", ["exec", "vite"], { stdio: "inherit", shell: process.platform === "win32" }),
	spawn("pnpm", ["exec", "tsx", "watch", "server/index.ts"], {
		stdio: "inherit",
		shell: process.platform === "win32",
		env: { ...process.env, NODE_ENV: "development", PORT: process.env.PORT ?? "3000" },
	}),
];

const shutdown = () => {
	for (const child of children) child.kill("SIGTERM");
	process.exit(0);
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

for (const child of children) {
	child.on("exit", (code) => {
		if (code !== 0) shutdown();
	});
}
