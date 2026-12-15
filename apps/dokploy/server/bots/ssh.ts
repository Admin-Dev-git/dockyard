import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { HttpError } from "../http";
import { shredFile } from "./secrets";

export type SshKeyPair = {
	publicKey: string;
	privateKey: string;
	fingerprint: string;
	comment: string;
};

const KEY_COMMENT = "dockyard-deploy-key";

const runSshKeygen = (keyFile: string) =>
	new Promise<void>((resolve, reject) => {
		const child = spawn(
			"ssh-keygen",
			["-t", "ed25519", "-N", "", "-C", KEY_COMMENT, "-f", keyFile, "-q"],
			{ stdio: ["ignore", "pipe", "pipe"] },
		);
		let output = "";
		child.stderr.on("data", (chunk: Buffer) => {
			output = (output + chunk.toString()).slice(-2000);
		});
		child.on("error", () => {
			reject(
				new HttpError(500, "ssh-keygen is not available on the Dockyard server"),
			);
		});
		child.on("exit", (code) => {
			if (code === 0) {
				resolve();
				return;
			}
			reject(
				new HttpError(
					500,
					`Could not generate an SSH key: ${output.trim() || "ssh-keygen failed"}`,
				),
			);
		});
	});

export const generateSshKeyPair = async (): Promise<SshKeyPair> => {
	const directory = await mkdtemp(path.join(tmpdir(), "dockyard-key-"));
	const keyFile = path.join(directory, "id_ed25519");
	try {
		await runSshKeygen(keyFile);
		const privateKey = `${(await readFile(keyFile, "utf8")).trim()}\n`;
		const publicKey = (await readFile(`${keyFile}.pub`, "utf8")).trim();
		const blob = publicKey.split(/\s+/)[1] ?? "";
		const digest = createHash("sha256")
			.update(Buffer.from(blob, "base64"))
			.digest("base64")
			.replace(/=+$/, "");
		return {
			publicKey,
			privateKey,
			fingerprint: `SHA256:${digest}`,
			comment: KEY_COMMENT,
		};
	} finally {
		await shredFile(keyFile).catch(() => {});
		await rm(directory, { recursive: true, force: true }).catch(() => {});
	}
};
