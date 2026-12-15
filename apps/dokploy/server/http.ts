import type { IncomingMessage, ServerResponse } from "node:http";

export class HttpError extends Error {
	status: number;

	constructor(status: number, message: string) {
		super(message);
		this.status = status;
	}
}

export const sendJson = (res: ServerResponse, status: number, body: unknown) => {
	res.writeHead(status, {
		"content-type": "application/json; charset=utf-8",
		"cache-control": "no-store",
	});
	res.end(JSON.stringify(body));
};

export const readJson = async <T>(
	req: IncomingMessage,
	sizeLimit = 32 * 1024 * 1024,
): Promise<T> => {
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const chunk of req) {
		size += chunk.length;
		if (size > sizeLimit) {
			throw new HttpError(413, "Request body is too large");
		}
		chunks.push(chunk as Buffer);
	}
	if (size === 0) return {} as T;
	try {
		return JSON.parse(Buffer.concat(chunks).toString("utf8")) as T;
	} catch {
		throw new HttpError(400, "Request body must be valid JSON");
	}
};

export const methodNotAllowed = () => new HttpError(405, "Method not allowed");
