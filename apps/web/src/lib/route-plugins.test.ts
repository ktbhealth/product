import { describe, expect, it } from "vitest";

import type { Plugin } from "@physal/framework/kernel";
import type { VirtualRouteNode } from "@tanstack/virtual-file-routes";
import { plugins as serverPlugins } from "@ktb/app-host";

import { rewritePhysalRoutes, routePluginEntries, routePlugins } from "./route-plugins.ts";

/**
 * Drift guard for src/routes.ts composition: the route tree is built from
 * the static imports in route-plugins.ts because jiti (typegen) cannot run
 * @ktb/app-host's import.meta.glob discovery. A plugin that adds `routes`
 * to its manifest but whose package is missing from that list would mount
 * nothing — silently. This test fails loudly instead, keyed on plugin id
 * (pkg stamps are plugins/<dir> names, not package specifiers, and
 * @physal/platform's out-of-glob plugins are unstamped).
 */
describe("route plugin composition", () => {
	const coveredIds = new Set(routePlugins.map((p) => p.id));
	const serverIds = new Set(serverPlugins.map((p) => p.id));

	it("covers every route-bearing plugin in the server registry", () => {
		const missing = serverPlugins
			.filter((p) => (p.routes?.length ?? 0) > 0 && !coveredIds.has(p.id))
			.map((p) => `${p.id} (pkg: ${p.pkg ?? "unstamped"})`);
		expect(
			missing,
			`route-bearing plugins missing from lib/route-plugins.ts — add a static \`plugins\` import + routePluginEntries row for each`,
		).toEqual([]);
	});

	it("only references plugins the server registry knows", () => {
		const unknown = routePlugins.filter((p) => !serverIds.has(p.id)).map((p) => p.id);
		expect(unknown, "routePlugins entries not present in @ktb/app-host serverPlugins").toEqual([]);
	});

	it("has no duplicate plugin ids across entries", () => {
		const seen = new Set<string>();
		const dupes: string[] = [];
		for (const p of routePlugins) {
			if (seen.has(p.id)) dupes.push(p.id);
			seen.add(p.id);
		}
		expect(dupes).toEqual([]);
	});

	it("keeps one entry per imported package", () => {
		const pkgs = routePluginEntries.map((e) => e.pkg);
		expect(new Set(pkgs).size).toBe(pkgs.length);
	});
});

describe("rewritePhysalRoutes", () => {
	const plugin = (routes: readonly VirtualRouteNode[]): Plugin =>
		({ id: "test.routes", routes }) as unknown as Plugin;
	const nodesOf = (p: Plugin | undefined): readonly VirtualRouteNode[] =>
		(p !== undefined && "routes" in p ? p.routes : []) ?? [];

	it("rewrites physical() directories into node_modules for @physal/* entries", () => {
		const [out] = rewritePhysalRoutes({
			pkg: "@physal/framework/theme",
			plugins: [
				plugin([
					{
						type: "physical",
						pathPrefix: "/api",
						directory: "../../../../plugins/theme/src/api-routes",
					},
				]),
			],
		});
		expect(nodesOf(out)[0]).toMatchObject({
			type: "physical",
			directory:
				"../../../../node_modules/@physal/framework/packages/theme/src/api-routes",
		});
	});

	it("maps the legacy auth dir name to auth-plugin", () => {
		const [out] = rewritePhysalRoutes({
			pkg: "@physal/framework/auth-plugin",
			plugins: [
				plugin([
					{
						type: "physical",
						pathPrefix: "/api",
						directory: "../../../../plugins/auth/src/api-routes",
					},
				]),
			],
		});
		expect(nodesOf(out)[0]).toMatchObject({
			directory:
				"../../../../node_modules/@physal/framework/packages/auth-plugin/src/api-routes",
		});
	});

	it("rewrites route() file paths and leaves other node kinds untouched", () => {
		const fileless: VirtualRouteNode = { type: "route", path: "/x" };
		const layout: VirtualRouteNode = {
			type: "layout",
			id: "l",
			file: "../../../../plugins/theme/src/layout.tsx",
		};
		const [out] = rewritePhysalRoutes({
			pkg: "@physal/framework/theme",
			plugins: [
				plugin([
					{
						type: "route",
						path: "/y",
						file: "../../../../plugins/theme/src/routes/x.tsx",
					},
					fileless,
					layout,
				]),
			],
		});
		const nodes = nodesOf(out);
		expect(nodes[0]).toMatchObject({
			type: "route",
			file: "../../../../node_modules/@physal/framework/packages/theme/src/routes/x.tsx",
		});
		expect(nodes[1]).toBe(fileless);
		expect(nodes[2]).toBe(layout);
	});

	it("passes plugins without routes through and skips non-@physal entries", () => {
		const noRoutes = { id: "plain" } as unknown as Plugin;
		const routed = plugin([
			{
				type: "physical",
				pathPrefix: "/api",
				directory: "../../../../plugins/theme/src/api-routes",
			},
		]);
		const physal = rewritePhysalRoutes({ pkg: "@physal/framework/theme", plugins: [noRoutes, routed] });
		expect(physal[0]).toBe(noRoutes);
		expect(nodesOf(physal[1])[0]).toMatchObject({
			directory:
				"../../../../node_modules/@physal/framework/packages/theme/src/api-routes",
		});

		const local = rewritePhysalRoutes({ pkg: "@ktb/patients", plugins: [routed] });
		expect(local[0]).toBe(routed);
		expect(nodesOf(local[0])[0]).toMatchObject({
			directory: "../../../../plugins/theme/src/api-routes",
		});
	});
});
