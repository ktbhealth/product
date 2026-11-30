import { createElement } from "react";
import { getRouteApi, notFound, redirect } from "@tanstack/react-router";

import { themeScopeFn } from "@physal/framework/theme/fns";
import type { ResolvedTheme } from "@physal/framework/theme/types";
import type { TenantRole } from "@physal/framework/tenant";
import { countPendingReviewFn } from "@ktb/consultations/fns";
import { PendingReviewCountContext } from "@ktb/consultations/context";

import { boundTenantFn, pluginStatesFn, portalAudiencesFn, portalPageDataFn } from "#/lib/fns.ts";
import { requireSession } from "#/lib/guard.ts";
import { PortalChrome } from "#/lib/portal-chrome.tsx";
import {
	enabledIdSet,
	entryEnabled,
	findPage,
	findPortalInstance,
	packageLive,
	portalInstances,
	portalPages,
} from "#/lib/registry.ts";
import { plugins } from "#/plugins.ts";

const rootApi = getRouteApi("__root__");

/**
 * Namespaced portal dispatch:
 * `/portal/<instanceId>/*` resolves the contributed `portals`
 * instance by id, 404s when no plugin declares it, when its owner
 * plugin is disabled or when the portalPageDataFn
 * audience/page gate denies, then renders the contributed page
 * inside PortalShell with the instance's portal.* chrome. Session is
 * required — portal audiences never include anonymous. Unknown
 * instance ids never reach this module: dispatch-target.ts falls
 * them through to app pages.
 */
export const portalBeforeLoad = async (instanceId: string) => {
	// Each portal's anonymous funnel lands on the matching sign-in —
	// the three contributed instance ids mirror the login paths; any
	// other id falls back to the /login role picker.
	const loginPath = ["doctor", "secretary", "patient"].includes(instanceId)
		? `/login/${instanceId}`
		: "/login";
	await requireSession(loginPath);
};

export const portalLoader = async ({
	params,
	instanceId,
}: {
	params: { _splat?: string };
	instanceId: string;
}) => {
	const path = `/${params._splat ?? ""}`;
	const entry = findPortalInstance(portalInstances, instanceId);
	if (entry === undefined) throw notFound();
	const pageEntry = findPage(portalPages, path);
	if (pageEntry === undefined) throw notFound();
	const statesP = pluginStatesFn();
	// Sidebar review badge (PL-023 F2): gated on the consultations
	// package like every other plugin feed; resolves in parallel.
	const pendingReviewP = statesP.then((s) =>
		packageLive(plugins, enabledIdSet(s), "consultations") ? countPendingReviewFn() : { count: 0 },
	);

	// Enablement resolves BEFORE the page-data server fn is invoked:
	// the side-effect-free reads (states/audiences/theme/tenant) race,
	// the package gate runs, and only a live entry reaches
	// portalPageDataFn — the same ordering the server-side pageData
	// middleware stages enforce, so a disabled plugin's loader work
	// never starts.
	const [states, audiences, theme, tenant, pendingReview] = await Promise.all([
		statesP,
		portalAudiencesFn(),
		// Instance → tenant → platform fallback (P-082).
		themeScopeFn({ data: { scope: "portal-instance", id: instanceId } }),
		// Bound tenant for `when.minUserCounts` chrome gates.
		boundTenantFn(),
		pendingReviewP,
	]);
	const enabled = enabledIdSet(states);
	// Package-granular gates: both the page's package and the
	// portal instance's package must be live — same contract as the
	// server-side pageData/CQRS gates.
	if (!entryEnabled(plugins, enabled, pageEntry) || !entryEnabled(plugins, enabled, entry)) {
		throw notFound();
	}
	const result = await portalPageDataFn({ data: path });
	if (result.status === "notfound") throw notFound();
	if (result.status === "redirect") throw redirect({ href: result.to });
	return {
		path,
		instanceId,
		data: result.data,
		audiences,
		pluginStates: states,
		theme,
		tenant,
		pendingReviewCount: pendingReview.count,
	};
};

export interface PortalLoaderData {
	path: string;
	instanceId: string;
	data: unknown;
	audiences: readonly string[];
	pluginStates: { enabled: readonly string[] };
	theme: ResolvedTheme | null;
	/** Bound tenant ({ id, role, roleRank }) or null in personal scope —
	 * `roleRank` feeds the `tenantRoleRank` chrome facet. */
	tenant: {
		readonly id: string | number;
		readonly role: TenantRole;
		readonly roleRank: number;
	} | null;
	pendingReviewCount: number;
}

export function PortalInstanceShell({ loaderData }: { loaderData: PortalLoaderData }) {
	const { path, instanceId, data, audiences, pluginStates, theme, tenant, pendingReviewCount } =
		loaderData;
	const { user, i18n } = rootApi.useLoaderData();
	const locale = i18n?.locale ?? "en";
	const entry = findPortalInstance(portalInstances, instanceId);
	const pageEntry = findPage(portalPages, path);
	if (entry === undefined || pageEntry === undefined) return null;
	// Chrome user gains the bound tenant's role rank so
	// `when.minUserCounts: { tenantRoleRank }` gates evaluate;
	// unresolved tenant → undefined → those gates fail closed.
	const chromeUser =
		user === null || user === undefined ? user : { ...user, tenantRoleRank: tenant?.roleRank };
	return (
		<PendingReviewCountContext.Provider value={pendingReviewCount}>
			<PortalChrome
				instance={entry.instance}
				pluginStates={pluginStates}
				audiences={audiences}
				theme={theme}
				chromeUser={chromeUser}
				// A pinned portal locale leaves the picker a single
				// option — effectively hidden, since the cookie can't win.
				locales={entry.instance.locale === undefined ? undefined : [entry.instance.locale]}
			>
				{createElement(pageEntry.page.component, {
					data,
					ctx: { plugins, locale, user, i18n },
				})}
			</PortalChrome>
		</PendingReviewCountContext.Provider>
	);
}
