import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { Calendars, type CalendarCredentials } from "@physal/framework/calendar";
import { Principal } from "@physal/framework/authz";
import {
	installServerFnRuntime,
	resetServerFnRuntime,
	sessionUser,
	stubAuth,
} from "@physal/framework/server-fns/testing";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";

import { CalendarIntegrations } from "./calendar.ts";
import { Route as CallbackRoute } from "./api-routes/calendar.google.callback.ts";
import {
	CALENDAR_OAUTH_STATE_COOKIE,
	calendarOAuthStateOwner,
	Route as ConnectRoute,
} from "./api-routes/calendar.google.connect.ts";

const handlersOf = (r: unknown) =>
	(
		r as {
			options: {
				server: { handlers: Record<string, (a: never) => Promise<Response>> };
			};
		}
	).options.server.handlers;

let oauthConfigured = true;
let authorizationUrlFails = false;
let exchangeFails = false;
let currentEmail: string | null = "doc@example.com";
let exchangeCalls: string[];
let completeCalls: string[];
let principalSeen: string | null;

const integrationsStub = CalendarIntegrations.of({
	connection: () => Effect.succeed(null),
	completeOAuth: (ownerId, input) =>
		Effect.gen(function* () {
			const principal = yield* Principal;
			principalSeen = principal?.userId ?? null;
			completeCalls.push(`${ownerId}:${input.provider}:${input.calendarId ?? "primary"}`);
			return {
				id: 1,
				provider: input.provider,
				calendarId: input.calendarId ?? "primary",
				status: "active",
				lastSyncAt: null,
			};
		}),
	importEvents: () => Effect.die(new Error("unused")),
	resolveImportItem: () => Effect.die(new Error("unused")),
});

const calendarsStub = Calendars.of({
	provider: (id) =>
		id !== "google"
			? undefined
			: {
					id: "google",
					...(oauthConfigured
						? {
								oauth: {
									authorizationUrl: ({ state }) => {
										if (authorizationUrlFails) throw new Error("authorization failed");
										return `https://oauth.example/auth?state=${state}`;
									},
									exchangeCode: async (code): Promise<CalendarCredentials> => {
										exchangeCalls.push(code);
										if (exchangeFails) throw new Error("exchange failed");
										return { accessToken: "access", refreshToken: "refresh" };
									},
									refresh: async (credentials) => credentials,
								},
							}
						: {}),
					connect: async () => {
						throw new Error("unused");
					},
				},
	providers: () => ["google"],
});

const runtime = ManagedRuntime.make(
	Layer.mergeAll(
		Layer.succeed(Calendars, calendarsStub),
		Layer.succeed(CalendarIntegrations, integrationsStub),
	) as Layer.Layer<unknown, never, never>,
);

installServerFnRuntime(
	runtime,
	stubAuth(() => sessionUser(currentEmail)),
);

afterAll(() => {
	resetServerFnRuntime();
});

beforeEach(() => {
	oauthConfigured = true;
	authorizationUrlFails = false;
	exchangeFails = false;
	currentEmail = "doc@example.com";
	exchangeCalls = [];
	completeCalls = [];
	principalSeen = null;
});

const connect = async (protocol = "http:") => {
	const res = await handlersOf(ConnectRoute).GET!({
		request: new Request(`${protocol}//x/api/calendar/google/connect`),
	} as never);
	expect(res.status).toBe(302);
	return res;
};

const connectedState = async () => {
	const res = await connect();
	const location = res.headers.get("location");
	expect(location).toContain("https://oauth.example/auth");
	const state = new URL(location!).searchParams.get("state");
	expect(state).toBeTruthy();
	return state!;
};

const stateFor = (ownerId: string) => `state.${encodeURIComponent(ownerId)}`;

const callback = async (query: string, cookie?: string) => {
	const headers: Record<string, string> = {};
	if (cookie !== undefined) headers.cookie = cookie;
	return handlersOf(CallbackRoute).GET!({
		request: new Request(`http://x/api/calendar/google/callback?${query}`, { headers }),
	} as never);
};

