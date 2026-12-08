import { Link } from "@tanstack/react-router";
import { BotIcon, Loader2, RocketIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "~/components/ui/card";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Textarea } from "~/components/ui/textarea";
import { api } from "~/utils/api";

const statusVariant = (status: string) => {
	switch (status) {
		case "done":
			return "default" as const;
		case "error":
			return "destructive" as const;
		default:
			return "secondary" as const;
	}
};

export const ShowBots = () => {
	const utils = api.useUtils();
	const { data: bots, isLoading } = api.application.listBots.useQuery();
	const { mutateAsync, isPending } = api.application.deployDockerImage.useMutation();

	const [name, setName] = useState("");
	const [dockerImage, setDockerImage] = useState("");
	const [env, setEnv] = useState("");
	const [publishPort, setPublishPort] = useState("");
	const [containerPort, setContainerPort] = useState("");

	const onSubmit = async (event: React.FormEvent) => {
		event.preventDefault();
		const published = publishPort ? Number(publishPort) : undefined;
		const target = containerPort ? Number(containerPort) : undefined;

		if (published && (Number.isNaN(published) || published < 1 || published > 65535)) {
			toast.error("Published port must be between 1 and 65535");
			return;
		}
		if (target && (Number.isNaN(target) || target < 1 || target > 65535)) {
			toast.error("Container port must be between 1 and 65535");
			return;
		}

		await mutateAsync({
			name,
			dockerImage,
			env: env.trim() ? env : undefined,
			publishPort: published,
			containerPort: target,
		})
			.then(async () => {
				toast.success(`Bot "${name}" is deploying`);
				setName("");
				setDockerImage("");
				setEnv("");
				setPublishPort("");
				setContainerPort("");
				await utils.application.listBots.invalidate();
			})
			.catch((error) => {
				toast.error(
					error instanceof Error ? error.message : "Could not deploy the bot",
				);
			});
	};

	return (
		<div className="flex w-full flex-col gap-6 p-6">
			<div className="flex items-center gap-3">
				<BotIcon className="size-8 text-primary" />
				<div>
					<h1 className="text-2xl font-semibold tracking-tight">Bots</h1>
					<p className="text-sm text-muted-foreground">
						Run any Docker image as a bot. Deploys land in the{" "}
						<code>Bots</code> project.
					</p>
				</div>
			</div>

			<Card>
				<CardHeader>
					<CardTitle>Run a Docker image</CardTitle>
					<CardDescription>
						Paste an image name (for example{" "}
						<code>ghcr.io/you/my-bot:latest</code>) and start it.
					</CardDescription>
				</CardHeader>
				<CardContent>
					<form onSubmit={onSubmit} className="flex flex-col gap-4">
						<div className="grid gap-2">
							<Label htmlFor="bot-name">Bot name</Label>
							<Input
								id="bot-name"
								placeholder="my-telegram-bot"
								value={name}
								onChange={(event) => setName(event.target.value)}
								required
								maxLength={80}
							/>
						</div>

						<div className="grid gap-2">
							<Label htmlFor="bot-image">Docker image</Label>
							<Input
								id="bot-image"
								placeholder="ghcr.io/you/my-bot:latest"
								value={dockerImage}
								onChange={(event) => setDockerImage(event.target.value)}
								required
							/>
						</div>

						<div className="grid gap-2">
							<Label htmlFor="bot-env">Environment variables (optional)</Label>
							<Textarea
								id="bot-env"
								placeholder={"BOT_TOKEN=123:abc\nLOG_LEVEL=info"}
								value={env}
								onChange={(event) => setEnv(event.target.value)}
								rows={4}
								className="font-mono text-sm"
							/>
							<p className="text-xs text-muted-foreground">
								One KEY=VALUE per line.
							</p>
						</div>

						<div className="grid gap-4 sm:grid-cols-2">
							<div className="grid gap-2">
								<Label htmlFor="bot-publish-port">
									Published port (optional)
								</Label>
								<Input
									id="bot-publish-port"
									type="number"
									placeholder="8080"
									value={publishPort}
									onChange={(event) => setPublishPort(event.target.value)}
								/>
							</div>
							<div className="grid gap-2">
								<Label htmlFor="bot-container-port">
									Container port (optional)
								</Label>
								<Input
									id="bot-container-port"
									type="number"
									placeholder="3000"
									value={containerPort}
									onChange={(event) => setContainerPort(event.target.value)}
								/>
							</div>
						</div>

						<div className="flex justify-end">
							<Button type="submit" isLoading={isPending}>
								{isPending ? (
									"Deploying..."
								) : (
									<>
										<RocketIcon className="mr-2 size-4" />
										Deploy bot
									</>
								)}
							</Button>
						</div>
					</form>
				</CardContent>
			</Card>

			<Card>
				<CardHeader>
					<CardTitle>Your bots</CardTitle>
					<CardDescription>
						Everything deployed from this screen.
					</CardDescription>
				</CardHeader>
				<CardContent className="flex flex-col gap-2">
					{isLoading && (
						<div className="flex items-center gap-2 text-sm text-muted-foreground">
							<Loader2 className="size-4 animate-spin" />
							Loading bots...
						</div>
					)}
					{!isLoading && (!bots || bots.length === 0) && (
						<p className="text-sm text-muted-foreground">
							No bots yet. Add one above.
						</p>
					)}
					{bots?.map((bot) => (
						<Link
							key={bot.applicationId}
							to="/dashboard/project/$projectId/environment/$environmentId/services/application/$applicationId"
							params={{
								projectId: bot.projectId,
								environmentId: bot.environmentId,
								applicationId: bot.applicationId,
							}}
							className="flex items-center justify-between rounded-lg border p-3 transition-colors hover:bg-muted/50"
						>
							<div className="min-w-0">
								<p className="truncate font-medium">{bot.name}</p>
								<p className="truncate text-xs text-muted-foreground">
									{bot.dockerImage || "no image"}
								</p>
							</div>
							<Badge variant={statusVariant(bot.applicationStatus ?? "idle")}>
								{bot.applicationStatus ?? "idle"}
							</Badge>
						</Link>
					))}
				</CardContent>
			</Card>
		</div>
	);
};
