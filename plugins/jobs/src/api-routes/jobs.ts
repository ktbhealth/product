import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import { Consultations } from "@ktb/consultations";
import { PlatformAdmin } from "@physal/framework/platform";
import {
	actingAs,
	createPluginApiRoute,
	getSessionUser,
	runAs,
} from "@physal/framework/server-fns";

/**
 * GET /api/jobs — SSE feed of the consultation audio-pipeline rows behind
 * the /platform "jobs" popover. `Consultations.audioJobsStream` replays
 * the current cross-owner projection, then fans out one fresh row per
 * `consultation.audioUpdated` event (published by the upload route's
 * service calls and by the queue consumer); each row is framed as an
 * SSE `data:` event and a `: hb` comment heartbeat keeps proxies from
 * idling the connection out. `toReadableStreamEffect` captures the
 * runAs context (Principal + services); cancelling the response body
 * interrupts the underlying fiber.
 *
 * Admin-gated like `adminListAudioJobsFn`: the allowlist check runs
 * before streaming and `audioJobsStream` re-checks via
 * `PlatformAdmin.requireAdmin` (defense in depth).
 *
 * The route module lives in this package and is mounted into the host's
 * virtual route tree by `jobsRoutesPlugin` (physical("/api",
 * "src/api-routes")); the session/runtime boundary is @physal/server-fns,
 * so no host imports are needed.
 */
export const Route = createPluginApiRoute("jobs.routes")("/api/jobs")({
	server: {
		handlers: {
			GET: async () => {
				// Session-only gate: the feed is platform-admin data, not
				// doctor-scoped — `audioJobsStream` authorizes via
				// PlatformAdmin.requireAdmin on the bound principal, so a
				// missing doctor profile (non-doctor superadmin, env
				// allowlist entry) must not 401 here. `actingAs(user, null)`
				// binds actorId = the signed-in id, which is what the
				// isAdmin/requireAdmin grant checks evaluate.
				const sessionUser = await getSessionUser();
				if (!sessionUser) return new Response("unauthorized", { status: 401 });
				const user = actingAs(sessionUser, null);

				const admin = await runAs(
					user,
					Effect.gen(function* () {
						const platformAdmin = yield* PlatformAdmin;
						return yield* platformAdmin.isAdmin({
							email: user.email,
							userId: user.actorId,
						});
					}),
				);
				if (!admin) return new Response("forbidden", { status: 403 });

				const body = await runAs(
					user,
					Effect.gen(function* () {
						const consultations = yield* Consultations;
						const frames = consultations
							.audioJobsStream()
							.pipe(Stream.map((row) => `data: ${JSON.stringify(row)}\n\n`));
						const heartbeat = Stream.tick("25 seconds").pipe(Stream.map(() => ": hb\n\n"));
						return yield* Stream.toReadableStreamEffect(
							Stream.merge(frames, heartbeat).pipe(Stream.encodeText),
						);
					}),
				);

				return new Response(body, {
					headers: {
						"content-type": "text/event-stream",
						"cache-control": "no-cache",
						connection: "keep-alive",
					},
				});
			},
		},
	},
});
