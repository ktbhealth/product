import { collectClientPlugins, makeClientRegistry } from "@physal/framework/app-host/client";
import type { Plugin } from "@physal/framework/kernel";
import { plugins as platformClientPlugins } from "@physal/framework/platform/client";

import { PHYSAL_CLIENT_PKGS } from "./physal-client-pkgs.ts";

/**
 * Migrated physal client manifests. `@physal/framework`'s exports map only
 * exposes a handful of `/client` subpaths, so the remaining manifests are
 * globbed straight out of the installed package (`packages/<pkg>/src/
 * client.ts` under node_modules — the same files physal's own harness
 * discovers). The set is filtered to `physal.config.ts`'s `plugins`
 * list (PHYSAL_CLIENT_PKGS — parity asserted in client.test.ts) so the
 * client registry mirrors the server registry exactly (auth-better/
 * observability ship client.ts files but are not composed plugins
 * here; platform is host infra wired explicitly below).
 *
 * Module keys are rewritten to `physal/plugins/<pkg>/src/client.ts` so
 * `discoverPlugins` stamps `pkg` exactly like the server-side
 * `physal/plugins/<pkg>/src/index.ts` keys in ./index.ts — the
 * package-granular enable gate then treats server and client entries
 * as the same deployable unit.
 *
 * Registry construction itself is delegated to
 * `@physal/framework/app-host/client` (`collectClientPlugins` +
 * `makeClientRegistry`) — discovery is the consumer's job, ordering
 * and collection derivation are physal's.
 */

const physalClientModules: Record<string, unknown> = (() => {
	const byPkg = new Map(
		Object.entries(
			import.meta.glob("../../../node_modules/@physal/framework/packages/*/src/client.ts", {
				eager: true,
			}),
		).map(([path, mod]) => {
			// v8 ignore next -- glob paths always match the packages/<pkg>/src/client.ts shape
			const pkg = /\/packages\/([^/]+)\/src\/client\.ts$/.exec(path)?.[1] ?? "";
			return [pkg, mod] as const;
		}),
	);
	// Iterate PHYSAL_CLIENT_PKGS (legacy dir name → package dir name) so
	// module order matches physal-plugins.ts exactly — orderPlugins
	// breaks topo ties by input order.
	return Object.fromEntries(
		[...PHYSAL_CLIENT_PKGS].flatMap(([legacy, pkg]) => {
			const mod = byPkg.get(pkg);
			// v8 ignore next -- every configured plugin ships a client.ts; the empty arm guards a manifest that drops one
			return mod === undefined ? [] : [[`physal/plugins/${legacy}/src/client.ts`, mod] as const];
		}),
	);
})();

/**
 * Client-safe plugin registry: every module under plugins/<name>/src/client.ts
 * exporting `plugins` is registered, topo-sorted by
 * `requiredDeps`/`optionalDeps` — the same discovery convention as the
 * server registry in ./index.ts, but each client manifest carries only
 * what the browser bundle may see (nav/panel/landing contributions; no
 * tables, services, Layers, CQRS groups or page loader/guard Effects).
 * import.meta.glob is a build-time transform — Vite emits static imports.
 *
 * @physal/platform's client manifest (@physal/platform/client) is registered
 * explicitly alongside the plugins/* glob — packages/platform lives below
 * the plugin system but still contributes registry entries.
 */
export const plugins: readonly Plugin[] = collectClientPlugins({
	// Same glob as ./index.ts — eval packs included; their
	// client.ts mirrors are bare-id markers since eval.*
	// contributions have no browser consumer.
	...import.meta.glob("../../../plugins/*/src/client.ts", { eager: true }),
	...physalClientModules,
	"@physal/platform/client": { plugins: platformClientPlugins },
});

// Registry-derived collections: pure helpers over the
// plugin list, delegated to @physal/framework/app-host/client. The page
// maps are computed once here — the registry is static.
export const { pages, appPages, portalPages, portalInstances, dispatchTarget, boundaryEntries } =
	makeClientRegistry(plugins);

// Registry-derived helpers: pure functions over a plugin list,
// re-exported so apps consume one client entry.
export * from "@physal/framework/app-host/client";
