import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
	resolve: {
		alias: {
			"cloudflare:workers": fileURLToPath(
				new URL("./src/test/cloudflare-workers.ts", import.meta.url),
			),
			// Node stand-in for the sockets contract — lets platform.ts's
			// `cloudflare:sockets` import resolve under plain-Node vitest.
			"cloudflare:sockets": "@physal/framework/email-smtp/node-connect",
		},
	},
	test: {
		include: ["src/**/*.test.*"],
		environment: "node",
	},
});