describe("google calendar oauth routes", () => {
	it("parses the state owner and rejects malformed state values", () => {
		expect(calendarOAuthStateOwner(stateFor("user@example.com"))).toBe("user@example.com");
		expect(calendarOAuthStateOwner("no-separator")).toBeNull();
		expect(calendarOAuthStateOwner("state.%E0%A4%A")).toBeNull();
	});

	it("connect redirects a doctor to the provider with a signed state cookie", async () => {
		const state = await connectedState();
		expect(state).toMatch(/^[a-f0-9]{48}\..+/);
	});

	it("marks the state cookie secure on https requests", async () => {
		const res = await connect("https:");
		expect(res.headers.get("set-cookie")).toContain("Secure");
	});

	it("rejects anonymous connect requests", async () => {
		currentEmail = null;
		const res = await handlersOf(ConnectRoute).GET!({
			request: new Request("http://x/api/calendar/google/connect"),
		} as never);
		expect(res.status).toBe(401);
		await expect(res.json()).resolves.toEqual({ error: "unauthorized" });
	});

	it("redirects to an unavailable error when oauth client config is absent", async () => {
		oauthConfigured = false;
		const res = await connect();
		expect(res.headers.get("location")).toBe(
			"/portal/doctor/agenda?calendarImport=calendar-unavailable",
		);
	});

	it("redirects to an unavailable error when authorization-url construction fails", async () => {
		authorizationUrlFails = true;
		const res = await connect();
		expect(res.headers.get("location")).toBe(
			"/portal/doctor/agenda?calendarImport=calendar-unavailable",
		);
	});

	it("callback completes oauth as the doctor principal, not system context", async () => {
		const state = await connectedState();
		const res = await callback(
			`state=${encodeURIComponent(state)}&code=code-1`,
			`${CALENDAR_OAUTH_STATE_COOKIE}=${state}`,
		);
		expect(res.status).toBe(302);
		expect(res.headers.get("location")).toBe("/portal/doctor/agenda?calendarImport=connected");
		expect(exchangeCalls).toEqual(["code-1"]);
		expect(completeCalls).toEqual(["id-doc@example.com:google:primary"]);
		expect(principalSeen).toBe("id-doc@example.com");
	});

	it("redirects provider denial and anonymous callbacks without exchanging", async () => {
		expect((await callback("error=access_denied")).headers.get("location")).toBe(
			"/portal/doctor/agenda?calendarImport=denied",
		);
		currentEmail = null;
		expect((await callback("state=x&code=y")).headers.get("location")).toBe(
			"/portal/doctor/agenda?calendarImport=unauthorized",
		);
		expect(exchangeCalls).toEqual([]);
	});

	it("rejects callbacks with missing or malformed state inputs", async () => {
		const state = stateFor("id-doc@example.com");
		const invalid = "/portal/doctor/agenda?calendarImport=invalid-state";
		expect((await callback("code=code-1")).headers.get("location")).toBe(invalid);
		expect(
			(
				await callback(
					`state=${encodeURIComponent(state)}`,
					`${CALENDAR_OAUTH_STATE_COOKIE}=${state}`,
				)
			).headers.get("location"),
		).toBe(invalid);
		expect(
			(
				await callback(
					`state=${encodeURIComponent(state)}&code=code-1`,
					`broken; other=value; ${CALENDAR_OAUTH_STATE_COOKIE}=forged`,
				)
			).headers.get("location"),
		).toBe(invalid);
		expect(
			(await callback(`state=${encodeURIComponent(state)}&code=code-1`)).headers.get("location"),
		).toBe(invalid);
		const otherOwner = stateFor("id-other@example.com");
		expect(
			(
				await callback(
					`state=${encodeURIComponent(otherOwner)}&code=code-1`,
					`${CALENDAR_OAUTH_STATE_COOKIE}=${otherOwner}`,
				)
			).headers.get("location"),
		).toBe(invalid);
		expect(exchangeCalls).toEqual([]);
		expect(completeCalls).toEqual([]);
	});

	it("rejects a callback whose state cookie does not match", async () => {
		const state = await connectedState();
		const res = await callback(
			`state=${encodeURIComponent(state)}&code=code-1`,
			`${CALENDAR_OAUTH_STATE_COOKIE}=forged`,
		);
		expect(res.headers.get("location")).toBe("/portal/doctor/agenda?calendarImport=invalid-state");
		expect(exchangeCalls).toEqual([]);
		expect(completeCalls).toEqual([]);
	});

	it("fails closed when oauth is unavailable at callback time", async () => {
		oauthConfigured = false;
		const state = stateFor("id-doc@example.com");
		const res = await callback(
			`state=${encodeURIComponent(state)}&code=code-1`,
			`${CALENDAR_OAUTH_STATE_COOKIE}=${state}`,
		);
		expect(res.headers.get("location")).toBe("/portal/doctor/agenda?calendarImport=failed");
		expect(exchangeCalls).toEqual([]);
	});

	it("logs exchange failures and redirects to the generic failure outcome", async () => {
		exchangeFails = true;
		const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		try {
			const state = stateFor("id-doc@example.com");
			const res = await callback(
				`state=${encodeURIComponent(state)}&code=code-1`,
				`${CALENDAR_OAUTH_STATE_COOKIE}=${state}`,
			);
			expect(res.headers.get("location")).toBe("/portal/doctor/agenda?calendarImport=failed");
			expect(exchangeCalls).toEqual(["code-1"]);
			expect(errorSpy).toHaveBeenCalledWith(
				"[calendar-callback] oauth completion failed:",
				expect.anything(),
			);
		} finally {
			errorSpy.mockRestore();
		}
	});
});
