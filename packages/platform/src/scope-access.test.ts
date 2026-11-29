import { describe, expect, it, vi } from "vitest";

import { Forbidden } from "@ktb/authz";
import { Tenant, type TenantRole } from "@ktb/tenant";
import * as Effect from "effect/Effect";

import {
	makeScopeAccess,
	PLATFORM_SCOPE,
	platformScopeFor,
	type ScopeAdminGate,
} from "./scope-access.ts";

class Mismatch extends Error {}

const admin = (
	requireAdmin: ScopeAdminGate["requireAdmin"] = () => Effect.void,
): ScopeAdminGate => ({
	requireAdmin,
});

const asTenant = (id: number | null, role: TenantRole = "admin") =>
	Effect.provideService(
		Tenant,
		id === null ? null : { id, kind: "clinic", slug: `clinic-${id}`, role },
	);

describe("PLATFORM_SCOPE / platformScopeFor", () => {
	it("marks platform rows and resolves tenant inputs to scope strings", () => {
		expect(PLATFORM_SCOPE).toBe("platform");
		expect(platformScopeFor({ scope: "platform" })).toEqual({
			scope: "platform",
			tenantId: null,
		});
		expect(platformScopeFor({ scope: "tenant", tenantId: 7 })).toEqual({
			scope: "7",
			tenantId: 7,
		});
		// Tenant scope without an id falls back to platform.
		expect(platformScopeFor({ scope: "tenant", tenantId: null })).toEqual({
			scope: "platform",
			tenantId: null,
		});
		expect(platformScopeFor({ scope: "tenant" })).toEqual({
			scope: "platform",
			tenantId: null,
		});
	});
});

describe("makeScopeAccess", () => {
	const gate = makeScopeAccess<Mismatch>({
		pathPrefix: "test.scope",
		onTenantMismatch: () => new Mismatch("tenant-mismatch"),
	});

	it("platform scope delegates to requireAdmin", async () => {
		const requireAdmin = vi.fn(() => Effect.void);
		await expect(
			Effect.runPromise(gate(admin(requireAdmin), PLATFORM_SCOPE, "member")),
		).resolves.toBeUndefined();
		expect(requireAdmin).toHaveBeenCalledOnce();
	});

	it("platform scope propagates the admin Forbidden", async () => {
		const denied = admin(() => Effect.fail(new Forbidden({ path: "platform.admin" })));
		await expect(Effect.runPromise(gate(denied, "platform", "admin"))).rejects.toMatchObject({
			_tag: "Forbidden",
			path: "platform.admin",
		});
	});

	it("bound tenant with sufficient role passes", async () => {
		const effect = gate(admin(), "7", "admin").pipe(asTenant(7, "admin"));
		await expect(Effect.runPromise(effect)).resolves.toBeUndefined();
		const memberRead = gate(admin(), "7", "member").pipe(asTenant(7, "member"));
		await expect(Effect.runPromise(memberRead)).resolves.toBeUndefined();
	});

	it("fails the caller's mismatch error on null or foreign tenant", async () => {
		await expect(
			Effect.runPromise(gate(admin(), "7", "member").pipe(asTenant(null))),
		).rejects.toBeInstanceOf(Mismatch);
		await expect(
			Effect.runPromise(gate(admin(), "7", "member").pipe(asTenant(8, "admin"))),
		).rejects.toBeInstanceOf(Mismatch);
	});

	it("fails TenantForbidden below the minimum role, with the prefixed path", async () => {
		await expect(
			Effect.runPromise(gate(admin(), "7", "admin").pipe(asTenant(7, "member"))),
		).rejects.toMatchObject({
			_tag: "TenantForbidden",
			path: "test.scope.admin",
			role: "member",
			required: "admin",
		});
	});
});
