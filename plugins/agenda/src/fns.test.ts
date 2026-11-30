import { describe, expect, it, vi } from "vitest";

import * as Effect from "effect/Effect";

import { Forbidden } from "@physal/framework/authz";

const mocks = vi.hoisted(() => ({
	ensureDoctorUser: vi.fn<() => Promise<{ id: string }>>(async () => ({ id: "u1" })),
	runAs: vi.fn<(user: unknown, effect: unknown) => Promise<unknown>>(async () => ({
		ok: true as const,
	})),
}));

// Same fake as patients/fns.test.ts: handlers run as plain async fns
// and the validator is applied to the incoming `data`.
vi.mock("@tanstack/react-start", () => ({
	createServerFn: () => {
		let validate: ((value: unknown) => unknown) | undefined;
		const api = {
			validator: (fn: (value: unknown) => unknown) => {
				validate = fn;
				return api;
			},
			handler: (h: (arg: { data: unknown }) => unknown) => async (call: { data?: unknown }) =>
				h({ data: validate === undefined ? call?.data : validate(call?.data) }),
		};
		return api;
	},
}));
vi.mock("@physal/framework/server-fns", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@physal/framework/server-fns")>();
	return {
		...actual,
		ensureDoctorUser: mocks.ensureDoctorUser,
		runAs: mocks.runAs,
		forbiddenTo: actual.forbiddenTo,
		...actual.serverFnHandlerMocks(),
	};
});

import { AppointmentConflict, Appointments } from "./service.ts";
import { CalendarIntegrationError, CalendarIntegrations } from "./calendar.ts";
import {
	calendarConnectionFn,
	createAppointmentFn,
	importGoogleCalendarFn,
	listAppointmentsFn,
	resolveCalendarImportItemFn,
	setAppointmentStatusFn,
	startAppointmentFn,
	updateAppointmentFn,
} from "./fns.ts";

/** `runAs` executes the effect against a stub Appointments service. */
const runEffects = (impl: Partial<Appointments["Service"]>) => {
	mocks.runAs.mockImplementation(async (_user, effect) =>
		Effect.runPromise(
			(effect as Effect.Effect<unknown>).pipe(
				Effect.provideService(Appointments, Appointments.of(impl as Appointments["Service"])),
			),
		),
	);
};

/** `runAs` executes the effect against a stub CalendarIntegrations service. */
const runCalendarEffects = (impl: Partial<CalendarIntegrations["Service"]>) => {
	mocks.runAs.mockImplementation(async (_user, effect) =>
		Effect.runPromise(
			(effect as Effect.Effect<unknown>).pipe(
				Effect.provideService(
					CalendarIntegrations,
					CalendarIntegrations.of(impl as CalendarIntegrations["Service"]),
				),
			),
		),
	);
};

const row = { id: 5, ownerId: "u1", patientId: 1 };

describe("createAppointmentFn", () => {
	it("decodes ISO and epoch startsAt into a Date before the schema", async () => {
		runEffects({ create: () => Effect.succeed(row as never) });
		const iso = (await createAppointmentFn({
			data: { patientId: 1, startsAt: "2030-01-01T10:00:00Z" },
		})) as { ok: boolean };
		expect(iso.ok).toBe(true);
		const epoch = (await createAppointmentFn({
			data: { patientId: 1, startsAt: 1893453600000 },
		})) as { ok: boolean };
		expect(epoch.ok).toBe(true);
	});

	it("collapses service denial to { ok: false }", async () => {
		runEffects({
			create: () => Effect.fail(new Forbidden({ path: "appointment.create" })),
		});
		const out = (await createAppointmentFn({
			data: { patientId: 1, startsAt: new Date(0) },
		})) as { ok: boolean };
		expect(out).toEqual({ ok: false });
	});

	it("reports a double-booking as { ok: false, reason: 'conflict' }", async () => {
		runEffects({
			create: () => Effect.fail(new AppointmentConflict({ conflictingId: 3 })),
		});
		expect(await createAppointmentFn({ data: { patientId: 1, startsAt: new Date(0) } })).toEqual({
			ok: false,
			reason: "conflict",
			conflictingId: 3,
		});
	});

	it("collapses a null service row to { ok: false }", async () => {
		runEffects({ create: () => Effect.succeed(null as never) });
		const out = (await createAppointmentFn({
			data: { patientId: 1, startsAt: new Date(0) },
		})) as { ok: boolean };
		expect(out).toEqual({ ok: false });
	});

	it("rejects malformed wire input before the handler runs", async () => {
		await expect(
			createAppointmentFn({ data: { startsAt: "not-a-date", patientId: "x" } }),
		).rejects.toThrow(/./);
		await expect(createAppointmentFn({ data: { patientId: 1 } })).rejects.toThrow(/./);
	});

	it("rejects out-of-bounds durationMin and oversized notes", async () => {
		runEffects({ create: () => Effect.succeed(row as never) });
		for (const durationMin of [0, -30, 1.5, 1441, 1e9]) {
			await expect(
				createAppointmentFn({ data: { patientId: 1, startsAt: new Date(0), durationMin } }),
			).rejects.toThrow(/./);
		}
		await expect(
			createAppointmentFn({
				data: { patientId: 1, startsAt: new Date(0), note: "x".repeat(2001) },
			}),
		).rejects.toThrow(/./);
		// Boundary values still decode and reach the service.
		expect(
			await createAppointmentFn({
				data: {
					patientId: 1,
					startsAt: new Date(0),
					durationMin: 1440,
					note: "x".repeat(2000),
				},
			}),
		).toEqual({ ok: true, appointment: row });
	});

	it("passes non-object wire values through the normalizer untouched", async () => {
		await expect(createAppointmentFn({ data: "junk" })).rejects.toThrow(/./);
	});
});

