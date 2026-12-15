import esbuild from "esbuild";

await esbuild.build({
	entryPoints: ["server/index.ts"],
	outfile: "dist-server/server.mjs",
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node20",
	minify: true,
	sourcemap: true,
	banner: {
		js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);',
	},
	tsconfig: "tsconfig.json",
});
