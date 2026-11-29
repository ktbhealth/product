import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { physical } from "@tanstack/virtual-file-routes";

import { Db } from "@physal/framework/db";
import { Principal } from "@physal/framework/authz";
import { definePlugin, type Plugin } from "@physal/framework/kernel";
import { platformPanelPlugin } from "@physal/framework/platform";
import { platformHeaderPlugin } from "@physal/framework/platform-header";
import { Command, Query } from "@effect-server-utils/cqrs";

import {
	countUnreadNotifications,
	listNotifications,
	Notifications,
	NotificationsLive,
} from "./Notifications.ts";
import { NotificationsCommands, NotificationsQueries } from "./api.ts";
import { notifications } from "@ktb/app-db/schema";

import { NotificationsHeaderAction } from "./views/NotificationsHeaderAction.tsx";
import { NotificationsDashboardSections } from "./views/NotificationsDashboard.tsx";

/**
 * Console notifications: contributes a header action (bell icon +
 * unread badge + popover) to the /platform top bar. Like jobs, the
 * action only renders when the `platform.header` extension point is
 * present; notification data reaches the component through
 * NotificationsDataContext, which a host route provides once a
 * notifications backend exists.
 */
export const notificationsHeaderPlugin = definePlugin({
	id: "notifications.header",
	meta: { keywords: ["notifications", "ui"] },
	requiredDeps: [platformPanelPlugin.id],
	optionalDeps: [platformHeaderPlugin.id],
	chrome: [
		{
			id: "notifications.header-action",
			region: "portal.header.actions",
			content: {
				kind: "headerAction",
				id: "notifications",
				component: NotificationsHeaderAction,
			},
		},
	],
});

/**
 * /platform dashboard slot: the console-activity card, contributed
 * via the portal.dashboard.sections region. Rows arrive through
 * NotificationsDataContext and the exact unread count through
 * NotificationsUnreadContext — both provided by the /platform layout.
 */
export const notificationsDashboardPlugin = definePlugin({
	id: "notifications.dashboard",
	meta: { keywords: ["notifications", "ui"] },
	requiredDeps: [platformPanelPlugin.id],
	chrome: [
		{
			id: "notifications.dashboard.sections",
			region: "portal.dashboard.sections",
			when: { paths: ["/platform"] },
			content: { kind: "component", component: NotificationsDashboardSections },
		},
	],
});

export const notificationsTablesPlugin = definePlugin({
	id: "notifications.tables",
	meta: { keywords: ["notifications", "tables"] },
	tables: { notifications },
});

/** Cross-plugin query surface — registered on the app query bus so other
 * plugins can `Query.dispatcher(NotificationsQueries)` against it.
 * Query handlers cannot fail, so instead of `Forbidden` they fail
 * CLOSED: when a `Principal` is bound the read is pinned to
 * `principal.userId` (a mismatched `userId` returns an empty page /
 * zero count — indistinguishable from "no notifications"). Unbound
 * (system) contexts keep raw access, matching repo-read conventions
 * like `patients.ownerOf`. User-facing reads MUST still go through the
 * `Notifications` service (or the commands), which enforce
 * `requirePrincipalUser`. */
export const NotificationsQueriesLive = Query.handlersOf(NotificationsQueries, {
	"notifications.list": ({ userId, limit }) =>
		Effect.gen(function* () {
			const principal = yield* Principal;
			if (principal !== null && principal.userId !== userId) return [];
			const db = yield* Db;
			return yield* Effect.promise(() => listNotifications(db, userId, limit));
		}),
	"notifications.unreadCount": ({ userId }) =>
		Effect.gen(function* () {
			const principal = yield* Principal;
			if (principal !== null && principal.userId !== userId) return 0;
			const db = yield* Db;
			return yield* Effect.promise(() => countUnreadNotifications(db, userId));
		}),
});

/** `notifications.markRead` / `notifications.markAllRead` commands —
 * delegate to the `Notifications` service so command-dispatched writes
 * get the same `requirePrincipalUser` authz AND the same live fan-out
 * (read-state updates reach every open SSE stream for the user). */
