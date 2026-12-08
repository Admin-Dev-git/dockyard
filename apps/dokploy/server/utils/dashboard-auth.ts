import { and, eq } from "drizzle-orm";
import * as bcrypt from "bcrypt";
import { db } from "@dokploy/server/db";
import { account, member, organization, user } from "@dokploy/server/db/schema";
import {
	getWebServerSettings,
	updateWebServerSettings,
} from "@dokploy/server";

// Plain usernames are stored as <name>@dockyard.local because better-auth
// identifies accounts by email.
const LOCAL_DOMAIN = "dockyard.local";

export const dashboardEmailFromUsername = (username: string) => {
	const value = username.trim().toLowerCase();
	return value.includes("@") ? value : `${value}@${LOCAL_DOMAIN}`;
};

/**
 * Makes DASHBOARD_USERNAME / DASHBOARD_PASSWORD the way into the dashboard.
 * Idempotent: runs on every boot, creates the account on a fresh install and
 * keeps its password in sync with .env afterwards.
 */
export const ensureDashboardAccount = async () => {
	const username = process.env.DASHBOARD_USERNAME?.trim();
	const password = process.env.DASHBOARD_PASSWORD ?? "";

	if (!username || !password) return;

	const email = dashboardEmailFromUsername(username);
	const passwordHash = bcrypt.hashSync(password, 10);

	try {
		let existingUser = await db.query.user.findFirst({
			where: eq(user.email, email),
			columns: { id: true },
		});

		if (!existingUser) {
			const [created] = await db
				.insert(user)
				.values({
					email,
					emailVerified: true,
					firstName: username.includes("@")
						? (username.split("@")[0] ?? username)
						: username,
					createdAt: new Date(),
					updatedAt: new Date(),
				})
				.returning({ id: user.id });
			existingUser = created;
			console.log(`[dashboard] Created login account "${username}".`);
		}

		const userId = existingUser?.id;
		if (!userId) return;

		const credential = await db.query.account.findFirst({
			where: and(
				eq(account.userId, userId),
				eq(account.providerId, "credential"),
			),
			columns: { id: true, password: true },
		});

		if (!credential) {
			await db.insert(account).values({
				userId,
				providerId: "credential",
				accountId: userId,
				password: passwordHash,
				createdAt: new Date(),
				updatedAt: new Date(),
			});
		} else if (!bcrypt.compareSync(password, credential.password ?? "")) {
			await db
				.update(account)
				.set({ password: passwordHash, updatedAt: new Date() })
				.where(eq(account.id, credential.id));
			console.log(
				`[dashboard] Password for "${username}" updated from .env.`,
			);
		}

		const membership = await db.query.member.findFirst({
			where: eq(member.userId, userId),
			columns: { id: true, organizationId: true },
		});

		if (!membership) {
			const [createdOrganization] = await db
				.insert(organization)
				.values({
					name: "My Organization",
					ownerId: userId,
					createdAt: new Date(),
				})
				.returning({ id: organization.id });

			await db.insert(member).values({
				userId,
				organizationId: createdOrganization?.id ?? "",
				role: "owner",
				createdAt: new Date(),
				isDefault: true,
			});
		}

		const settings = await getWebServerSettings();
		if (!settings?.instanceOwnerId) {
			await updateWebServerSettings({ instanceOwnerId: userId });
		}
	} catch (error) {
		console.error("[dashboard] Failed to apply DASHBOARD_USERNAME/PASSWORD:", error);
	}
};
