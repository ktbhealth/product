import { beforeAll, describe, expect, it, vi } from "vitest";

import { DoctorProfiles, type DoctorProfile } from "@physal/framework/server-fns";
import {
	installServerFnRuntime,
	reactStartServerMock,
	serverFnRequestHeaders,
} from "@physal/framework/server-fns/testing";

vi.mock("@tanstack/react-start/server", () => reactStartServerMock());

import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";

import { makeEventBus } from "@effect-server-utils/cqrs";
import { Auth } from "@physal/framework/auth";
import { Db } from "@physal/framework/db";
import { makeDb } from "@ktb/app-db/db";
import { makeTestD1 } from "@ktb/app-db/testing";

import { insertNotification, NotificationsLive } from "./Notifications.ts";
import { Route as NotificationsRoute } from "./api-routes/notifications.ts";
import {
	makeNotificationIngestions,
	NotificationIngestions,
} from "@physal/framework/notifications-port";

const handlersOf = (r: unknown) =>
	(
		r as {
			options: {
				server: { handlers: Record<string, (a: never) => Promise<Response>> };
			};
		}
	).options.server.handlers;

// In-plugin harness: the route reaches the app runtime through
// @physal/server-fns, so the test publishes its own ManagedRuntime — a
// stub Auth port (cookie → session, no better-auth) over an in-memory
// D1 + the real NotificationsLive. runAs mirrors @ktb/app-host: it
// binds the request Principal for the duration of the effect.
const DDL = `
INSERT INTO "user" (id, name, email, email_verified, image, created_at, updated_at) VALUES ('u-sse', 'Dra SSE', 'sse@x.com', 0, NULL, 0, 0);
`;

const SESSION_USER = { id: "u-sse", email: "sse@x.com", name: "Dra SSE" };

/** The doctor profile the directory reports for the session user —
 * mutable so a test can simulate an account with no doctor side. */
let doctorProfiles: readonly DoctorProfile[] = [
	{
		doctorId: 1,
		userId: SESSION_USER.id,
		email: SESSION_USER.email,
		displayName: SESSION_USER.name,
		role: "owner",
	},
];

/** Mutable enable-state behind the route gate (createPluginApiRoute). */
const pluginGate = { enabled: true };

/** Cookie "session=sse" authenticates as SESSION_USER; anything else is anonymous. */
const authStub = Auth.of({
	setUserBanned: async () => {},
	updateUser: async () => ({ ok: true as const }),
	deleteUser: async () => {},
	getSession: async (h: Headers) => {
		const cookie = h.get("cookie") ?? "";
		if (!cookie.includes("session=sse")) return null;
		return {
			user: SESSION_USER,
			sessionId: "sess-sse",
			expiresAt: new Date(Date.now() + 3_600_000),
		};
	},
});

const db = makeDb(makeTestD1(DDL));

const infra = Layer.mergeAll(
	Layer.succeed(Db, db),
	Layer.succeed(Auth, authStub),
	makeEventBus(),
	// No producer plugins in this harness — empty ingestion registry.
	Layer.succeed(NotificationIngestions, makeNotificationIngestions([])),
	// Doctor-profile directory: deployed so getDoctorUser can return
	// null for accounts with no profile (the route's session fallback).
	Layer.succeed(DoctorProfiles, {
		listFor: () => Effect.succeed(doctorProfiles),
		claimInvites: () => Effect.succeed(0),
	}),
);

// The runtime must re-export the infra services too: getSessionUser
// resolves Auth through `run`, not just the Notifications service.
const runtime = ManagedRuntime.make(
	Layer.mergeAll(infra, NotificationsLive.pipe(Layer.provide(infra))) as Layer.Layer<
		unknown,
		never,
		never
	>,
);

beforeAll(() => {
	installServerFnRuntime(runtime, authStub, {
		pluginEnabled: async () => pluginGate.enabled,
	});
});

/** Read SSE frames until `needle` shows up or the deadline passes. */
async function readUntil(body: ReadableStream<Uint8Array>, needle: string, ms = 8000) {
	const reader = body.getReader();
	const decoder = new TextDecoder();
	let buf = "";
	const deadline = Date.now() + ms;
	try {
		while (!buf.includes(needle) && Date.now() < deadline) {
			const { done, value } = await reader.read();
			if (done) break;
			buf += decoder.decode(value, { stream: true });
		}
	} finally {
		await reader.cancel().catch(() => {});
	}
	return buf;
}

describe("GET /api/notifications", () => {
	it("answers 404 when the notifications.routes plugin is disabled", async () => {
		pluginGate.enabled = false;
		try {
			serverFnRequestHeaders.current = new Headers({ cookie: "session=sse" });
			const h = handlersOf(NotificationsRoute);
			const res = await h.GET!({
				request: new Request("http://x/api/notifications", {
					headers: { cookie: "session=sse" },
				}),
			} as never);
			expect(res.status).toBe(404);
			expect(await res.json()).toEqual({ error: "not found" });
		} finally {
			pluginGate.enabled = true;
		}
	});

	it("rejects unauthenticated requests", async () => {
		const saved = serverFnRequestHeaders.current;
		serverFnRequestHeaders.current = new Headers();
		try {
			const h = handlersOf(NotificationsRoute);
			const res = await h.GET!({
				request: new Request("http://x/api/notifications"),
			} as never);
			expect(res.status).toBe(401);
		} finally {
			serverFnRequestHeaders.current = saved;
		}
	});

	it("streams the persisted backlog as SSE frames plus heartbeats", async () => {
		await insertNotification(db, {
			userId: SESSION_USER.id,
			kind: "test.ping",
			title: "SSE backlog ping",
		});
		serverFnRequestHeaders.current = new Headers({ cookie: "session=sse" });
		const h = handlersOf(NotificationsRoute);
		const res = await h.GET!({
			request: new Request("http://x/api/notifications", {
				headers: { cookie: "session=sse" },
			}),
		} as never);
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toBe("text/event-stream");
		expect(res.body).toBeTruthy();

		const buf = await readUntil(res.body!, "SSE backlog ping");
		expect(buf).toContain("data: ");
		expect(buf).toContain('"title":"SSE backlog ping"');
		expect(buf).toContain('"read":false');
		// Stream.tick emits a heartbeat immediately, then every 25s — the
		// first `: hb` comment should already be in the buffer.
		expect(buf).toContain(": hb");
	});

	it("streams for a signed-in account with no doctor profile", async () => {
		const saved = doctorProfiles;
		doctorProfiles = [];
		try {
			serverFnRequestHeaders.current = new Headers({ cookie: "session=sse" });
			const h = handlersOf(NotificationsRoute);
			const res = await h.GET!({
				request: new Request("http://x/api/notifications", {
					headers: { cookie: "session=sse" },
				}),
			} as never);
			expect(res.status).toBe(200);
			expect(res.headers.get("content-type")).toBe("text/event-stream");
			expect(res.body).toBeTruthy();

			const buf = await readUntil(res.body!, ": hb");
			expect(buf).toContain(": hb");
		} finally {
			doctorProfiles = saved;
		}
	});
});
