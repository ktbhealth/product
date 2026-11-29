import { UserCogIcon } from "lucide-react";

import { definePlugin, type Plugin } from "@physal/framework/kernel";

import { UsersPlatformPage } from "./platform-page.tsx";

/**
 * Client-safe mirror of ./index.ts — discovered by the browser bundle
 * through `@ktb/app-host/client` (import.meta.glob on
 * `plugins/<name>/src/client.ts`). The services entry degrades to a marker;
 * the panel entry keeps its page descriptor; the sidebar item
 * lives in the portal.sidebar chrome contribution —
 * `panel.pages` keep id/path/component only, the loader Effect runs
 * server-side and stays in ./index.ts. Dep ids are literals: importing
 * ./index.ts would pull the server graph into the client bundle. Keep
 * in sync — parity is asserted by apps/web/src/plugins.test.ts.
 */
export const usersChromePlugin = definePlugin({
	i18nKeys: {
		labels: {
			"/platform/users": "panel_nav_users",
		},
		groups: { Identity: "panel_group_identity" },
	},
	id: "users.chrome",
	meta: { keywords: ["users", "ui"] },
	requiredDeps: ["platform.panel"],
	chrome: [
		{
			id: "users.sidebar",
			region: "portal.sidebar",
			content: {
				kind: "sidebarItem",
				item: { to: "/platform/users", label: "Users", icon: UserCogIcon, group: "Identity" },
			},
		},
	],
});

export const usersPanelPlugin = definePlugin({
	id: "users.panel",
	meta: { keywords: ["users", "ui"] },
	requiredDeps: ["platform.panel"],
	panel: {
		pages: [
			{
				id: "users.admin",
				path: "/platform/users",
				component: UsersPlatformPage,
			},
		],
	},
});

/** Single-concern plugins contributed by this module — the client
 * discovery contract (`discoverPlugins` reads this export). */
export const plugins: readonly Plugin[] = [
	definePlugin({
		id: "users.services",
		meta: { keywords: ["users", "services"] },
		requiredDeps: ["platform.admin"],
		// Mirrors usersServicesPlugin.optionalDeps (server index.ts) —
		// literal id: importing @physal/audit would pull the server graph
		// into the client bundle.
		optionalDeps: ["audit.services"],
	}),
	definePlugin({ id: "users.cqrs", meta: { keywords: ["users", "cqrs"] } }),
	usersChromePlugin,
	usersPanelPlugin,
];
