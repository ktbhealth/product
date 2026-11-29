import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { EventBus, type EventBusShape, makeEventBus } from "@effect-server-utils/cqrs";
import { Principal } from "@physal/framework/authz";
import {
	Calendars,
	evaluateEventFilter,
	makeCalendarsRegistry,
	overlapWindowFilter,
	type ExternalCalendarEvent,
} from "@ktb/calendar";
import type { FilterExpr } from "@ktb/filters";
import { ConsultationsLive } from "@ktb/consultations";
import { Db } from "@physal/framework/db";
import { makeDb } from "@ktb/app-db/db";
import { makeTestD1 } from "@ktb/app-db/testing";
import {
	appointments,
	calendarConnections,
	patients as patientRows,
	relationTuples,
} from "@ktb/app-db/schema";
import { eq } from "drizzle-orm";
import { Patients, PatientsLive, PatientsQueriesLive } from "@ktb/patients";
import {
	makePlatformAdminGate,
	parsePlatformAdminEmails,
	PlatformAdmin,
} from "@physal/framework/platform";
import { buildPermissions, Permissions } from "@physal/framework/rbac";
import { SecretError, Secrets, secretRefFor, type SecretMeta } from "@physal/framework/vault";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";

import { CalendarIntegrations, CalendarIntegrationsLive } from "./calendar.ts";
import { Appointments, AppointmentsLive } from "./service.ts";

const FIXTURE_SQL = `
INSERT INTO "user" (id, name, email, email_verified, image, banned, created_at, updated_at) VALUES ('u1', 'Dra', 'd@x.com', 0, NULL, 0, 0, 0), ('u2', 'Drb', 'b@x.com', 0, NULL, 0, 0, 0);
INSERT INTO patients (id, owner_id, name, created_at) VALUES (1, 'u1', 'Ana Silva', 0), (2, 'u1', 'Bia Souza', 0), (3, 'u2', 'Ana Silva', 0);
INSERT INTO relation_tuples (object_type, object_id, relation, subject_kind, subject_id, effect, created_at) VALUES
('patient', '1', 'owner', 'user', 'u1', 'allow', 0),
('patient', '2', 'owner', 'user', 'u1', 'allow', 0),
('patient', '3', 'owner', 'user', 'u2', 'allow', 0);
`;

const event = (
	id: string,
	title: string,
	startsAt: Date,
	minutes: number,
	extra: Partial<ExternalCalendarEvent> = {},
): ExternalCalendarEvent => ({
	id,
	calendarId: "primary",
	title,
	startsAt,
	endsAt: new Date(startsAt.getTime() + minutes * 60_000),
	status: "confirmed",
	updatedAt: startsAt,
	...extra,
});

const memorySecrets = () => {
	let seq = 0;
	const values = new Map<string, string>();
	const state = { failPut: false, failPutError: null as unknown, failResolve: false };
	return {
		values,
		state,
		service: Secrets.of({
			list: () => Effect.succeed([]),
			put: (input) =>
				state.failPut
					? Effect.fail(
							(state.failPutError ??
								new SecretError({
									reason: "cipher-unavailable",
									detail: "test put failure",
								})) as never,
						)
					: Effect.sync(() => {
							const id = ++seq;
							values.set(secretRefFor(id), input.value);
							return {
								id,
								scope: `user:${input.userId ?? ""}`,
								tenantId: null,
								name: input.name,
								provider: input.provider ?? null,
								kind: input.kind ?? "generic",
								hint: input.hint ?? null,
								version: 1,
								status: "active",
								kekVersion: null,
								createdBy: null,
								createdAt: new Date(),
								updatedAt: null,
								rotatedAt: null,
							} satisfies SecretMeta;
						}),
			resolve: (ref) =>
				state.failResolve
					? Effect.fail(
							new SecretError({ reason: "cipher-unavailable", detail: "resolve failure" }),
						)
					: Effect.succeed(values.get(ref) ?? null),
			rotate: () => Effect.die(new Error("unused")),
			remove: () => Effect.void,
		}),
	};
};

