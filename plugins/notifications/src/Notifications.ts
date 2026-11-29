import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";
import { and, count, desc, eq, inArray, isNull } from "drizzle-orm";

import { Db, type DbClient } from "@physal/framework/db";
import { requirePrincipalUser, type Forbidden } from "@physal/framework/authz";
import { EventBus } from "@effect-server-utils/cqrs";
import { getLocale } from "@physal/framework/server-fns";
import {
	NotificationIngestions,
	type NotificationDraft,
	type NotificationIngestContext,
} from "@physal/framework/notifications-port";
// Plain db read (clinic_keys via tenantZkOrClosed) — no service edge on
// vault.services: plugin deps order layers, and nothing here consumes
// the Vault service.
import { tenantZkOrClosed } from "@physal/framework/vault";

import type { ConsoleNotification } from "./context.ts";
import { notifications } from "@ktb/app-db/schema";

export type { NotificationDraft } from "@physal/framework/notifications-port";

export type NotificationRow = typeof notifications.$inferSelect;

// ---------- repo (plain async fns; authz lives in the service/handlers) ----------

/** Page-size bounds for {@link listNotifications}: the CQRS query
 * surface forwards `limit` verbatim, so the repo read clamps here —
 * omitted → {@link LIST_DEFAULT_LIMIT}, anything larger →
 * {@link LIST_MAX_LIMIT}, non-finite/NaN degrades to the default. */
export const LIST_DEFAULT_LIMIT = 50;
export const LIST_MAX_LIMIT = 200;

const boundedLimit = (limit: number | undefined): number => {
	const n = Math.trunc(limit ?? LIST_DEFAULT_LIMIT);
	if (Number.isNaN(n)) return LIST_DEFAULT_LIMIT;
	return Math.min(Math.max(n, 1), LIST_MAX_LIMIT);
};

export async function listNotifications(db: DbClient, userId: string, limit?: number) {
	const where = eq(notifications.userId, userId);
	const query = db.select().from(notifications).where(where).orderBy(desc(notifications.id));
	return query.limit(boundedLimit(limit));
}

export async function countUnreadNotifications(db: DbClient, userId: string) {
	const rows = await db
		.select({ n: count() })
		.from(notifications)
		.where(and(eq(notifications.userId, userId), isNull(notifications.readAt)));
	return rows[0]?.n ?? 0;
}

export async function insertNotification(db: DbClient, draft: NotificationDraft) {
	const rows = await db
		.insert(notifications)
		.values({
			userId: draft.userId,
			kind: draft.kind,
			title: draft.title,
			body: draft.body ?? null,
			payload: draft.payload ?? null,
			createdAt: new Date(),
		})
		.returning();
	return rows[0] ?? null;
}

export async function markNotificationsRead(db: DbClient, userId: string, ids: readonly number[]) {
	if (ids.length === 0) return [];
	// `.returning()` yields only rows actually flipped (readAt was null) —
	// the service fans these out so other sessions see the read state.
	return db
		.update(notifications)
		.set({ readAt: new Date() })
		.where(
			and(
				eq(notifications.userId, userId),
				inArray(notifications.id, [...ids]),
				isNull(notifications.readAt),
			),
		)
		.returning();
}

export async function markAllNotificationsRead(db: DbClient, userId: string) {
	return db
		.update(notifications)
		.set({ readAt: new Date() })
		.where(and(eq(notifications.userId, userId), isNull(notifications.readAt)))
		.returning();
}

// ---------- domain port ----------

/** Live fan-out item: the console shape plus the owning userId, which is
 * stripped before emission (ConsoleNotification is user-agnostic). */
type LiveNotification = ConsoleNotification & { readonly userId: string };

export const rowToConsole = (row: NotificationRow): ConsoleNotification => ({
	id: String(row.id),
	title: row.title,
	description: row.body ?? undefined,
	read: row.readAt !== null,
	meta: row.kind,
});

const rowToLive = (row: NotificationRow): LiveNotification => ({
	...rowToConsole(row),
	userId: row.userId,
});

const liveToConsole = ({ userId: _userId, ...rest }: LiveNotification): ConsoleNotification => rest;

/** How many persisted rows `stream` replays before switching to live. */
export const STREAM_BACKLOG = 50;

/**
 * Notifications domain port — Effect service, swappable in tests.
 *
 * Notifications are strictly per-user: every method requires the bound
 * `Principal` to be `userId` (`requirePrincipalUser` only — there is no
 * entity to permission-check and no cross-user read). With no principal
 * (system context) all methods fail `Forbidden`. `stream` replays the recent persisted backlog, then fans
 * out live inserts AND read-state updates for that user — every
 * connected tab/device converges on the same rows by id.
 */
export class Notifications extends Context.Service<
	Notifications,
	{
		readonly list: (userId: string, limit?: number) => Effect.Effect<NotificationRow[], Forbidden>;
		readonly unreadCount: (userId: string) => Effect.Effect<number, Forbidden>;
		readonly markRead: (userId: string, ids: readonly number[]) => Effect.Effect<void, Forbidden>;
		readonly markAllRead: (userId: string) => Effect.Effect<void, Forbidden>;
		readonly stream: (userId: string) => Stream.Stream<ConsoleNotification, Forbidden>;
	}
>()("@ktb/notifications/Notifications") {}

// ---------- event ingestion ----------

/** Titles are persisted in the actor's UI locale at ingest time; the
 * runtime may be uninitialized in non-request contexts (tests, queue
 * consumers), so fall back to the base locale. */
const ingestLocale = () => {
	try {
		return getLocale();
	} catch {
		return "en";
	}
};

