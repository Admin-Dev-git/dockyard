import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { env } from "./env";

const MIME_TYPES: Record<string, string> = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".mjs": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".svg": "image/svg+xml",
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".gif": "image/gif",
	".webp": "image/webp",
	".ico": "image/x-icon",
	".txt": "text/plain; charset=utf-8",
	".woff": "font/woff",
	".woff2": "font/woff2",
	".map": "application/json; charset=utf-8",
};

const sendFile = (
	res: ServerResponse,
	filePath: string,
	cacheControl: string,
) => {
	res.writeHead(200, {
		"content-type":
			MIME_TYPES[path.extname(filePath).toLowerCase()] ??
			"application/octet-stream",
		"cache-control": cacheControl,
	});
	fs.createReadStream(filePath).pipe(res);
};

export const serveClient = (
	req: IncomingMessage,
	res: ServerResponse,
	url: URL,
) => {
	if (req.method !== "GET" && req.method !== "HEAD") {
		res.writeHead(404, { "content-type": "text/plain" });
		res.end("Not found");
		return;
	}

	const clientDir = env.clientDir;
	const pathname = decodeURIComponent(url.pathname);
	const filePath = path.join(clientDir, pathname);

	if (
		pathname !== "/" &&
		filePath.startsWith(clientDir) &&
		fs.existsSync(filePath) &&
		fs.statSync(filePath).isFile()
	) {
		sendFile(
			res,
			filePath,
			pathname.startsWith("/assets/")
				? "public, max-age=31536000, immutable"
				: "public, max-age=0, must-revalidate",
		);
		return;
	}

	const index = path.join(clientDir, "index.html");
	if (fs.existsSync(index)) {
		res.setHeader("content-type", "text/html; charset=utf-8");
		res.setHeader("cache-control", "no-store");
		if (req.method === "HEAD") {
			res.writeHead(200);
			res.end();
			return;
		}
		fs.createReadStream(index).pipe(res);
		return;
	}

	res.writeHead(503, { "content-type": "text/plain; charset=utf-8" });
	res.end("The web interface is not built yet. Run `pnpm build` first.");
};
