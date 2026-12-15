import { existsSync } from "node:fs";
import { chmod, rename, rm } from "node:fs/promises";
import path from "node:path";
import { HttpError } from "../http";
import { appendSystemLog, getRedactor, isBotDeleting, rotateLog } from "./log";
import { remoteUpgradeBot } from "./remote";
import { startBot, stopBot } from "./runner";
import {
	assertGitUrl,
	botAppDir,
	botRoot,
	cloneRepo,
	detectStartup,
	readBranch,
} from "./source";
import * as store from "./store";
import type { Bot } from "./types";

export type BulkUpgradeResult = {
	total: number;
	upgraded: number;
	failed: { id: string; name: string; error: string }[];
};

export const upgradeBot = async (bot: Bot): Promise<Bot> => {
	if (bot.sourceType !== "git" || !bot.gitUrl) {
		throw new HttpError(400, "Only Git services can be upgraded");
	}
	if (bot.serverId) {
		return remoteUpgradeBot(bot);
	}
	const url = assertGitUrl(bot.gitUrl);
	const { sshKey, token } = await store.getGitCredentials(bot.id);
	const staging = path.join(botRoot(bot.id), `app.next-${Date.now()}`);
	const backup = path.join(botRoot(bot.id), `app.previous-${Date.now()}`);
	const current = botAppDir(bot.id);

	await rotateLog(bot.id);
	appendSystemLog(bot.id, `upgrading from ${url}`);

	let stopped = false;
	try {
		await rm(staging, { recursive: true, force: true });
		await cloneRepo(url, bot.gitBranch ?? undefined, staging, sshKey, 180_000, token);
		const branch = await readBranch(staging);
		const detection = await detectStartup(staging, bot.runtime);

		let entrypoint = bot.entrypoint;
		if (!existsSync(path.join(staging, entrypoint)) && detection.entrypoint) {
			entrypoint = detection.entrypoint;
		}
		const startCommand =
			bot.startCommand ?? detection.startCommand ?? null;

		const wasActive =
			bot.desiredState === "running" ||
			bot.status === "running" ||
			bot.status === "starting";
		if (wasActive) {
			await stopBot(bot.id);
			stopped = true;
		}

		if (existsSync(current)) await rename(current, backup);
		try {
			await rename(staging, current);
			await chmod(current, 0o700).catch(() => {});
		} catch (error) {
			if (existsSync(backup)) {
				await rename(backup, current).catch(() => {});
			}
			throw error;
		}
		await rm(backup, { recursive: true, force: true }).catch(() => {});

		await store.updateBotFromUpgrade(bot.id, {
			gitBranch: bot.gitBranch ? undefined : (branch ?? null),
			entrypoint,
			startCommand,
		});

		const fresh = await store.getBot(bot.id);
		if (!fresh) throw new HttpError(404, "Bot not found");
		appendSystemLog(bot.id, "upgrade complete");
		if (stopped) await startBot(fresh);
		return fresh;
	} catch (error) {
		await rm(staging, { recursive: true, force: true }).catch(() => {});
		if (stopped && !isBotDeleting(bot.id)) {
			const fresh = await store.getBot(bot.id);
			if (fresh) await startBot(fresh);
		}
		const redactor = await getRedactor(bot.id);
		const message = redactor(
			error instanceof Error ? error.message : String(error),
		);
		void appendSystemLog(bot.id, `upgrade failed: ${message}`);
		throw error;
	}
};

export const upgradeAllBots = async (): Promise<BulkUpgradeResult> => {
	const bots = (await store.listBots()).filter(
		(bot) => bot.sourceType === "git" && bot.gitUrl,
	);
	const result: BulkUpgradeResult = {
		total: bots.length,
		upgraded: 0,
		failed: [],
	};
	for (const bot of bots) {
		try {
			await upgradeBot(bot);
			result.upgraded += 1;
		} catch (error) {
			result.failed.push({
				id: bot.id,
				name: bot.name,
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}
	return result;
};
