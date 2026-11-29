import { createElement, type ComponentType, type ReactNode } from "react";

import type {
	ChromeProps,
	ChromeUser,
	PageI18nSlice,
	PanelSidebarItem,
	Plugin,
	PortalInstance,
} from "@physal/framework/kernel";
import { collectChrome as kernelCollectChrome } from "@physal/framework/kernel";

import type { ChromeI18nKeys } from "./i18n-keys.ts";
import { collectI18nKeys } from "./i18n-keys.ts";
import { enabledIdSet, enabledPlugins, type PluginStatesResult } from "./plugin-state.ts";
import type { PortalInstanceEntry } from "./pages.ts";

/**
 * Shared portal-shell chrome: the sidebar/header/brand assembly every
 * portal-instance dispatcher (the /platform console and each
 * /portal/<id> shell) used to hand-roll identically — enabled-plugin
 * filtering, `portal.sidebar` item collection with i18n labels,
 * `portal.header.actions` widgets, `portal.brand` components, theme
 * brand/banner/CSS, the audience-filtered portal switcher and the
 * sign-out wiring.
 *
 * Everything app- or plugin-bound is injected, same contract as
 * `createAppDispatch`: the shell component (@physal/portal's
 * PortalShell), the theme brand pieces (@physal/theme's views), the i18n
 * label resolvers, the ChromeProps factory, the portal-admission rule
 * and the sign-out flow. `collectChrome` is injectable so host tests
 * can keep stubbing the registry seam.
 */

/** Structural projection of the theme shape the chrome reads —
 * `ResolvedTheme` (@physal/theme) satisfies it; the kernel/app-host stay
 * theme-agnostic. */
export interface PortalChromeTheme {
	readonly brand?: unknown;
	readonly appName?: string | null;
	readonly styleCss: string;
	readonly fontFaceCss: string;
	readonly preview?: boolean;
}

/** Props the injected shell component accepts — structurally
 * compatible with @physal/portal's PortalShellProps. */
export interface PortalShellFrameProps {
	readonly instance: PortalInstance;
	readonly items: readonly PanelSidebarItem[];
	readonly pathname: string;
	readonly locale?: string;
	readonly i18n?: PageI18nSlice;
	readonly userEmail?: string;
	readonly headerActions?: ReactNode;
	readonly brand?: ReactNode;
	readonly banner?: ReactNode;
	readonly themeCss?: string | null;
	readonly portals?: readonly PortalInstance[];
	readonly onSignOut: () => void | Promise<void>;
	readonly children?: ReactNode;
}

/** Root loader data the chrome reads — the host's "__root__" route
 * supplies user/i18n (and pluginStates where the shell gates on it). */
export interface PortalChromeRootData {
	readonly user?: ChromeUser | null;
	readonly i18n?: PageI18nSlice;
	readonly pluginStates?: PluginStatesResult;
}

export interface PortalChromeDeps {
	/** Full client registry — chrome collects over the ENABLED-filtered
	 * view derived per render from the `pluginStates` prop. */
	readonly plugins: readonly Plugin[];
	/** Contributed portal instances (client registry `portalInstances`)
	 * — feeds the audience-filtered switcher. */
	readonly portalInstances: readonly PortalInstanceEntry[];
	/** Current pathname — injected so tests control it. */
	readonly usePathname: () => string;
	/** Root route loader-data hook. */
	readonly useRootData: () => PortalChromeRootData;
	/** Whether the platform-header extension plugin is registered —
	 * gates `portal.header.actions` collection. */
	readonly headerEnabled: boolean;
	/** Chrome collector — injectable for the host's registry-mock seam. */
	readonly collectChrome?: typeof kernelCollectChrome;
	/** `app.*` label resolvers (host i18n slice + collectI18nKeys). */
	readonly itemLabel: (
		to: string,
		fallback: string,
		i18n: PageI18nSlice | undefined,
		keys: ChromeI18nKeys,
	) => string;
	readonly groupLabel: (
		group: string,
		i18n: PageI18nSlice | undefined,
		keys: ChromeI18nKeys,
	) => string;
	/** ChromeProps factory for `portal.brand` components. */
	readonly chromeProps: (args: {
		readonly user: ChromeUser | null;
		readonly locale: string;
		readonly plugins: readonly Plugin[];
		readonly signOut: () => Promise<void>;
		readonly theme: PortalChromeTheme | null;
		readonly i18n: PageI18nSlice | undefined;
		readonly locales?: readonly string[];
	}) => ChromeProps;
	/** The portal shell component (@physal/portal PortalShell). */
	readonly shell: ComponentType<PortalShellFrameProps>;
	/** Theme brand mark (@physal/theme ThemeBrandMark). */
	readonly brandMark: ComponentType<{
		readonly theme: PortalChromeTheme | null | undefined;
	}>;
	/** Theme preview banner (@physal/theme ThemePreviewBanner). */
	readonly previewBanner: ComponentType<{
		readonly locale?: string;
		readonly i18n?: PageI18nSlice;
	}>;
	/** Audience admission rule (@physal/portal portalAdmits). */
	readonly admitsPortal: (instance: PortalInstance, audiences: readonly string[]) => boolean;
	/** Host sign-out flow — shared by PortalShell and brand chrome. */
	readonly signOut: () => Promise<void>;
}

