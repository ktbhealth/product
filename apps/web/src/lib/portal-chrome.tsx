import { createElement } from "react";
import { getRouteApi, useLocation } from "@tanstack/react-router";

import { authClient } from "@physal/framework/auth-better/client";
import { createPortalChrome } from "@ktb/app-host/client";
import { platformHeaderPlugin } from "@physal/framework/platform-header";
import { PortalShell } from "@physal/framework/portal/views";
import { portalAdmits } from "@physal/framework/portal/rules";
import { ThemeBrandMark, ThemePreviewBanner } from "@physal/framework/theme/views";
import type { ResolvedTheme } from "@physal/framework/theme/types";

import { portalChromeProps } from "#/lib/chrome-props.ts";
import { pluginGroupLabel, pluginItemLabel } from "#/lib/i18n.ts";
import { collectChrome, portalInstances } from "#/lib/registry.ts";
import { plugins } from "#/plugins.ts";

/**
 * App-bound wiring for the shared portal chrome (@ktb/app-host/client
 * `createPortalChrome`): binds the discovered registry, the root
 * loader data, the host i18n label resolvers, the auth-client
 * sign-out, the PortalShell component and the theme brand pieces.
 * Both portal dispatchers (platform console + namespaced portals)
 * render through the returned PortalChrome.
 */

const rootApi = getRouteApi("__root__");

const signOut = async () => {
	await authClient.signOut();
	window.location.assign("/");
};

export const { PortalChrome } = createPortalChrome({
	plugins,
	portalInstances,
	usePathname: () => useLocation({ select: (l) => l.pathname }),
	useRootData: () => rootApi.useLoaderData(),
	headerEnabled: plugins.some((p) => p.id === platformHeaderPlugin.id),
	collectChrome,
	itemLabel: pluginItemLabel,
	groupLabel: pluginGroupLabel,
	chromeProps: ({ user, locale, plugins: visible, signOut: out, theme, i18n, locales }) =>
		portalChromeProps(user, locale, visible, out, theme as ResolvedTheme | null, i18n, locales),
	shell: PortalShell,
	brandMark: ({ theme }) =>
		createElement(ThemeBrandMark, { theme: theme as ResolvedTheme | null | undefined }),
	previewBanner: ThemePreviewBanner,
	admitsPortal: portalAdmits,
	signOut,
});