describe("CalendarIntegrationsLive", () => {
	let runtime: ManagedRuntime.ManagedRuntime<CalendarIntegrations, never>;
	let db: ReturnType<typeof makeDb>;
	let externalEvents: ExternalCalendarEvent[];
	let refreshCalls: string[];
	let refreshFailure: unknown;
	let secretsState: { failPut: boolean; failPutError: unknown; failResolve: boolean };
	let secretValues: Map<string, string>;
	let listEventsFailure: unknown;
	let connectFailure: unknown;

	beforeAll(async () => {
		db = makeDb(makeTestD1(FIXTURE_SQL));
		const busRuntime = ManagedRuntime.make(makeEventBus());
		const bus: EventBusShape = await busRuntime.runPromise(EventBus);
		externalEvents = [];
		refreshCalls = [];
		refreshFailure = null;
		const google = {
			id: "google",
			oauth: {
				authorizationUrl: () => "https://oauth.example/auth",
				exchangeCode: async () => ({ accessToken: "unused" }),
				refresh: async (credentials: { readonly refreshToken?: string }) => {
					refreshCalls.push(credentials.refreshToken ?? "");
					if (refreshFailure !== null) throw refreshFailure;
					return {
						accessToken: "access-refreshed",
						refreshToken: credentials.refreshToken,
						expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
					};
				},
			},
			connect: async () => {
				if (connectFailure !== null) throw connectFailure;
				return {
					provider: "google",
					listEvents: async (_calendarId: string, query?: { filter?: FilterExpr }) => {
						if (listEventsFailure !== null) throw listEventsFailure;
						return query?.filter === undefined
							? externalEvents
							: externalEvents.filter((e) => evaluateEventFilter(query.filter!, e));
					},
					createEvent: async () => {
						throw new Error("unused");
					},
					updateEvent: async () => {
						throw new Error("unused");
					},
					cancelEvent: async () => {},
					syncEvents: async () => ({ events: [], deletedIds: [], nextSyncToken: "1" }),
				};
			},
		};
		const noauth = {
			id: "noauth",
			connect: google.connect,
		};
		const secrets = memorySecrets();
		secretsState = secrets.state;
		secretValues = secrets.values;
		listEventsFailure = null;
		connectFailure = null;
		const infra = Layer.mergeAll(
			Layer.succeed(Db, db),
			Layer.succeed(PlatformAdmin, makePlatformAdminGate(parsePlatformAdminEmails("admin@x.com"))),
			Layer.succeed(Permissions, buildPermissions(db)),
			Layer.succeed(EventBus, bus),
			Layer.succeed(Calendars, makeCalendarsRegistry([google, noauth])),
			Layer.succeed(Secrets, secrets.service),
		);
		const queries = PatientsQueriesLive.pipe(Layer.provide(infra));
		const patients = PatientsLive.pipe(Layer.provide(infra));
		const consults = ConsultationsLive.pipe(Layer.provideMerge(queries), Layer.provideMerge(infra));
		const appointmentsSvc = AppointmentsLive.pipe(
			Layer.provideMerge(consults),
			Layer.provideMerge(queries),
			Layer.provideMerge(infra),
		);
		const services = CalendarIntegrationsLive.pipe(
			Layer.provideMerge(appointmentsSvc),
			Layer.provideMerge(patients),
			Layer.provideMerge(infra),
		);
		runtime = ManagedRuntime.make(services);
	});

	afterAll(() => runtime.dispose());

	const asDoctor = <A, E>(effect: Effect.Effect<A, E, CalendarIntegrations>) =>
		runtime.runPromise(Effect.provideService(effect, Principal, { userId: "u1" }));
	const asDoctor2 = <A, E>(effect: Effect.Effect<A, E, CalendarIntegrations>) =>
		runtime.runPromise(Effect.provideService(effect, Principal, { userId: "u2" }));
	const call = <A, E>(f: (p: CalendarIntegrations["Service"]) => Effect.Effect<A, E>) =>
		Effect.flatMap(CalendarIntegrations, f);

	it("stores OAuth material in the vault and exposes only connection metadata", async () => {
		const connection = await asDoctor(
			call((p) =>
				p.completeOAuth("u1", {
					provider: "google",
					calendarId: "primary",
					credentials: { accessToken: "access", refreshToken: "refresh" },
				}),
			),
		);
		expect(connection).toMatchObject({
			provider: "google",
			calendarId: "primary",
			status: "active",
		});
		expect(JSON.stringify(connection)).not.toContain("refresh");
		expect(await asDoctor(call((p) => p.connection("u1", "google", "primary")))).toMatchObject({
			id: connection.id,
		});
	});

	it("imports confident patient matches once and returns unmatched events for review", async () => {
		const base = new Date(Date.now() + 24 * 60 * 60 * 1000);
		externalEvents = [
			event("evt-ana", "Consulta Ana Silva", base, 30),
			event("evt-personal", "Lunch with family", new Date(base.getTime() + 60 * 60_000), 30),
			event("evt-mariana", "Consulta Mariana", new Date(base.getTime() + 90 * 60_000), 30),
			event("evt-allday", "Conference", new Date(base.getTime() + 2 * 60 * 60_000), 60, {
				allDay: true,
			}),
		];
		await asDoctor(
			call((p) =>
				p.completeOAuth("u1", {
					provider: "google",
					calendarId: "primary",
					credentials: { accessToken: "access", refreshToken: "refresh" },
				}),
			),
		);
		const input = {
			provider: "google",
			calendarId: "primary",
			filter: overlapWindowFilter(
				new Date(base.getTime() - 60_000),
				new Date(base.getTime() + 4 * 60 * 60_000),
			),
		};
		const first = await asDoctor(call((p) => p.importEvents("u1", input)));
		expect(first.imported).toBe(1);
		expect(first.review.map((item) => item.externalEventId).sort()).toEqual([
			"evt-allday",
			"evt-mariana",
			"evt-personal",
		]);
		const rows = await db
			.select()
			.from(appointments)
			.where(eq(appointments.externalEventId, "evt-ana"));
		expect(rows[0]).toMatchObject({
			patientId: 1,
			externalProvider: "google",
			externalCalendarId: "primary",
			syncState: "synced",
		});

		const second = await asDoctor(call((p) => p.importEvents("u1", input)));
		expect(second).toMatchObject({ imported: 0, existing: 1 });
	});

	it("defaults to the current month when no filter is given", async () => {
		const now = new Date();
		const inside = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 15, 14));
		const outside = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 2, 15, 14));
		externalEvents = [
			event("evt-in-month", "Consulta Ana Silva", inside, 30),
			event("evt-out-month", "Consulta Bia Souza", outside, 30),
		];
		await asDoctor(
			call((p) =>
				p.completeOAuth("u1", {
					provider: "google",
					calendarId: "primary",
					credentials: { accessToken: "access", refreshToken: "refresh" },
				}),
			),
		);
		const result = await asDoctor(
			call((p) => p.importEvents("u1", { provider: "google", calendarId: "primary" })),
		);
		expect(result.imported + result.review.length + result.existing).toBe(1);
		const all = [...result.review.map((item) => item.externalEventId)];
		expect(all).not.toContain("evt-out-month");
	});

	it("dedupes external event identity per owner, not globally across doctors", async () => {
		const base = new Date(Date.now() + 96 * 60 * 60 * 1000);
		externalEvents = [event("evt-shared-alias", "Consulta Ana Silva", base, 30)];
		for (const [as, owner] of [
			[asDoctor, "u1"],
			[asDoctor2, "u2"],
		] as const) {
			await as(
				call((p) =>
					p.completeOAuth(owner, {
						provider: "google",
						calendarId: "primary",
						credentials: { accessToken: "access", refreshToken: "refresh" },
					}),
				),
			);
		}
		const input = {
			provider: "google",
			calendarId: "primary",
			filter: overlapWindowFilter(
				new Date(base.getTime() - 60_000),
				new Date(base.getTime() + 60 * 60_000),
			),
		};
		expect((await asDoctor(call((p) => p.importEvents("u1", input)))).imported).toBe(1);
		const secondDoctor = await asDoctor2(call((p) => p.importEvents("u2", input)));
		expect(secondDoctor).toMatchObject({ imported: 1, existing: 0 });
		const rows = await db
			.select({ ownerId: appointments.ownerId })
			.from(appointments)
			.where(eq(appointments.externalEventId, "evt-shared-alias"));
		expect(rows.map((row) => row.ownerId).sort()).toEqual(["u1", "u2"]);
	});

	it("refreshes expired OAuth credentials before reading provider events", async () => {
		const base = new Date(Date.now() + 72 * 60 * 60 * 1000);
		externalEvents = [event("evt-refresh", "Consulta Ana Silva", base, 30)];
		await asDoctor(
			call((p) =>
				p.completeOAuth("u1", {
					provider: "google",
					calendarId: "primary",
					credentials: {
						accessToken: "expired",
						refreshToken: "refresh-me",
						expiresAt: new Date(Date.now() - 60_000).toISOString(),
					},
				}),
			),
		);
		const result = await asDoctor(
			call((p) =>
				p.importEvents("u1", {
					provider: "google",
					calendarId: "primary",
					filter: overlapWindowFilter(
						new Date(base.getTime() - 60_000),
						new Date(base.getTime() + 60 * 60_000),
					),
				}),
			),
		);
		expect(result.imported).toBe(1);
		expect(refreshCalls).toContain("refresh-me");
	});

	it("marks the connection errored when OAuth refresh fails", async () => {
		const base = new Date(Date.now() + 120 * 60 * 60 * 1000);
		const calendarId = "refresh-error";
		await asDoctor(
			call((p) =>
				p.completeOAuth("u1", {
					provider: "google",
					calendarId,
					credentials: {
						accessToken: "expired",
						refreshToken: "refresh-broken",
						expiresAt: new Date(Date.now() - 60_000).toISOString(),
					},
				}),
			),
		);
		refreshFailure = new Error("invalid_grant");
		try {
			const failure = await asDoctor(
				call((p) =>
					p.importEvents("u1", {
						provider: "google",
						calendarId,
						filter: overlapWindowFilter(
							new Date(base.getTime() - 60_000),
							new Date(base.getTime() + 60 * 60_000),
						),
					}),
				),
			).then(
				() => {
					throw new Error("expected import to fail");
				},
				(error: unknown) => error,
			);
			expect(failure).toMatchObject({ reason: "provider-error" });
			const rows = await db
				.select()
				.from(calendarConnections)
				.where(eq(calendarConnections.externalCalendarId, calendarId));
			expect(rows[0]?.status).toBe("error");
		} finally {
			refreshFailure = null;
		}
	});

	it("fails the import when refreshed credentials cannot be persisted", async () => {
		const base = new Date(Date.now() + 144 * 60 * 60 * 1000);
		const calendarId = "refresh-persist-error";
		await asDoctor(
			call((p) =>
				p.completeOAuth("u1", {
					provider: "google",
					calendarId,
					credentials: {
						accessToken: "expired",
						refreshToken: "refresh-unpersisted",
						expiresAt: new Date(Date.now() - 60_000).toISOString(),
					},
				}),
			),
		);
		secretsState.failPut = true;
		try {
			const failure = await asDoctor(
				call((p) =>
					p.importEvents("u1", {
						provider: "google",
						calendarId,
						filter: overlapWindowFilter(
							new Date(base.getTime() - 60_000),
							new Date(base.getTime() + 60 * 60_000),
						),
					}),
				),
			).then(
				() => {
					throw new Error("expected import to fail");
				},
				(error: unknown) => error,
			);
			expect(failure).toMatchObject({ reason: "unavailable" });
			expect((failure as { detail?: string }).detail).toContain("cipher-unavailable");
		} finally {
			secretsState.failPut = false;
		}
	});

	it("reports overlap as a per-event conflict instead of failing the import", async () => {
		const base = new Date(Date.now() + 48 * 60 * 60 * 1000);
		externalEvents = [event("evt-bia", "Consulta Bia Souza", base, 30)];
		await asDoctor(
			call((p) =>
				p.completeOAuth("u1", {
					provider: "google",
					calendarId: "primary",
					credentials: { accessToken: "access", refreshToken: "refresh" },
				}),
			),
		);
		await db.insert(appointments).values({
			ownerId: "u1",
			patientId: 2,
			startsAt: base,
			durationMin: 30,
			status: "scheduled",
			reminderSentAt: null,
			consultationId: null,
			createdAt: new Date(),
		});
		const result = await asDoctor(
			call((p) =>
				p.importEvents("u1", {
					provider: "google",
					calendarId: "primary",
					filter: overlapWindowFilter(
						new Date(base.getTime() - 60_000),
						new Date(base.getTime() + 60 * 60_000),
					),
				}),
			),
		);
		expect(result).toMatchObject({ imported: 0 });
		expect(result.conflicts).toEqual([
			{ externalEventId: "evt-bia", conflictingId: expect.any(Number) },
		]);
	});

	it("covers connection lookup, setup validation, and vault write failures", async () => {
		expect(await asDoctor(call((p) => p.connection("u1", "google", "missing")))).toBeNull();
		const unknown = await asDoctor(
			call((p) =>
				p.completeOAuth("u1", {
					provider: "unknown",
					calendarId: "x",
					credentials: { accessToken: "a" },
				}),
			),
		).then(
			() => null,
			(e: unknown) => e,
		);
		expect(unknown).toMatchObject({ reason: "unavailable", detail: "provider not registered" });
		secretsState.failPut = true;
		try {
			const failure = await asDoctor(
				call((p) =>
					p.completeOAuth("u1", {
						provider: "google",
						calendarId: "put-fails",
						credentials: { accessToken: "a" },
					}),
				),
			).then(
				() => null,
				(e: unknown) => e,
			);
			expect(failure).toMatchObject({ reason: "unavailable" });
		} finally {
			secretsState.failPut = false;
		}
	});

	it("rejects missing connections and unregistered stored providers", async () => {
		const base = new Date(Date.now() + 200 * 60 * 60 * 1000);
		const filter = overlapWindowFilter(base, new Date(base.getTime() + 60_000));
		const missing = await asDoctor(
			call((p) => p.importEvents("u1", { provider: "google", calendarId: "validation", filter })),
		).then(
			() => null,
			(e: unknown) => e,
		);
		expect(missing).toMatchObject({ reason: "not-connected" });
		await db.insert(calendarConnections).values({
			ownerId: "u1",
			tenantId: null,
			provider: "ghost",
			externalCalendarId: "ghost-calendar",
			credentialRef: "vault:missing",
			status: "active",
			createdAt: new Date(),
		});
		const ghost = await asDoctor(
			call((p) =>
				p.importEvents("u1", {
					provider: "ghost",
					calendarId: "ghost-calendar",
					filter,
				}),
			),
		).then(
			() => null,
			(e: unknown) => e,
		);
		expect(ghost).toMatchObject({ reason: "unavailable", detail: "provider not registered" });
	});

	it("fails closed for unreadable, malformed, and non-object credentials", async () => {
		const connect = async (calendarId: string) => {
			await asDoctor(
				call((p) =>
					p.completeOAuth("u1", {
						provider: "google",
						calendarId,
						credentials: { accessToken: "access" },
					}),
				),
			);
			const rows = await db
				.select()
				.from(calendarConnections)
				.where(eq(calendarConnections.externalCalendarId, calendarId));
			return rows[0]!;
		};
		const importFailure = async (calendarId: string) => {
			const base = new Date(Date.now() + 210 * 60 * 60 * 1000);
			return asDoctor(
				call((p) =>
					p.importEvents("u1", {
						provider: "google",
						calendarId,
						filter: overlapWindowFilter(base, new Date(base.getTime() + 60_000)),
					}),
				),
			).then(
				() => null,
				(e: unknown) => e,
			);
		};
		const unresolved = await connect("unresolved-secret");
		secretValues.delete(unresolved.credentialRef);
		expect(await importFailure("unresolved-secret")).toMatchObject({
			reason: "invalid-credentials",
		});
		const malformed = await connect("malformed-secret");
		secretValues.set(malformed.credentialRef, "not-json");
		expect(await importFailure("malformed-secret")).toMatchObject({
			reason: "invalid-credentials",
		});
		const primitive = await connect("primitive-secret");
		secretValues.set(primitive.credentialRef, "null");
		expect(await importFailure("primitive-secret")).toMatchObject({
			reason: "invalid-credentials",
		});
		secretsState.failResolve = true;
		try {
			const row = await connect("resolve-fails");
			secretValues.set(row.credentialRef, JSON.stringify({ accessToken: "access" }));
			expect(await importFailure("resolve-fails")).toMatchObject({ reason: "invalid-credentials" });
		} finally {
			secretsState.failResolve = false;
		}
	});

	it("fails expired connections without oauth and provider connect/list failures", async () => {
		const base = new Date(Date.now() + 220 * 60 * 60 * 1000);
		await asDoctor(
			call((p) =>
				p.completeOAuth("u1", {
					provider: "noauth",
					calendarId: "no-oauth",
					credentials: {
						accessToken: "old",
						refreshToken: "r",
						expiresAt: new Date(Date.now() - 1).toISOString(),
					},
				}),
			),
		);
		const noOauth = await asDoctor(
			call((p) =>
				p.importEvents("u1", {
					provider: "noauth",
					calendarId: "no-oauth",
					filter: overlapWindowFilter(base, new Date(base.getTime() + 60_000)),
				}),
			),
		).then(
			() => null,
			(e: unknown) => e,
		);
		expect(noOauth).toMatchObject({ reason: "invalid-credentials" });
		await asDoctor(
			call((p) =>
				p.completeOAuth("u1", {
					provider: "google",
					calendarId: "provider-failures",
					credentials: { accessToken: "access" },
				}),
			),
		);
		connectFailure = "connect exploded";
		const connectError = await asDoctor(
			call((p) =>
				p.importEvents("u1", {
					provider: "google",
					calendarId: "provider-failures",
					filter: overlapWindowFilter(base, new Date(base.getTime() + 60_000)),
				}),
			),
		).then(
			() => null,
			(e: unknown) => e,
		);
		expect(connectError).toMatchObject({ reason: "provider-error" });
		connectFailure = null;
		listEventsFailure = new Error("list exploded");
		const listError = await asDoctor(
			call((p) =>
				p.importEvents("u1", {
					provider: "google",
					calendarId: "provider-failures",
					filter: overlapWindowFilter(base, new Date(base.getTime() + 60_000)),
				}),
			),
		).then(
			() => null,
			(e: unknown) => e,
		);
		expect(listError).toMatchObject({ reason: "provider-error" });
		listEventsFailure = null;
	});

	it("handles empty, cancelled, ambiguous, and etag-carrying events", async () => {
		await db
			.insert(calendarConnections)
			.values({
				ownerId: "u1",
				tenantId: null,
				provider: "google",
				externalCalendarId: "event-cases",
				credentialRef: "vault:event-cases",
				status: "active",
				createdAt: new Date(),
			})
			.onConflictDoNothing();
		const base = new Date(Date.now() + 230 * 60 * 60 * 1000);
		externalEvents = [];
		await asDoctor(
			call((p) =>
				p.completeOAuth("u1", {
					provider: "google",
					calendarId: "event-cases",
					credentials: { accessToken: "access" },
				}),
			),
		);
		const empty = await asDoctor(
			call((p) =>
				p.importEvents("u1", {
					provider: "google",
					calendarId: "event-cases",
					filter: overlapWindowFilter(base, new Date(base.getTime() + 60_000)),
				}),
			),
		);
		expect(empty).toMatchObject({ imported: 0, existing: 0, skipped: 0 });
		externalEvents = [
			event("evt-cancelled", "Cancelled", base, 30, { status: "cancelled" }),
			event("evt-ambiguous", "Consulta Ana Silva", new Date(base.getTime() + 30 * 60_000), 30),
			event("evt-etag", "Consulta Bia Souza", new Date(base.getTime() + 90 * 60_000), 30, {
				etag: "e1",
			}),
		];
		// The fixture has only one visible Ana for u1. Add a second one for the ambiguity branch.
		await db
			.insert(patientRows)
			.values({ id: 9, ownerId: "u1", name: "Ana Silva", createdAt: new Date(0) });
		await db.insert(relationTuples).values({
			objectType: "patient",
			objectId: "9",
			relation: "owner",
			subjectKind: "user",
			subjectId: "u1",
			effect: "allow",
			createdAt: new Date(0),
		});
		const result = await asDoctor(
			call((p) =>
				p.importEvents("u1", {
					provider: "google",
					calendarId: "event-cases",
					filter: overlapWindowFilter(
						new Date(base.getTime() - 60_000),
						new Date(base.getTime() + 3 * 60 * 60_000),
					),
				}),
			),
		);
		expect(result.review.map((r) => r.reason).sort()).toEqual(["ambiguous-patient", "cancelled"]);
		expect(result.imported).toBe(1);
	});

	it("resolves review items into created and conflict outcomes and propagates other failures", async () => {
		const startsAt = new Date(Date.now() + 240 * 60 * 60 * 1000);
		const created = await asDoctor(
			call((p) =>
				p.resolveImportItem("u1", {
					provider: "google",
					externalEventId: "resolve-created",
					startsAt,
					endsAt: new Date(startsAt.getTime() + 30 * 60_000),
					patientId: 1,
				}),
			),
		);
		expect(created).toEqual({ status: "created" });
		const conflict = await asDoctor(
			call((p) =>
				p.resolveImportItem("u1", {
					provider: "google",
					externalEventId: "resolve-conflict",
					startsAt,
					endsAt: new Date(startsAt.getTime() + 30 * 60_000),
					patientId: 1,
				}),
			),
		);
		expect(conflict).toMatchObject({ status: "conflict", conflictingId: expect.any(Number) });
		const forbidden = await asDoctor(
			call((p) =>
				p.resolveImportItem("u1", {
					provider: "google",
					externalEventId: "resolve-forbidden",
					startsAt: new Date(startsAt.getTime() + 60 * 60_000),
					endsAt: new Date(startsAt.getTime() + 90 * 60_000),
					patientId: 999,
				}),
			),
		).then(
			() => null,
			(e: unknown) => e,
		);
		expect(forbidden).toMatchObject({ _tag: "Forbidden" });
	});

	it("resolveImportItem is idempotent for the same provider event", async () => {
		const startsAt = new Date(Date.now() + 360 * 60 * 60 * 1000);
		const input = {
			provider: "google",
			externalEventId: "resolve-idem",
			startsAt,
			endsAt: new Date(startsAt.getTime() + 30 * 60_000),
			patientId: 1,
		};
		const first = await asDoctor(call((p) => p.resolveImportItem("u1", input)));
		expect(first).toEqual({ status: "created" });
		// A retry/double-submit resolves to the existing row instead of
		// minting a duplicate appointment for the same calendar event.
		const second = await asDoctor(call((p) => p.resolveImportItem("u1", input)));
		expect(second).toEqual({ status: "existing" });
	});

	it("uses the primary calendar when callers omit calendarId", async () => {
		const connection = await asDoctor(
			call((p) =>
				p.completeOAuth("u1", {
					provider: "google",
					credentials: { accessToken: "access" },
				}),
			),
		);
		expect(connection.calendarId).toBe("primary");
		const base = new Date(Date.now() + 250 * 60 * 60 * 1000);
		const result = await asDoctor(
			call((p) =>
				p.importEvents("u1", {
					provider: "google",
					filter: overlapWindowFilter(base, new Date(base.getTime() + 60_000)),
				}),
			),
		);
		expect(result).toMatchObject({ imported: 0 });
	});

	it("formats object and primitive vault failures without leaking structure", async () => {
		for (const [calendarId, failure] of [
			["put-object", { reason: "vault" }],
			["put-primitive", "put exploded"],
		] as const) {
			secretsState.failPut = true;
			secretsState.failPutError = failure;
			const error = await asDoctor(
				call((p) =>
					p.completeOAuth("u1", {
						provider: "google",
						calendarId,
						credentials: { accessToken: "access" },
					}),
				),
			).then(
				() => null,
				(e: unknown) => e,
			);
			expect(error).toMatchObject({ reason: "unavailable" });
			expect((error as { detail?: string }).detail).toContain(
				typeof failure === "string" ? "put exploded" : "vault:",
			);
			secretsState.failPut = false;
			secretsState.failPutError = null;
		}
	});

	it("fails closed when the vault service is not composed", async () => {
		const provider = {
			id: "google",
			connect: async () => {
				throw new Error("unused");
			},
		} as never;
		const infra = Layer.mergeAll(
			Layer.succeed(Db, db),
			Layer.succeed(Calendars, makeCalendarsRegistry([provider])),
			Layer.succeed(Appointments, {} as never),
			Layer.succeed(Patients, {} as never),
		);
		const services = CalendarIntegrationsLive.pipe(Layer.provideMerge(infra));
		const noSecretsRuntime = ManagedRuntime.make(services);
		try {
			const failure = await noSecretsRuntime
				.runPromise(
					Effect.provideService(
						call((p) =>
							p.completeOAuth("u1", {
								provider: "google",
								credentials: { accessToken: "access" },
							}),
						),
						Principal,
						{ userId: "u1" },
					),
				)
				.then(
					() => null,
					(e: unknown) => e,
				);
			expect(failure).toMatchObject({ reason: "unavailable", detail: "vault secrets unavailable" });
		} finally {
			await noSecretsRuntime.dispose();
		}
	});
});
