import { beforeEach, describe, expect, it, vi } from "vitest";

import { reactStartMock } from "@physal/framework/server-fns/testing";

import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { Db } from "@physal/framework/db";
import { Tenant, type Tenant as TenantScope } from "@physal/framework/tenant";
import { Vault } from "@physal/framework/vault";

const mocks = vi.hoisted(() => ({
	ensureDoctorUser: vi.fn(async () => ({ id: "u1" })),
	getDoctorUser: vi.fn(async (): Promise<{ id: string } | null> => ({ id: "u1" })),
	runAs: vi.fn<(user: unknown, effect: unknown) => Promise<unknown>>(async () => ({ id: 1 })),
	save: vi.fn(),
	attachAnamnesis: vi.fn(),
	grantAccess: vi.fn(),
}));

// Same fake as fns-attach-input.test.ts: handlers run as plain async
// fns and the validator is applied to the incoming `data`.
vi.mock("@tanstack/react-start", () => reactStartMock());
vi.mock("@physal/framework/server-fns", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@physal/framework/server-fns")>();
	return {
		...actual,
		ensureDoctorUser: mocks.ensureDoctorUser,
		ensureSessionUser: vi.fn(async () => ({ id: "u1" })),
		getDoctorAccess: vi.fn(),
		getDoctorUser: mocks.getDoctorUser,
		getLocale: vi.fn(),
		getServerRuntime: vi.fn(),
		getSessionUser: vi.fn(),
		purgeAudio: vi.fn(),
		runAs: mocks.runAs,
		forbiddenTo: actual.forbiddenTo,
		...actual.serverFnHandlerMocks(),
	};
});
/** Mutable row the fake `select` resolves — `attachAnamnesisFn`
 * reads it through `consultationOwner` (grant tenant = row's tenant)
 * and `deleteConsultationRow`'s rollback reads `audioKey` off it. */
const fakeRow: { current: Record<string, unknown> | null } = {
	current: { id: 7, userId: "u1", tenantId: 9, audioKey: null },
};

/** Minimal DbClient — `deleteConsultationRow`'s rollback reads the
 * audio key then deletes: `db.select().from().where().limit()` +
 * `db.delete().where()`; the tuple cleanup then runs
 * `db.delete(relationTuples).where(…).returning()` on the same
 * thenable-with-returning shape (empty result → no epoch bump). */
const whereResult = () =>
	Object.assign(Promise.resolve(undefined), { returning: vi.fn(async () => []) });
const fakeDb = {
	select: vi.fn(() => ({
		from: vi.fn(() => ({
			where: vi.fn(() => ({
				limit: vi.fn(async () => (fakeRow.current === null ? [] : [fakeRow.current])),
			})),
		})),
	})),
	delete: vi.fn(() => ({ where: vi.fn(whereResult) })),
} as unknown as Db["Service"];

import { Consultations } from "./index.ts";
import { Forbidden } from "@physal/framework/authz";
import { adminListConsultationsFn, attachAnamnesisFn, saveConsultationFn } from "./fns.ts";

const TENANT_ZK: TenantScope = { id: 9, kind: "clinic", slug: "clinica-zk", role: "member" };

/** Make `runAs` execute the effect against a minimal context — the
 * pieces the fns touch: Consultations, Db, Tenant and (optionally)
 * the Vault service. */
const runEffects = (
	opts: { readonly tenant?: TenantScope | null; readonly vault?: boolean } = {},
) => {
	const { tenant = TENANT_ZK, vault = true } = opts;
	const layer = Layer.mergeAll(
		Layer.succeed(Consultations, {
			save: mocks.save,
			attachAnamnesis: mocks.attachAnamnesis,
		} as unknown as Consultations["Service"]),
		Layer.succeed(Db, fakeDb),
		Layer.succeed(Tenant, tenant),
		...(vault
			? [Layer.succeed(Vault, { grantAccess: mocks.grantAccess } as unknown as Vault["Service"])]
			: []),
	);
	mocks.runAs.mockImplementation(async (_user, effect) =>
		Effect.runPromise(Effect.provide(effect as Effect.Effect<unknown, unknown>, layer)),
	);
};

beforeEach(() => {
	vi.clearAllMocks();
	fakeRow.current = { id: 7, userId: "u1", tenantId: 9, audioKey: null };
	mocks.save.mockReturnValue(Effect.succeed({ id: 1 }));
	mocks.attachAnamnesis.mockReturnValue(Effect.succeed(true));
	mocks.grantAccess.mockReturnValue(Effect.succeed([]));
});

const section = { content: "x", confidence: "alta", evidence: ["e"] };
const anamnesis = {
	queixa_principal: section,
	hda: section,
	antecedentes: section,
	alergias: section,
	medicamentos_em_uso: section,
	exame_fisico: section,
	hipoteses: section,
	conduta: section,
};
const version = { contentHash: "sha256:abc", signature: "sig-1" };
const grant = { readerKind: "device" as const, readerPubkey: "pub-1", wrappedDek: "w1.x.y" };