describe("updateAppointmentFn", () => {
	it("strips id from the patch and forwards the rest", async () => {
		let seen: unknown;
		runEffects({
			update: (_o: string, _id: number, patch: unknown) => {
				seen = patch;
				return Effect.succeed(row as never);
			},
		});
		const out = (await updateAppointmentFn({
			data: { id: 5, startsAt: "2030-01-01T10:00:00Z", note: "x" },
		})) as { ok: boolean };
		expect(out.ok).toBe(true);
		expect(seen).toMatchObject({ note: "x" });
		expect((seen as Record<string, unknown>).startsAt).toBeInstanceOf(Date);
		expect((seen as Record<string, unknown>).id).toBeUndefined();
	});

	it("collapses denial and missing rows", async () => {
		runEffects({
			update: () => Effect.fail(new Forbidden({ path: "appointment.update" })),
		});
		expect((await updateAppointmentFn({ data: { id: 5, note: null } })) as { ok: boolean }).toEqual(
			{ ok: false },
		);
	});

	it("keeps the conflict reason for a double-booking", async () => {
		runEffects({
			update: () => Effect.fail(new AppointmentConflict({ conflictingId: 9 })),
		});
		expect(await updateAppointmentFn({ data: { id: 5, startsAt: new Date(0) } })).toEqual({
			ok: false,
			reason: "conflict",
			conflictingId: 9,
		});
	});
});

describe("setAppointmentStatusFn", () => {
	it("accepts only declared statuses", async () => {
		runEffects({ setStatus: () => Effect.succeed(row as never) });
		expect(
			(await setAppointmentStatusFn({ data: { id: 5, status: "confirmed" } })) as {
				ok: boolean;
			},
		).toEqual({ ok: true, appointment: row });
		await expect(setAppointmentStatusFn({ data: { id: 5, status: "bogus" } })).rejects.toThrow(/./);
	});

	it("collapses denial to { ok: false }", async () => {
		runEffects({
			setStatus: () => Effect.fail(new Forbidden({ path: "appointment.update" })),
		});
		expect(
			(await setAppointmentStatusFn({ data: { id: 5, status: "cancelled" } })) as {
				ok: boolean;
			},
		).toEqual({ ok: false });
	});
});

describe("startAppointmentFn", () => {
	it("returns the consultation id on success", async () => {
		runEffects({
			start: () => Effect.succeed({ appointment: row, consultationId: 42 } as never),
		});
		expect(await startAppointmentFn({ data: { id: 5 } })).toEqual({
			ok: true,
			consultationId: 42,
		});
	});

	it("collapses nulls and denial to { ok: false }", async () => {
		runEffects({ start: () => Effect.succeed(null as never) });
		expect(await startAppointmentFn({ data: { id: 5 } })).toEqual({ ok: false });
		runEffects({
			start: () => Effect.fail(new Forbidden({ path: "appointment.update" })),
		});
		expect(await startAppointmentFn({ data: { id: 5 } })).toEqual({ ok: false });
	});
});

describe("listAppointmentsFn", () => {
	const day = 86_400_000;

	it("lists the range for the acting doctor, decoding wire dates", async () => {
		let seen: unknown;
		runEffects({
			list: (_owner: string, range: unknown) => {
				seen = range;
				return Effect.succeed([row] as never);
			},
		});
		expect(
			await listAppointmentsFn({ data: { from: "2030-01-01T00:00:00Z", to: 1893542400000 } }),
		).toEqual({ ok: true, appointments: [row] });
		expect((seen as { from: Date }).from).toBeInstanceOf(Date);
		expect((seen as { to: Date }).to).toBeInstanceOf(Date);
	});

	it("refuses inverted and over-wide ranges before touching the service", async () => {
		mocks.ensureDoctorUser.mockClear();
		expect(await listAppointmentsFn({ data: { from: new Date(day), to: new Date(0) } })).toEqual({
			ok: false,
		});
		expect(
			await listAppointmentsFn({ data: { from: new Date(0), to: new Date(63 * day) } }),
		).toEqual({ ok: false });
		expect(mocks.ensureDoctorUser).not.toHaveBeenCalled();
	});

	it("collapses denial to { ok: false } and rejects malformed input", async () => {
		runEffects({ list: () => Effect.fail(new Forbidden({ path: "appointment.read" })) });
		expect(await listAppointmentsFn({ data: { from: new Date(0), to: new Date(day) } })).toEqual({
			ok: false,
		});
		await expect(listAppointmentsFn({ data: { from: "nope" } })).rejects.toThrow(/./);
		await expect(listAppointmentsFn({ data: null })).rejects.toThrow(/./);
	});
});

