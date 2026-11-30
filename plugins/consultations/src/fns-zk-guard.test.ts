import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
	installServerFnRuntime,
	reactStartMock,
	reactStartServerMock,
	resetServerFnRuntime,
	sessionUser,
	stubAuth,
} from "@physal/framework/server-fns/testing";

const vaultMocks = vi.hoisted(() => ({
	vaultDevicesFn: vi.fn(async () => ["dev-1"]),
	vaultDekEnvelopesFn: vi.fn(async () => ({ "3": "w1.e" })),
	vaultGrantAccessFn: vi.fn(async () => ({ ok: true })),
}));

vi.mock("@tanstack/react-start/server", () => reactStartServerMock());
vi.mock("@tanstack/react-start", () => reactStartMock());
vi.mock("@physal/framework/vault/fns", () => vaultMocks);

import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";

import { Principal } from "@physal/framework/authz";
import { Db } from "@physal/framework/db";
import { makeDb } from "@ktb/app-db/db";
import { makeTestD1 } from "@ktb/app-db/testing";

import { Tenant } from "@physal/framework/tenant";

import { consultationsZkApi } from "./apis.ts";
import { extractAnamnesisFn, patientHistoryRowsFn } from "./fns.ts";
import { Consultations } from "./index.ts";

const DDL = `
INSERT INTO groups (id, name, slug, kind, zk, created_at, updated_at) VALUES (7, 'ZK Clinic', 'zk', 'clinic', 1, 0, 0);
`;

const USER = { id: "u-doc", email: "doc@x.com", name: "Doc" };
const session = {
	user: USER,
	sessionId: "s1",
	expiresAt: new Date(Date.now() + 3600_000),
};

const db = makeDb(makeTestD1(DDL));
const runtime = ManagedRuntime.make(Layer.succeed(Db, db) as Layer.Layer<unknown>);
let activeSession: typeof session | null = session;
const auth = stubAuth(() => activeSession);

const historyRowsResult = {
	count: 1,
	rows: [{ id: 3, anamnesis: "v1.a.b", createdAt: new Date(0) }],
};

beforeAll(() => {
	installServerFnRuntime(runtime, auth, {
		// runAs binds a fixed Principal + Tenant + Consultations stub —
		// the request user is always USER in this suite.
		runAs: (_user, effect) =>
			runtime.runPromise(
				(effect as Effect.Effect<unknown, unknown, unknown>).pipe(
					Effect.provideService(Principal, {
						userId: USER.id,
						email: USER.email,
					} as never),
					Effect.provideService(Tenant, {
						id: 7,
						kind: "clinic",
						slug: "zk",
						role: "admin",
					} as never),
					Effect.provideService(Consultations, {
						historyRows: () => Effect.succeed(historyRowsResult),
					} as never),
				),
			) as Promise<never>,
	});
});
afterAll(async () => {
	resetServerFnRuntime();
	await runtime.dispose();
});

describe("extractAnamnesisFn under ZK", () => {
	it("returns null — the server engine never sees ZK transcripts", async () => {
		await expect(extractAnamnesisFn({ data: { transcript: "t" } })).resolves.toBeNull();
	});
});

describe("patientHistoryRowsFn", () => {
	it("returns the raw history rows for the bound doctor", async () => {
		await expect(patientHistoryRowsFn({ data: { patientId: 4, excludeId: 9 } })).resolves.toEqual(
			historyRowsResult,
		);
	});

	it("is null when the request has no doctor session", async () => {
		activeSession = null;
		try {
			await expect(patientHistoryRowsFn({ data: { patientId: 4 } })).resolves.toBeNull();
		} finally {
			activeSession = session;
		}
	});
});

describe("consultationsZkApi", () => {
	it("delegates to the vault fns with the fn call shape", async () => {
		expect(await consultationsZkApi.devices()).toEqual(["dev-1"]);
		expect(vaultMocks.vaultDevicesFn).toHaveBeenCalledWith();
		expect(
			await consultationsZkApi.dekEnvelopes({
				entityType: "consultation",
				entityIds: [3],
				wrapPublicKey: "w",
			}),
		).toEqual({ "3": "w1.e" });
		expect(vaultMocks.vaultDekEnvelopesFn).toHaveBeenCalledWith({
			data: { entityType: "consultation", entityIds: [3], wrapPublicKey: "w" },
		});
		expect(
			await consultationsZkApi.grant({
				entityType: "consultation",
				entityId: 3,
				grants: [{ readerKind: "device", readerPubkey: "w", wrappedDek: "w1.x" }],
			}),
		).toEqual({ ok: true });
		expect(vaultMocks.vaultGrantAccessFn).toHaveBeenCalledWith({
			data: {
				entityType: "consultation",
				entityId: 3,
				grants: [{ readerKind: "device", readerPubkey: "w", wrappedDek: "w1.x" }],
			},
		});
	});
});
