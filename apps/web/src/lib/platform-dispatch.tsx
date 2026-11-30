import { createElement } from "react";
import { getRouteApi, notFound, redirect } from "@tanstack/react-router";

import { themeScopeFn } from "@physal/framework/theme/fns";
import type { ResolvedTheme } from "@physal/framework/theme/types";

import {
	consoleDeniedFn,
	platformAdminFn,
	pluginStatesFn,
	portalAudiencesFn,
	portalPageDataFn,
} from "#/lib/fns.ts";
import { requireSession } from "#/lib/guard.ts";
import { PortalChrome } from "#/lib/portal-chrome.tsx";
import {
	loadPlatformFeeds,
	PLATFORM_SHELL_BINDINGS,
	wrapPlatformShell,
	type PlatformFeedBag,
} from "#/lib/platform-feeds.tsx";
import {
	enabledIdSet,
	entryEnabled,
	findPage,
	findPortalInstance,
	KNOWN_CHROME_REGIONS,
	portalInstances,
	portalPages,
	warnUnknownChromeRegions,
} from "#/lib/registry.ts";
import { plugins } from "#/plugins.ts";

const rootApi = getRouteApi("__root__");

// /platform console dispatch: the platform admin console is
// the default portal instance. The gate is server-side — non-admins
// get a hard 404, never just hidden nav. Header widgets, dashboard
// feeds and sidebar chrome behave the same.
const platformEntry = findPortalInstance(portalInstances, "platform");
const platformInstance = platformEntry?.instance ?? {
	id: "platform",
	basePath: "/platform",
	label: "Platform",
};

// Sidebar IA order: the technical layering (console → identity →
// domain data → storage → intelligence → evaluation →
// presentation → runtime → assurance). Plugin topo order is dep-driven, not
// IA-driven, so the console pins the sequence by destination; items
// a plugin contributes that aren't listed keep their topo order at
// the end.
const PLATFORM_SIDEBAR_ORDER: readonly string[] = [
	"/platform",
	"/platform/users",
	"/platform/groups",
	"/platform/roles",
	"/platform/tenants",
	"/platform/ai/credentials",
	"/platform/patients",
	"/platform/consultations",
	"/platform/document-store",
	"/platform/kv",
	"/platform/ai/models",
	"/platform/ai/prompts",
	"/platform/ai/endpoints",
	"/platform/ai/agents",
	"/platform/pipelines",
	"/platform/eval/personas",
	"/platform/eval/instances",
	"/platform/eval",
	"/platform/pages",
	"/platform/theme",
	"/platform/i18n",
	"/platform/wizards",
	"/platform/plugins",
	"/platform/middleware",
	"/platform/jobs",
	"/platform/cron",
	"/platform/pubsub",
	"/platform/ai/machines",
	"/platform/audit",
];
const sidebarRank = new Map(PLATFORM_SIDEBAR_ORDER.map((to, index) => [to, index]));

const orderPlatformSidebar = <T extends { readonly to: string }>(items: readonly T[]): T[] =>
	[...items].sort(
		(a, b) =>
			(sidebarRank.get(a.to) ?? Number.MAX_SAFE_INTEGER) -
			(sidebarRank.get(b.to) ?? Number.MAX_SAFE_INTEGER),
	);

// This shell declares the portal.* chrome regions;
// plugins fill them via `chrome` contributions. The dev warning uses
// the union of all shell regions so app.* contributions aren't false
// positives.
if (import.meta.env.DEV) warnUnknownChromeRegions(plugins, KNOWN_CHROME_REGIONS);

export const platformBeforeLoad = async () => {
	await requireSession("/login/doctor");
	if (!(await platformAdminFn())) throw notFound();
};

export const platformLoader = async ({ params }: { params: { _splat?: string } }) => {
	const path = `/${params._splat ?? ""}`;
	// findPage: exact descriptors win; "/*" wildcards (DB-backed
	// pages) resolve by longest matching base.
	const pageEntry = findPage(portalPages, path);
	if (pageEntry === undefined) throw notFound();
	// Enablement resolves BEFORE the page-data server fn is invoked:
	// the side-effect-free reads (states/audiences/theme/denied list)
	// race, the package gate runs, and only a live entry reaches
	// portalPageDataFn — the same ordering the server-side pageData
	// middleware stages enforce, so a disabled plugin's loader work
	// never starts.
	const [pluginStates, audiences, theme, deniedPaths] = await Promise.all([
		pluginStatesFn(),
		portalAudiencesFn(),
		// Instance → tenant → platform fallback.
		themeScopeFn({ data: { scope: "portal-instance", id: "platform" } }),
		consoleDeniedFn(),
	]);
	const enabled = enabledIdSet(pluginStates);
	// Package-granular gates: the page's package must be live —
	// same contract as the server-side pageData/CQRS gates.
	if (!entryEnabled(plugins, enabled, pageEntry)) throw notFound();
	const pageResult = await portalPageDataFn({ data: path });
	if (pageResult.status === "notfound") throw notFound();
	// Middleware `redirect` verdicts surface as router redirects.
	if (pageResult.status === "redirect") throw redirect({ href: pageResult.to });
	// Dashboard feeds: each spec in platform-feeds.tsx declares its
	// package gates; disabled packages resolve to their empty value
	// without the CQRS/service call.
	const feeds = await loadPlatformFeeds(plugins, pluginStates);
	return {
		path,
		pageData: pageResult.data,
		...feeds,
		audiences,
		theme,
		deniedPaths,
		pluginStates,
	};
};

export interface PlatformLoaderData extends PlatformFeedBag {
	path: string;
	pageData: unknown;
	audiences: readonly string[];
	theme: ResolvedTheme | null;
	deniedPaths: readonly string[];
	pluginStates: { enabled: readonly string[] };
}

export function PlatformShell({ loaderData }: { loaderData: PlatformLoaderData }) {
	const { user, pluginStates, i18n } = rootApi.useLoaderData();
	const { path, pageData, audiences, theme, deniedPaths, ...feeds } = loaderData;
	const locale = i18n?.locale ?? "en";
	const pageEntry = findPage(portalPages, path);
	const page =
		pageEntry === undefined
			? null
			: createElement(pageEntry.page.component, {
					data: pageData,
					// ctx.plugins is the FULL discovered registry — the
					// /platform/plugins manager needs disabled plugins too.
					ctx: { plugins, locale, user, i18n, pluginStates },
				});
	const shell = (
		<PortalChrome
			instance={platformInstance}
			pluginStates={pluginStates}
			audiences={audiences}
			theme={theme}
			deniedPaths={deniedPaths}
			sortItems={orderPlatformSidebar}
		>
			{page}
		</PortalChrome>
	);
	return wrapPlatformShell(PLATFORM_SHELL_BINDINGS, { feeds, locale, plugins }, shell);
}