export const NotificationsCommandsLive = Command.handlersOf(NotificationsCommands, {
	"notifications.markRead": ({ userId, ids }) =>
		Effect.flatMap(Notifications, (n) => n.markRead(userId, ids)),
	"notifications.markAllRead": ({ userId }) =>
		Effect.flatMap(Notifications, (n) => n.markAllRead(userId)),
});

export const notificationsServicesPlugin = definePlugin({
	id: "notifications.services",
	meta: { keywords: ["notifications", "services"] },
	// Event ingestion is contribution-driven: producer plugins declare
	// `{ event, project }` entries on their `notificationIngestions`
	// manifest field (@physal/notifications-port) and the app host collects
	// them into `NotificationIngestions`, which NotificationsLive
	// subscribes here — no requiredDeps on the producers, so this
	// plugin composes (and ships) without them.
	// Commands now require the Notifications service — provideMerge wires
	// the single NotificationsLive instance (one PubSub) into the command
	// handlers while keeping its output in the merged layer.
	services: Layer.mergeAll(NotificationsQueriesLive, NotificationsCommandsLive).pipe(
		Layer.provideMerge(NotificationsLive),
	),
});

/** CQRS surface (E.20): the query/command groups declared in
 * ./api.ts, folded into the app-wide buses by the host. */
export const notificationsCqrsPlugin = definePlugin({
	id: "notifications.cqrs",
	meta: { keywords: ["notifications", "cqrs"] },
	cqrs: { queries: [NotificationsQueries], commands: [NotificationsCommands] },
});

// Route subtree composed into the host's virtualRouteConfig:
// the SSE route module lives in THIS package (src/api-routes/**) and is
// discovered by a physical() directory scan mounted under the shared
// "/api" prefix, alongside the host's own api directory. The directory
// path is resolved relative to the host's routes directory
// (apps/web/src/routes) — "../../../../" escapes to the repo root —
// and the module reaches the app runtime through @physal/server-fns, so
// the plugin owns the route end to end with zero host route files.
// Route modules must live directly in src/api-routes/ — the generator
// scans every .ts file there, so tests stay outside this directory.
export const notificationsRoutesPlugin = definePlugin({
	id: "notifications.routes",
	meta: { keywords: ["notifications", "routes"] },
	routes: [physical("/api", "../../../../plugins/notifications/src/api-routes")],
});

/** Single-concern plugins contributed by this module — the host
 * discovery contract (`discoverPlugins` reads this export). */
export const plugins: readonly Plugin[] = [
	notificationsHeaderPlugin,
	notificationsDashboardPlugin,
	notificationsTablesPlugin,
	notificationsServicesPlugin,
	notificationsCqrsPlugin,
	notificationsRoutesPlugin,
];

export {
	Notifications,
	NotificationsLive,
	LIST_DEFAULT_LIMIT,
	LIST_MAX_LIMIT,
	STREAM_BACKLOG,
	countUnreadNotifications,
	insertNotification,
	listNotifications,
	markAllNotificationsRead,
	markNotificationsRead,
	rowToConsole,
	type NotificationDraft,
	type NotificationRow,
} from "./Notifications.ts";
export {
	NotificationsCommands,
	NotificationsList,
	NotificationsMarkAllRead,
	NotificationsMarkRead,
	NotificationsQueries,
	NotificationsUnreadCount,
	NotificationRow as NotificationRowSchema,
} from "./api.ts";
export { notifications } from "@ktb/app-db/schema";
export {
	NotificationsActionsContext,
	NotificationsDataContext,
	NotificationsUnreadContext,
	type ConsoleNotification,
	type NotificationsActions,
} from "./context.ts";

// Compile-time dep registry: ids declared here are referenceable in
// requiredDeps/optionalDeps of any plugin that imports this module.
declare module "@physal/framework/kernel" {
	interface PluginRegistry {
		"notifications.header": true;
		"notifications.dashboard": true;
		"notifications.tables": true;
		"notifications.services": true;
		"notifications.cqrs": true;
		"notifications.routes": true;
	}
}
