import * as Effect from "effect/Effect";

import { Forbidden } from "@ktb/authz";
import { requireTenantRole, Tenant, type TenantForbidden } from "@ktb/tenant";

/**
 * Shared platform|tenant scope vocabulary for admin surfaces.
 *
 * Admin plugins that keep platform-scoped and tenant-scoped rows in one
 * table gate them with the same rule: `scope` is `"platform"` or
 * `String(tenantId)` — platform rows require `PlatformAdmin`, tenant
 * rows require the bound tenant plus a minimum tenant role. Each plugin
 * keeps its own error type via {@link makeScopeAccess}'s
 * `onTenantMismatch`.
 */

/** The platform-row scope marker — never a real tenant id. */
export const PLATFORM_SCOPE = "platform";

/**
 * Resolve a `{scope, tenantId}` service input to the stored scope
 * string: explicit tenant wins, anything else is platform scope.
 */
export const platformScopeFor = (input: {
	readonly scope: "platform" | "tenant";
	readonly tenantId?: number | null;
}): { readonly scope: string; readonly tenantId: number | null } =>
	input.scope === "tenant" && input.tenantId != null
		? { scope: String(input.tenantId), tenantId: input.tenantId }
		: { scope: PLATFORM_SCOPE, tenantId: null };

/** The slice of `PlatformAdminShape` the scope gate consumes — kept
 * structural so this module never imports the package entry point. */
export interface ScopeAdminGate {
	readonly requireAdmin: () => Effect.Effect<void, Forbidden>;
}

/**
 * Build the scope-aware gate shared by platform|tenant-scoped admin
 * services — `scope` is "platform" | String(tenantId). platform →
 * `admin.requireAdmin()`; tenant → bound-tenant admin (write) /
 * member (read).
 *
 * `pathPrefix` prefixes the `TenantForbidden` path (`<prefix>.<min>`,
 * e.g. `ai-model.admin`); `onTenantMismatch` builds the caller's domain
 * error so each plugin keeps its own error vocabulary.
 */
export const makeScopeAccess = <E>(options: {
	readonly pathPrefix: string;
	readonly onTenantMismatch: () => E;
}) => {
	const gate = (
		admin: ScopeAdminGate,
		scope: string,
		min: "admin" | "member",
	): Effect.Effect<void, Forbidden | TenantForbidden | E> => {
		if (scope === PLATFORM_SCOPE) return admin.requireAdmin();
		const tenantId = Number(scope);
		return Effect.gen(function* () {
			const tenant = yield* Tenant;
			if (tenant === null || Number(tenant.id) !== tenantId)
				return yield* Effect.fail(options.onTenantMismatch());
			yield* requireTenantRole(min, `${options.pathPrefix}.${min}`);
		});
	};
	return gate;
};
