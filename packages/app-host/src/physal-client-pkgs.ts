/**
 * Physal plugin package names whose client manifests
 * (`@physal/framework`'s `packages/<pkg>/src/client.ts`) join the
 * client registry — mirrors the `plugins` list in physal.config.ts.
 *
 * Ordered EXACTLY like packages/app-host/src/physal-plugins.ts (the
 * server-side module map): `orderPlugins` breaks topo ties by input
 * order, so the client registry only mirrors the server registry when
 * both feed plugins in the same sequence. Keys are the LEGACY plugin
 * dir names — the same names the pre-swap `plugins/<dir>` glob stamped
 * as `pkg` (physal package dirs differ for i18n-plugin→i18n,
 * plugin-pipeline→pipeline, rbac-plugin→rbac, tenant-plugin→tenant, auth-plugin→auth);
 * values are the @physal/framework package dir names used by the
 * node_modules glob in client.ts. Parity with physal.config.ts is
 * asserted by client.test.ts.
 */
export const PHYSAL_CLIENT_PKGS: ReadonlyMap<string, string> = new Map([
	["ai-model", "ai-model"],
	["ai-prompt", "ai-prompt"],
	["api", "api"],
	["audience", "audience"],
	["audit", "audit"],
	["auth", "auth-plugin"],
	["builder-blocks", "builder-blocks"],
	["credentials", "credentials"],
	["cron", "cron"],
	["dashboard", "dashboard"],
	["document-store", "document-store"],
	["error-page", "error-page"],
	["flows", "flows"],
	["fonts", "fonts"],
	["forms", "forms"],
	["groups", "groups"],
	["i18n", "i18n-plugin"],
	["image", "image"],
	["integrity", "integrity"],
	["invites", "invites"],
	["kv", "kv"],
	["layouts", "layouts"],
	["machines", "machines"],
	["manager", "manager"],
	["middleware", "middleware"],
	["not-found-page", "not-found-page"],
	["notifications", "notifications"],
	["pages", "pages"],
	["platform-header", "platform-header"],
	["pipeline", "plugin-pipeline"],
	["portal", "portal"],
	["pubsub", "pubsub"],
	["rbac", "rbac-plugin"],
	["rich-text", "rich-text"],
	["schemas", "schemas"],
	["sign-in-page", "sign-in-page"],
	["site", "site"],
	["site-builder", "site-builder"],
	["templates", "templates"],
	["tenant", "tenant-plugin"],
	["theme", "theme"],
	["triggers", "triggers"],
	["users", "users"],
	["verify-email", "verify-email"],
	["views", "views"],
	["vault", "vault"],
	["wizards", "wizards"],
]);
