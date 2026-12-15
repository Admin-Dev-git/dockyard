import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { api } from "./api";
import type { SessionInfo } from "./types";
import { BrandMark } from "./components/Brand";
import { Dashboard } from "./components/Dashboard";
import { Login } from "./components/Login";
import { Button, Card } from "./components/ui";

export const App = () => {
	const [info, setInfo] = useState<SessionInfo | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [attempt, setAttempt] = useState(0);

	useEffect(() => {
		let cancelled = false;
		setError(null);
		api
			.session()
			.then((session) => {
				if (!cancelled) {
					setInfo(session);
					document.title = session.appName;
				}
			})
			.catch(() => {
				if (!cancelled) setError("Cannot reach the Dockyard server.");
			});
		return () => {
			cancelled = true;
		};
	}, [attempt]);

	if (error) {
		return (
			<div className="rail-grid flex min-h-screen items-center justify-center px-4">
				<Card className="flex max-w-sm flex-col items-center gap-3 p-8 text-center">
					<BrandMark />
					<p className="text-[12.5px] text-zinc-400">{error}</p>
					<Button variant="secondary" onClick={() => setAttempt((n) => n + 1)}>
						Try again
					</Button>
				</Card>
			</div>
		);
	}

	if (!info) {
		return (
			<div className="rail-grid flex min-h-screen flex-col items-center justify-center gap-5">
				<div className="animate-fade-up">
					<div className="animate-float">
						<BrandMark size="lg" />
					</div>
				</div>
				<div className="flex animate-pulse items-center gap-2 text-[11.5px] tracking-wide text-zinc-500">
					<Loader2 className="size-3.5 animate-spin text-violet-400" />
					Loading Dockyard
				</div>
			</div>
		);
	}

	if (!info.authenticated) {
		return (
			<Login
				appName={info.appName}
				appDescription={info.appDescription}
				version={info.version}
				onLogin={(result) => {
					setInfo({ ...info, ...result, authenticated: true });
				}}
			/>
		);
	}

	return (
		<Dashboard
			info={info}
			onLogout={() =>
				setInfo({ ...info, authenticated: false, username: null })
			}
			onSessionExpired={() =>
				setInfo({ ...info, authenticated: false, username: null })
			}
		/>
	);
};
