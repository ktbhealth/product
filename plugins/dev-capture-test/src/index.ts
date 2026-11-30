import { definePlugin, type Plugin } from "@physal/framework/kernel";
import * as Effect from "effect/Effect";

import { CaptureTestPage, devCaptureTestBeforeLoad } from "./capture-test-page.tsx";

/**
 * Dev-only spike page: `/capture-test` proves that tab audio
 * (e.g. a WhatsApp Web call) is capturable via getDisplayMedia — a
 * generic `pages` descriptor the host `/$` splat dispatches
 * inside the app shell.
 *
 * Gating is fail-closed and identical to the host route: `beforeLoad`
 * (isomorphic — runs on SSR and client navigations) returns
 * `{ notFound: true }` when `import.meta.env.DEV` is false, and the
 * server-side `guard` re-checks the same compile-time constant before
 * the loader stage so the page can never be reached in production
 * builds. The page carries no loader — `data` is always null.
 */
export const devCaptureTestPagesPlugin = definePlugin({
	id: "dev-capture-test.pages",
	meta: {
		name: "Dev capture test",
		description: "Dev-only spike: proves tab audio is capturable via getDisplayMedia.",
		keywords: ["pages", "ui"],
	},
	pages: [
		{
			id: "dev-capture-test.capture",
			path: "/capture-test",
			context: "app",
			component: CaptureTestPage,
			beforeLoad: devCaptureTestBeforeLoad,
			// `_path` keeps the descriptor's literal type at the Page.guard
			// signature — definePlugin preserves it and tests/hosts call
			// guard(path).
			guard: (_path: string) => Effect.succeed(import.meta.env.DEV),
		},
	],
});

/** Single-concern plugins contributed by this module — the host
 * discovery contract (`discoverPlugins` reads this export). */
export const plugins: readonly Plugin[] = [devCaptureTestPagesPlugin];

// Compile-time dep registry: ids declared here are referenceable in
// requiredDeps/optionalDeps of any plugin that imports this module.
declare module "@physal/framework/kernel" {
	interface PluginRegistry {
		"dev-capture-test.pages": true;
	}
}
