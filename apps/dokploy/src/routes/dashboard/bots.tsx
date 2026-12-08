import { createFileRoute } from "@tanstack/react-router";
import { ShowBots } from "~/components/dashboard/bots/show-bots";

export const Route = createFileRoute("/dashboard/bots")({
	loader: async ({ context }) => {
		await Promise.all([
			context.trpc.settings.isCloud.prefetch(),
			context.trpc.user.get.prefetch(),
		]);
	},
	component: Dashboard,
});

function Dashboard() {
	return <ShowBots />;
}