export const NotificationsLive = Layer.effect(
	Notifications,
	Effect.gen(function* () {
		const db = yield* Db;
		const events = yield* EventBus;
		// Producer-declared `{ event, project }` entries collected by the
		// app host from every plugin's `notificationIngestions` manifest
		// field (@physal/notifications-port) — this plugin subscribes them
		// all, so adding a projected event is a manifest entry on the
		// OWNING plugin, not an edit here. The projection receives the
		// tenant's resolved zk flag: under ZK the server cannot read
		// record content, so drafts must be metadata-only — no
		// names, no record fields in title/body/payload. Rows are
		// metadata-only BY CONSTRUCTION under ZK, not ciphered: there is
		// no PHI left for an entity cipher to protect, and per-user
		// notifications get no DEK-grant ceremony.
		const { ingestions } = yield* NotificationIngestions;
		const live = yield* PubSub.unbounded<LiveNotification>();

		/** Persist then fan out — failures are logged and isolated so a bad
		 * event never propagates into the publisher or other subscribers. */
		const ingest = (draft: NotificationDraft) =>
			Effect.gen(function* () {
				const row = yield* Effect.promise(() => insertNotification(db, draft));
				if (row !== null) yield* PubSub.publish(live, rowToLive(row));
			}).pipe(Effect.catchCause((cause) => Effect.logError("notification ingest failed", cause)));

		/** Fan persisted rows out to live streams — same PubSub and item
		 * shape as inserts, so read-state updates flow through the
		 * stream's userId filter/strip unchanged. Failures are logged and
		 * isolated: the DB write already committed. */
		const publishRows = (rows: readonly NotificationRow[]) =>
			Effect.forEach(rows, (row) => PubSub.publish(live, rowToLive(row)), {
				discard: true,
			}).pipe(Effect.catchCause((cause) => Effect.logError("notification fan-out failed", cause)));

		// subscribeAfterCommit: runs after the publisher's boundary with
		// failure isolated — the right contract for a DB write that must
		// not roll back (or be rolled back by) the producing command.
		for (const { event: def, project } of ingestions) {
			yield* events.subscribeAfterCommit(def, (event) =>
				Effect.gen(function* () {
					// Every consumed event carries an optional tenantId; the
					// gate fails closed — an unresolvable tenant projects
					// metadata-only copy.
					const tenantId = (event as { readonly tenantId?: number | null }).tenantId ?? null;
					const zk = yield* Effect.promise(() => tenantZkOrClosed(db, tenantId));
					const ctx: NotificationIngestContext = { zk, locale: ingestLocale() };
					yield* ingest(project(event, ctx));
				}),
			);
		}

		return Notifications.of({
			list: Effect.fn("Notifications.list")(function* (userId: string, limit?: number) {
				yield* requirePrincipalUser(userId, "notification.read");
				return yield* Effect.promise(() => listNotifications(db, userId, limit));
			}),
			unreadCount: Effect.fn("Notifications.unreadCount")(function* (userId: string) {
				yield* requirePrincipalUser(userId, "notification.read");
				return yield* Effect.promise(() => countUnreadNotifications(db, userId));
			}),
			markRead: Effect.fn("Notifications.markRead")(function* (
				userId: string,
				ids: readonly number[],
			) {
				yield* requirePrincipalUser(userId, "notification.update");
				yield* Effect.annotateCurrentSpan({ userId, count: ids.length });
				const rows = yield* Effect.promise(() => markNotificationsRead(db, userId, ids));
				yield* publishRows(rows);
			}),
			markAllRead: Effect.fn("Notifications.markAllRead")(function* (userId: string) {
				yield* requirePrincipalUser(userId, "notification.update");
				yield* Effect.annotateCurrentSpan({ userId });
				const rows = yield* Effect.promise(() => markAllNotificationsRead(db, userId));
				yield* publishRows(rows);
			}),
			stream: (userId: string) =>
				Stream.unwrap(
					Effect.gen(function* () {
						yield* requirePrincipalUser(userId, "notification.read");
						// Subscribe BEFORE the backlog SELECT: the subscription
						// buffers every publish from this point on, so a row
						// committed between the SELECT and the live half is
						// still delivered (drained + deduped below) instead of
						// falling into the gap. `unwrap` runs this effect in the
						// stream's scope — the same mechanism Stream.fromPubSub
						// relies on — so the subscription releases on stream end.
						const subscription = yield* PubSub.subscribe(live);
						// Backlog read happens inside the stream's first effect so
						// construction stays cheap and authz is enforced on pull.
						const rows = yield* Effect.promise(() => listNotifications(db, userId, STREAM_BACKLOG));
						// Drain frames published during the backlog read — they
						// postdate the SELECT snapshot. Dedupe by id keeping the
						// LAST frame per id (a read-state update supersedes an
						// earlier one). Backlog overlap is NOT filtered: clients
						// converge by id, and the live frame carries the newest
						// state for rows the SELECT caught mid-flight.
						const buffered = yield* PubSub.takeUpTo(subscription, Number.MAX_SAFE_INTEGER);
						const latest = new Map<string, LiveNotification>();
						for (const n of buffered) {
							if (n.userId === userId) latest.set(n.id, n);
						}
						return Stream.concat(
							Stream.fromIterable([
								...rows.map(rowToConsole),
								...[...latest.values()].map(liveToConsole),
							]),
							Stream.fromSubscription(subscription).pipe(
								Stream.filter((n) => n.userId === userId),
								Stream.map(liveToConsole),
							),
						);
					}),
				),
		});
	}),
);
