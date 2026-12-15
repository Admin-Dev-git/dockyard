import { Bot } from "lucide-react";
import { cx } from "../format";

export const BrandMark = ({ size = "md" }: { size?: "md" | "lg" }) => (
	<span
		className={cx(
			"btn-sheen group relative inline-flex shrink-0 items-center justify-center overflow-hidden bg-gradient-to-br from-violet-500 via-fuchsia-500 to-indigo-400 text-white shadow-lg shadow-fuchsia-500/30 ring-1 ring-white/25 transition-all duration-300 ease-out-expo hover:shadow-xl hover:shadow-fuchsia-500/45 hover:brightness-110",
			size === "lg" ? "size-12 rounded-xl" : "size-8 rounded-lg",
		)}
	>
		<span
			aria-hidden
			className="pointer-events-none absolute inset-0 bg-gradient-to-tr from-white/25 via-transparent to-transparent"
		/>
		<Bot
			className={cx(
				"relative drop-shadow-[0_1px_2px_rgba(0,0,0,0.35)] transition-transform duration-300 ease-out-expo group-hover:-rotate-6 group-hover:scale-110",
				size === "lg" ? "size-6" : "size-4",
			)}
			strokeWidth={2.2}
			aria-hidden
		/>
	</span>
);