/** Envelope-shaped save payload — the browser's ZK write. */
const cipheredSave = (extra: Record<string, unknown> = {}) => ({
	ciphered: true as const,
	transcript: "v1.aXYtLmN0",
	anamnesis: "v1.YW5hbS5jdA",
	engine: "heuristic",
	version,
	grants: [grant],
	...extra,
});

describe("saveConsultationFn — ciphered writes", () => {
	it("persists envelopes, signs the version and grants the DEKs", async () => {
		runEffects();
		await expect(saveConsultationFn({ data: cipheredSave() } as never)).resolves.toEqual({
			id: 1,
		});
		expect(mocks.save).toHaveBeenCalledWith("u1", {
			transcript: "v1.aXYtLmN0",
			anamnesis: "v1.YW5hbS5jdA",
			engine: "heuristic",
			version,
		});
		expect(mocks.grantAccess).toHaveBeenCalledWith({
			tenantId: 9,
			entityType: "consultation",
			entityId: 1,
			bootstrap: true,
			grants: [grant],
		});
	});

	it("accepts an empty transcript — an unwritten column is not content", async () => {
		runEffects();
		await expect(
			saveConsultationFn({ data: cipheredSave({ transcript: "" }) } as never),
		).resolves.toEqual({ id: 1 });
	});

	it("rolls the row back when the grant write fails", async () => {
		runEffects();
		mocks.grantAccess.mockReturnValue(Effect.fail(new Error("no vault")));
		await expect(saveConsultationFn({ data: cipheredSave() } as never)).resolves.toBeNull();
		expect(fakeDb.delete).toHaveBeenCalled();
	});

	it("rolls the row back when no vault service is bound", async () => {
		runEffects({ vault: false });
		await expect(saveConsultationFn({ data: cipheredSave() } as never)).resolves.toBeNull();
		expect(fakeDb.delete).toHaveBeenCalled();
	});

	it("rejects a ciphered save without grants", async () => {
		const { grants: _omit, ...noGrants } = cipheredSave();
		for (const data of [noGrants, cipheredSave({ grants: [] })]) {
			await expect(saveConsultationFn({ data } as never)).resolves.toBeNull();
		}
		expect(mocks.runAs).not.toHaveBeenCalled();
	});

	it("rejects a ciphered save without a signed version", async () => {
		const { version: _omit, ...noVersion } = cipheredSave();
		await expect(saveConsultationFn({ data: noVersion } as never)).resolves.toBeNull();
		expect(mocks.runAs).not.toHaveBeenCalled();
	});

	it("rejects non-envelope content on a ciphered write", async () => {
		for (const data of [cipheredSave({ anamnesis }), cipheredSave({ transcript: "plaintext" })]) {
			await expect(saveConsultationFn({ data } as never)).resolves.toBeNull();
		}
		expect(mocks.runAs).not.toHaveBeenCalled();
	});

	it("rejects ZK-only fields on a plaintext write", async () => {
		const base = { transcript: "t", anamnesis, engine: "e" };
		for (const data of [
			{ ...base, grants: [grant] },
			{ ...base, version },
			{ ...base, anamnesis: "v1.a.b" },
		]) {
			await expect(saveConsultationFn({ data } as never)).resolves.toBeNull();
		}
		expect(mocks.runAs).not.toHaveBeenCalled();
	});

	it("saves plaintext writes unchanged (non-ZK tenants)", async () => {
		runEffects();
		await expect(
			saveConsultationFn({
				data: { transcript: "t", anamnesis, engine: "e", patientId: "4" },
			} as never),
		).resolves.toEqual({ id: 1 });
		expect(mocks.save).toHaveBeenCalledWith("u1", {
			transcript: "t",
			anamnesis,
			engine: "e",
			patientId: 4,
			version: undefined,
		});
		expect(mocks.grantAccess).not.toHaveBeenCalled();
	});
});