export interface PortalChromeProps {
	/** The portal instance this shell renders. */
	readonly instance: PortalInstance;
	/** Enabled plugin-id snapshot the chrome gates on. */
	readonly pluginStates: PluginStatesResult;
	/** Audience rule ids the session satisfies — feeds the switcher. */
	readonly audiences: readonly string[];
	/** Resolved theme for this instance (null → built-in default
	 * brand handling, no theme CSS). */
	readonly theme: PortalChromeTheme | null;
	/** Session user plus product facets (e.g. `tenantRoleRank`) for
	 * `when.minUserCounts` gates — defaults to the root user. */
	readonly chromeUser?: ChromeUser | null;
	/** Sidebar destinations to hide (console guard denials). */
	readonly deniedPaths?: readonly string[];
	/** Post-collection sidebar ordering (console IA pin). */
	readonly sortItems?: (items: PanelSidebarItem[]) => PanelSidebarItem[];
	/** Locale choices for brand chrome — a pinned portal locale
	 * collapses the picker to one option. */
	readonly locales?: readonly string[];
	readonly children?: ReactNode;
}

const sidebarItems = (
	collect: typeof kernelCollectChrome,
	visiblePlugins: readonly Plugin[],
	pathname: string,
	instanceId: string,
	user: ChromeUser | null | undefined,
	itemLabel: PortalChromeDeps["itemLabel"],
	groupLabel: PortalChromeDeps["groupLabel"],
	i18n: PageI18nSlice | undefined,
	keys: ChromeI18nKeys,
	denied: ReadonlySet<string>,
): PanelSidebarItem[] =>
	collect(visiblePlugins, "portal.sidebar", pathname, instanceId, user).flatMap((entry) =>
		entry.content.kind === "sidebarItem" && !denied.has(entry.content.item.to)
			? [
					{
						...entry.content.item,
						label: itemLabel(entry.content.item.to, entry.content.item.label, i18n, keys),
						...(entry.content.item.group !== undefined
							? { group: groupLabel(entry.content.item.group, i18n, keys) }
							: {}),
					},
				]
			: [],
	);

const headerActions = (
	collect: typeof kernelCollectChrome,
	visiblePlugins: readonly Plugin[],
	pathname: string,
	instanceId: string,
	locale: string,
	i18n: PageI18nSlice | undefined,
): ReactNode[] | undefined =>
	collect(visiblePlugins, "portal.header.actions", pathname, instanceId).flatMap((entry) =>
		entry.content.kind === "headerAction"
			? [
					createElement(entry.content.component, {
						key: entry.content.id,
						locale,
						i18n,
					}),
				]
			: [],
	);

const brandComponents = (
	collect: typeof kernelCollectChrome,
	visiblePlugins: readonly Plugin[],
	pathname: string,
	instanceId: string,
	chromeProps: ChromeProps,
): ReactNode[] =>
	collect(visiblePlugins, "portal.brand", pathname, instanceId).flatMap((entry) =>
		entry.content.kind === "component"
			? [createElement(entry.content.component, { key: entry.id, ...chromeProps })]
			: [],
	);

export const createPortalChrome = (deps: PortalChromeDeps) => {
	const collect = deps.collectChrome ?? kernelCollectChrome;
	const Shell = deps.shell;

	const PortalChrome = ({
		instance,
		pluginStates,
		audiences,
		theme,
		chromeUser,
		deniedPaths,
		sortItems,
		locales,
		children,
	}: PortalChromeProps) => {
		const pathname = deps.usePathname();
		const { user, i18n } = deps.useRootData();
		const locale = i18n?.locale ?? "en";
		const visiblePlugins = enabledPlugins(deps.plugins, enabledIdSet(pluginStates));
		// `chromeUser` carries product facets (tenantRoleRank) the sidebar
		// `when` gates read; brand chrome keeps the plain session user.
		const sidebarUser = chromeUser === undefined ? user : chromeUser;
		const i18nKeys = collectI18nKeys(visiblePlugins);
		const denied = new Set(deniedPaths ?? []);
		const items = sidebarItems(
			collect,
			visiblePlugins,
			pathname,
			instance.id,
			sidebarUser,
			deps.itemLabel,
			deps.groupLabel,
			i18n,
			i18nKeys,
			denied,
		);
		const orderedItems = sortItems === undefined ? items : sortItems(items);
		const actions = deps.headerEnabled
			? headerActions(collect, visiblePlugins, pathname, instance.id, locale, i18n)
			: undefined;
		const props = deps.chromeProps({
			user: user ?? null,
			locale,
			plugins: visiblePlugins,
			signOut: deps.signOut,
			theme,
			i18n,
			...(locales === undefined ? {} : { locales }),
		});
		const components = brandComponents(collect, visiblePlugins, pathname, instance.id, props);
		const hasThemeBrand =
			theme !== null &&
			theme !== undefined &&
			((theme.brand !== null && theme.brand !== undefined) || (theme.appName ?? "") !== "");
		const brand =
			hasThemeBrand || components.length > 0 ? (
				<>
					{hasThemeBrand ? createElement(deps.brandMark, { theme }) : null}
					{components}
				</>
			) : undefined;
		const themeCss =
			theme !== null && theme !== undefined
				? `${theme.styleCss}\n${theme.fontFaceCss}`.trim()
				: null;
		const portals = deps.portalInstances
			.filter((entry) => deps.admitsPortal(entry.instance, audiences))
			.map((entry) => entry.instance);
		return createElement(
			Shell,
			{
				instance,
				items: orderedItems,
				pathname,
				locale,
				i18n,
				userEmail: user?.email,
				headerActions: actions,
				brand,
				banner:
					theme?.preview === true ? createElement(deps.previewBanner, { locale, i18n }) : undefined,
				themeCss,
				portals,
				onSignOut: deps.signOut,
			},
			children,
		);
	};

	return { PortalChrome };
};
