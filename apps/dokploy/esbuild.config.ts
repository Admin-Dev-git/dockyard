import esbuild from "esbuild";

const common = {
	bundle: true,
	platform: "node" as const,
	format: "esm" as const,
	target: "node20",
	minify: true,
	sourcemap: true,
	banner: {
		js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);',
	},
	tsconfig: "tsconfig.json",
};

await Promise.all([
	esbuild.build({
		...common,
		entryPoints: ["server/index.ts"],
		outfile: "dist-server/server.mjs",
	}),
	esbuild.build({
		...common,
		entryPoints: ["server/agent.ts"],
		outfile: "dist-server/agent.mjs",
	}),
]);