describe("attachAnamnesisFn — ciphered writes", () => {
	const cipheredAttach = (extra: Record<string, unknown> = {}) => ({
		ciphered: true as const,
		consultationId: 7,
		anamnesis: "v1.YW5hbS5jdA",
		engine: "heuristic",
		version,
		...extra,
	});

	it("attaches the envelope with the client-signed version", async () => {
		runEffects();
		await expect(attachAnamnesisFn({ data: cipheredAttach() } as never)).resolves.toEqual({
			ok: true,
		});
		expect(mocks.attachAnamnesis).toHaveBeenCalledWith("u1", {
			consultationId: 7,
			anamnesis: "v1.YW5hbS5jdA",
			engine: "heuristic",
			version,
		});
		expect(mocks.grantAccess).not.toHaveBeenCalled();
	});

	it("persists additional grants BEFORE attaching", async () => {
		runEffects();
		await expect(
			attachAnamnesisFn({ data: cipheredAttach({ grants: [grant] }) } as never),
		).resolves.toEqual({ ok: true });
		expect(mocks.grantAccess).toHaveBeenCalledWith({
			tenantId: 9,
			entityType: "consultation",
			entityId: 7,
			grants: [grant],
		});
		expect(mocks.attachAnamnesis).toHaveBeenCalledOnce();
	});

	it("skips the attach when a provided grant write fails", async () => {
		runEffects();
		mocks.grantAccess.mockReturnValue(Effect.fail(new Error("no vault")));
		await expect(
			attachAnamnesisFn({ data: cipheredAttach({ grants: [grant] }) } as never),
		).resolves.toEqual({ ok: false });
		expect(mocks.attachAnamnesis).not.toHaveBeenCalled();
	});

	it("skips the attach when no vault service is bound", async () => {
		runEffects({ vault: false });
		await expect(
			attachAnamnesisFn({ data: cipheredAttach({ grants: [grant] }) } as never),
		).resolves.toEqual({ ok: false });
		expect(mocks.attachAnamnesis).not.toHaveBeenCalled();
	});

	it("writes grants under the ROW's tenant, not the ambient scope", async () => {
		// Ambient scope is tenant 4; the consultation row lives in tenant
		// 9 — envelopes must persist under 9 or no 9-scoped lookup finds them.
		runEffects({ tenant: { id: 4, kind: "clinic", slug: "other", role: "member" } });
		await expect(
			attachAnamnesisFn({ data: cipheredAttach({ grants: [grant] }) } as never),
		).resolves.toEqual({ ok: true });
		expect(mocks.grantAccess).toHaveBeenCalledWith({
			tenantId: 9,
			entityType: "consultation",
			entityId: 7,
			grants: [grant],
		});
	});

	it("skips the attach when the row has no tenant", async () => {
		fakeRow.current = { id: 7, userId: "u1", tenantId: null, audioKey: null };
		runEffects();
		await expect(
			attachAnamnesisFn({ data: cipheredAttach({ grants: [grant] }) } as never),
		).resolves.toEqual({ ok: false });
		expect(mocks.grantAccess).not.toHaveBeenCalled();
		expect(mocks.attachAnamnesis).not.toHaveBeenCalled();
	});

	it("skips the attach when the consultation row is missing", async () => {
		fakeRow.current = null;
		runEffects();
		await expect(
			attachAnamnesisFn({ data: cipheredAttach({ grants: [grant] }) } as never),
		).resolves.toEqual({ ok: false });
		expect(mocks.grantAccess).not.toHaveBeenCalled();
		expect(mocks.attachAnamnesis).not.toHaveBeenCalled();
	});

	it("rejects plaintext anamnesis or a missing version on a ciphered attach", async () => {
		const { version: _omit, ...noVersion } = cipheredAttach();
		for (const data of [cipheredAttach({ anamnesis }), noVersion]) {
			await expect(attachAnamnesisFn({ data } as never)).resolves.toEqual({ ok: false });
		}
		expect(mocks.runAs).not.toHaveBeenCalled();
	});

	it("rejects ZK-only fields on a plaintext attach", async () => {
		const base = { consultationId: 7, anamnesis, engine: "e" };
		for (const data of [
			{ ...base, grants: [grant] },
			{ ...base, version },
			{ ...base, anamnesis: "v1.a.b" },
		]) {
			await expect(attachAnamnesisFn({ data } as never)).resolves.toEqual({ ok: false });
		}
		expect(mocks.runAs).not.toHaveBeenCalled();
	});
});

describe("adminListConsultationsFn", () => {
	const adminList = vi.fn();
	const runAdmin = () =>
		mocks.runAs.mockImplementation(async (_user, effect) =>
			Effect.runPromise(
				Effect.provide(
					effect as Effect.Effect<unknown, unknown>,
					Layer.succeed(Consultations, { adminList } as unknown as Consultations["Service"]),
				),
			),
		);

	it("returns an empty feed without a session user", async () => {
		mocks.getDoctorUser.mockResolvedValueOnce(null);
		await expect(adminListConsultationsFn()).resolves.toEqual([]);
		expect(mocks.runAs).not.toHaveBeenCalled();
	});

	it("returns the cross-owner rows for a platform admin", async () => {
		adminList.mockReturnValue(Effect.succeed([{ id: 1 }]));
		runAdmin();
		await expect(adminListConsultationsFn()).resolves.toEqual([{ id: 1 }]);
		expect(adminList).toHaveBeenCalledOnce();
	});

	it("collapses Forbidden to the same empty feed", async () => {
		adminList.mockReturnValue(Effect.fail(new Forbidden({ path: "x" })));
		runAdmin();
		await expect(adminListConsultationsFn()).resolves.toEqual([]);
	});
});
