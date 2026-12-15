import "./env";
import http from "node:http";
import { handleApi } from "./api";
import { stopAllBots } from "./bots/runner";
import { ensureSchema, sql, waitForDatabase } from "./db";
import { env } from "./env";
import { serveClient } from "./static";

const SECURITY_HEADERS: Record<string, string> = {
	"X-Frame-Options": "DENY",
	"Content-Security-Policy":
		"frame-ancestors 'none'; base-uri 'self'; object-src 'none'",
	"Permissions-Policy": "camera=(), microphone=(), geolocation=()",
	"X-Permitted-Cross-Domain-Policies": "none",
	"Cross-Origin-Opener-Policy": "same-origin",
	"X-Content-Type-Options": "nosniff",
	"Referrer-Policy": "strict-origin-when-cross-origin",
};

const main = async () => {
	if (env.role === "agent") {
		const { startAgentServer } = await import("./agent");
		await startAgentServer();
		return;
	}

	await waitForDatabase();
	await ensureSchema();

	const { resumeBots, sweepOrphanedBotDirs } = await import("./bots/runner");
	await sweepOrphanedBotDirs();
	await resumeBots();

	const { startRemoteSyncLoop } = await import("./bots/remote");
	const stopSync = startRemoteSyncLoop();

	const server = http.createServer(async (req, res) => {
		for (const [key, value] of Object.entries(SECURITY_HEADERS)) {
			res.setHeader(key, value);
		}
		try {
			const url = new URL(req.url ?? "/", "http://localhost");
			if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
				await handleApi(req, res, url);
				return;
			}
			serveClient(req, res, url);
		} catch (error) {
			console.error("[dockyard] request error:", error);
			if (!res.headersSent) {
				res.writeHead(500, { "content-type": "text/plain" });
			}
			res.end("Internal Server Error");
		}
	});

	server.listen(env.port, env.host, () => {
		console.log(`[dockyard] listening on http://${env.host}:${env.port}`);
		console.log(`[dockyard] bot files live in ${env.botsDir}`);
	});

	const shutdown = async () => {
		console.log("[dockyard] shutting down...");
		stopSync();
		server.close();
		await stopAllBots().catch(() => {});
		await sql.end({ timeout: 5 }).catch(() => {});
		process.exit(0);
	};

	process.on("SIGINT", () => void shutdown());
	process.on("SIGTERM", () => void shutdown());
};

main().catch((error) => {
	console.error("[dockyard] failed to start:", error);
	process.exit(1);
});
