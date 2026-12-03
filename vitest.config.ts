import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		include: ["test/**/*.test.ts"],
		// bun's own runner takes these
		exclude: ["test/bun/**", "node_modules/**"],
		testTimeout: 30_000,
		hookTimeout: 30_000,
	},
});
