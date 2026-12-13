import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		env: {
			WRITES_ENABLED: "true",
		},
		environment: "edge-runtime",
		// The edge runtime has no browser storage. Node 26 otherwise exposes
		// a localStorage getter that warns once per test worker.
		execArgv: process.allowedNodeEnvironmentFlags.has(
			"--no-experimental-webstorage"
		)
			? ["--no-experimental-webstorage"]
			: [],
		include: ["convex/**/*.test.ts"],
		server: { deps: { inline: ["convex-test"] } },
	},
});
