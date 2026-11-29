import { createServerFn } from "@tanstack/react-start";

import * as Effect from "effect/Effect";
import { Schema } from "effect";

import { doctorHandler, forbiddenTo, optionalDoctorHandler } from "@physal/framework/server-fns";

import { Notifications, rowToConsole } from "./Notifications.ts";

// Console-notification server functions: the /platform shell seeds
// NotificationsDataContext/UnreadContext/ActionsContext from these.
// They live on the plugin (not the app host) so the dispatch wiring
// imports @ktb/notifications/fns like every other plugin surface —
// the optionalDoctorHandler degrade keeps anonymous/non-doctor
// callers on the empty-result contract.

/**
 * The session user's recent console notifications, mapped to the
 * serializable ConsoleNotification shape. Only wired when the
 * notifications.services plugin is registered (the service tag is
 * absent otherwise — optionalDoctorHandler degrades to []).
 */
export const listMyNotificationsFn = createServerFn({ method: "GET" }).handler(
	optionalDoctorHandler(
		() => [],
		async ({ user, run }) =>
			run(
				Effect.gen(function* () {
					const notifications = yield* Notifications;
					const rows = yield* notifications.list(user.id, 50);
					return rows.map(rowToConsole);
				}),
			),
	),
);

/** Exact unread count for the /platform dashboard card — the list fn
 * above is capped at 50 rows, so it can't be derived client-side. */
export const countMyUnreadNotificationsFn = createServerFn({ method: "GET" }).handler(
	optionalDoctorHandler(
		() => 0,
		async ({ user, run }) =>
			run(
				Effect.gen(function* () {
					const notifications = yield* Notifications;
					return yield* notifications.unreadCount(user.id);
				}),
			),
	),
);

const decodeNotificationIds = Schema.decodeUnknownSync(Schema.Array(Schema.Number));

/** Mark specific notifications read — ids are the numeric row ids
 * behind ConsoleNotification.id. Missing/foreign ids are ignored by
 * the service's user-scoped UPDATE. */
export const markMyNotificationsReadFn = createServerFn({ method: "POST" })
	.validator((input: unknown) => decodeNotificationIds(input))
	.handler(
		doctorHandler(async ({ data: ids, user, run }) =>
			run(
				Effect.gen(function* () {
					const notifications = yield* Notifications;
					return yield* notifications
						.markRead(user.id, ids)
						.pipe(Effect.as(true), forbiddenTo(false));
				}),
			),
		),
	);

export const markAllMyNotificationsReadFn = createServerFn({ method: "POST" }).handler(
	doctorHandler(async ({ user, run }) =>
		run(
			Effect.gen(function* () {
				const notifications = yield* Notifications;
				return yield* notifications.markAllRead(user.id).pipe(Effect.as(true), forbiddenTo(false));
			}),
		),
	),
);
