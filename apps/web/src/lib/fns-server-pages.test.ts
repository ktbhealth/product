import { describe, expect, it, vi } from "vitest";

import { reactStartMock, reactStartServerMock } from "@physal/framework/server-fns/testing";

// serverPageMap (fns.ts) merges every server plugin's panel.pages/pages
// first-wins by path. The real registry has no duplicate page paths, so
// this file mocks #/lib/platform.ts with two plugins claiming the same
// console page path and asserts the first contributor's loader wins.

vi.mock("@tanstack/react-start/server", () => reactStartServerMock());
vi.mock("@tanstack/react-start", () => reactStartMock());

const user = { id: "u1", email: "a@x.com", name: "A" };
vi.mock("#/lib/auth.ts", () => ({
	getSessionUser: async () => user,
	ensureSessionUser: async () => user,
}));

vi.mock("#/lib/platform.ts", async () => {
	const Effect = await import("effect/Effect");
	const kernel = await import("@physal/framework/kernel");
	const { PluginStates } = await import("@physal/framework/platform/plugin-states");
	const states = {
		isEnabled: () => Effect.succeed(true),
		// runPageMiddleware gates plugin-contributed stages on this set
		// (per-id for pkg-less plugins) — every fixture plugin is on.
		enabledIds: () =>
			Effect.succeed(new Set(["first.routes", "second.routes", "redir.middleware"])),
		config: () => Effect.succeed(undefined),
		setEnabled: () => Effect.void,
		setConfig: () => Effect.void,
		entries: () => Effect.succeed([]),
	};
	const runEffect = (effect: any) =>
		Effect.runPromise(effect.pipe(Effect.provideService(PluginStates, states as never)));
	const dupPath = "/platform/dup-page";
	const page = (id: string, data: string) =>
		({
			id,
			path: dupPath,
			loader: () => Effect.succeed(data),
		}) as never;
	return {
		run: (effect: any) => runEffect(effect),
		runAs: (_user: unknown, effect: any) => runEffect(effect),
		// Two server plugins claim the same page path — topo order wins.
		// The portals entry lets the audience gate resolve the
		// "platform" instance for /platform/* paths.
		serverPlugins: [
			{
				id: "first.routes",
				portals: [{ id: "platform", basePath: "/platform", label: "Platform" }],
				panel: { pages: [page("first.page", "first")] },
			},
			{ id: "second.routes", panel: { pages: [page("second.page", "second")] } },
			// a plugin-contributed middleware stage scoped to the
			// redirect probe path — proves pageData surfaces redirect
			// verdicts. Scoped tight so the dup-path test stays unaffected.
			{
				id: "redir.middleware",
				middleware: [
					{
						id: "test.redirect",
						order: 5,
						scope: { path: "/platform/redirect-me" },
						handler: () => Effect.succeed(kernel.middlewareRedirect("/login")),
					},
				],
			},
		] as never,
	};
});

import type { PanelPage } from "@physal/framework/kernel";
import { portalPages } from "./registry.ts";
import { portalPageDataFn } from "./fns.ts";

describe("serverPageMap duplicate paths", () => {
	it("keeps the first server plugin's page when two claim one path", async () => {
		const path = "/platform/dup-page";
		const pages = portalPages as unknown as Map<
			string,
			{ page: PanelPage; pluginId: string; context?: string }
		>;
		pages.set(path, {
			page: { id: "test.dup", path, component: () => null } as PanelPage,
			pluginId: "platform.routes",
		});
		try {
			// The client-registry entry has no loader — the merged server
			// page supplies it, and the FIRST contributor wins the dup.
			expect(await portalPageDataFn({ data: path })).toEqual({
				status: "ok",
				data: "first",
			});
		} finally {
			pages.delete(path);
		}
	});

	it("surfaces a plugin middleware redirect verdict from pageData", async () => {
		const path = "/platform/redirect-me";
		const pages = portalPages as unknown as Map<
			string,
			{ page: PanelPage; pluginId: string; context?: string }
		>;
		pages.set(path, {
			page: { id: "test.redir", path, component: () => null } as PanelPage,
			pluginId: "platform.routes",
		});
		try {
			// The scoped plugin stage (order 5) runs before the built-ins
			// and short-circuits the chain with a redirect verdict.
			expect(await portalPageDataFn({ data: path })).toEqual({
				status: "redirect",
				to: "/login",
			});
		} finally {
			pages.delete(path);
		}
	});
});