describe("calendar import fns", () => {
	const card = {
		id: 1,
		provider: "google",
		calendarId: "primary",
		status: "active",
		lastSyncAt: null,
	};

	it("returns only connection metadata for the acting doctor", async () => {
		let seen: unknown;
		runCalendarEffects({
			connection: (owner: string, provider: string, calendarId?: string) => {
				seen = [owner, provider, calendarId];
				return Effect.succeed(card);
			},
		});
		expect(await calendarConnectionFn()).toEqual({ ok: true, connection: card });
		expect(seen).toEqual(["u1", "google", "primary"]);
	});

	it("passes the filter AST through to the domain and returns the import result", async () => {
		let seen: unknown;
		const result = { imported: 1, existing: 2, skipped: 3, review: [], conflicts: [] };
		runCalendarEffects({
			importEvents: (_owner: string, input: unknown) => {
				seen = input;
				return Effect.succeed(result);
			},
		});
		const filter = {
			op: "and" as const,
			args: [
				{ op: "gt" as const, field: "endsAt", value: "2030-01-01T00:00:00.000Z" },
				{ op: "contains" as const, field: "text", value: "consulta" },
			],
		};
		expect(await importGoogleCalendarFn({ data: { filter } })).toEqual({ ok: true, result });
		expect((seen as { filter: unknown }).filter).toEqual(filter);
	});

	it("omits the filter key entirely when none is sent — the domain default applies", async () => {
		let seen: unknown;
		const result = { imported: 0, existing: 0, skipped: 0, review: [], conflicts: [] };
		runCalendarEffects({
			importEvents: (_owner: string, input: unknown) => {
				seen = input;
				return Effect.succeed(result);
			},
		});
		expect(await importGoogleCalendarFn({ data: {} })).toEqual({ ok: true, result });
		expect("filter" in (seen as object)).toBe(false);
	});

	it("treats a missing payload as the empty filter input", async () => {
		let seen: unknown;
		const result = { imported: 0, existing: 0, skipped: 0, review: [], conflicts: [] };
		runCalendarEffects({
			importEvents: (_owner: string, input: unknown) => {
				seen = input;
				return Effect.succeed(result);
			},
		});
		expect(await importGoogleCalendarFn()).toEqual({ ok: true, result });
		expect("filter" in (seen as object)).toBe(false);
	});

	it("rejects a malformed filter at the wire boundary", async () => {
		mocks.runAs.mockClear();
		await expect(
			importGoogleCalendarFn({ data: { filter: { op: "xor", args: [] } } }),
		).rejects.toThrow();
		expect(mocks.runAs).not.toHaveBeenCalled();
	});

	it("maps a missing connection to the reconnect reason", async () => {
		runCalendarEffects({
			importEvents: () => Effect.fail(new CalendarIntegrationError({ reason: "not-connected" })),
		});
		expect(await importGoogleCalendarFn({ data: {} })).toEqual({
			ok: false,
			reason: "not-connected",
		});
	});

	it("maps provider and availability failures to stable reasons", async () => {
		runCalendarEffects({
			importEvents: () => Effect.fail(new CalendarIntegrationError({ reason: "provider-error" })),
		});
		expect(await importGoogleCalendarFn({ data: {} })).toEqual({
			ok: false,
			reason: "provider-error",
		});
		runCalendarEffects({
			importEvents: () =>
				Effect.fail(new CalendarIntegrationError({ reason: "invalid-credentials" })),
		});
		expect(await importGoogleCalendarFn({ data: {} })).toEqual({
			ok: false,
			reason: "unavailable",
		});
	});

	it("normalizes and forwards a review-item resolution", async () => {
		let seen: unknown;
		runCalendarEffects({
			resolveImportItem: (_owner: string, input: unknown) => {
				seen = input;
				return Effect.succeed({ status: "created" as const });
			},
		});
		expect(
			await resolveCalendarImportItemFn({
				data: {
					externalEventId: "evt-1",
					startsAt: "2030-01-01T10:00:00Z",
					endsAt: 1893455400000,
					patientId: 1,
				},
			}),
		).toEqual({ ok: true, result: { status: "created" } });
		expect((seen as { startsAt: Date }).startsAt).toBeInstanceOf(Date);
		expect((seen as { endsAt: Date }).endsAt).toBeInstanceOf(Date);
	});

	it("collapses resolution failures and rejects malformed input", async () => {
		runCalendarEffects({
			resolveImportItem: () =>
				Effect.fail(new CalendarIntegrationError({ reason: "not-connected" })),
		});
		expect(
			await resolveCalendarImportItemFn({
				data: {
					externalEventId: "evt-1",
					startsAt: new Date(0),
					endsAt: new Date(60_000),
					patientId: 1,
				},
			}),
		).toEqual({ ok: false });
		await expect(resolveCalendarImportItemFn({ data: "junk" })).rejects.toThrow(/./);
		await expect(resolveCalendarImportItemFn()).rejects.toThrow(/./);
	});
});
