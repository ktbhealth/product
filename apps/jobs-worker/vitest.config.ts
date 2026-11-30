import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		include: ["src/**/*.test.*"],
		environment: "node",
		// The orchestration suite's first runner() build pulls the whole
		// ambient pack-port graph (ai-provider services → eval adapters)
		// — import/transform-bound, so the default 5s is tight under
		// parallel-project load.
		testTimeout: 15_000,
	},
});
