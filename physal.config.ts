import { definePhysalConfig } from "@physal/framework/config";

/**
 * Phase-1 physal swap (T-005): the migrated platform packages now come
 * from `@physal/framework` (git tag v0.2.0). This config lists the
 * migrated registry plugins; product-local plugins stay under
 * `plugins/*` and are discovered by the `localPlugins` glob.
 *
 * `jobs` is intentionally absent: physal's jobs plugin lost its
 * clinical-domain halves on migration, so the slim local
 * plugins/jobs package re-exports physal's generic plugins and owns
 * the `jobs` package stamp end to end (same for plugins/auth, which
 * keeps only the doctor sign-in surface alongside physal's
 * auth-plugin).
 *
 * `@physal/framework/platform` is host infrastructure (wired
 * explicitly in @ktb/app-host), not a registry plugin — it is not
 * listed here.
 */
export default definePhysalConfig({
	plugins: [
		"@physal/framework/ai-model",
		"@physal/framework/ai-prompt",
		"@physal/framework/api",
		"@physal/framework/audience",
		"@physal/framework/audit",
		"@physal/framework/auth-plugin",
		"@physal/framework/builder-blocks",
		"@physal/framework/credentials",
		"@physal/framework/cron",
		"@physal/framework/dashboard",
		"@physal/framework/document-store",
		"@physal/framework/error-page",
		"@physal/framework/flows",
		"@physal/framework/fonts",
		"@physal/framework/forms",
		"@physal/framework/groups",
		"@physal/framework/i18n-plugin",
		"@physal/framework/image",
		"@physal/framework/integrity",
		"@physal/framework/invites",
		"@physal/framework/kv",
		"@physal/framework/layouts",
		"@physal/framework/machines",
		"@physal/framework/manager",
		"@physal/framework/middleware",
		"@physal/framework/not-found-page",
		"@physal/framework/notifications",
		"@physal/framework/pages",
		"@physal/framework/platform-header",
		"@physal/framework/plugin-pipeline",
		"@physal/framework/portal",
		"@physal/framework/pubsub",
		"@physal/framework/rbac-plugin",
		"@physal/framework/rich-text",
		"@physal/framework/schemas",
		"@physal/framework/sign-in-page",
		"@physal/framework/site",
		"@physal/framework/site-builder",
		"@physal/framework/templates",
		"@physal/framework/tenant-plugin",
		"@physal/framework/theme",
		"@physal/framework/triggers",
		"@physal/framework/users",
		"@physal/framework/verify-email",
		"@physal/framework/views",
		"@physal/framework/vault",
		"@physal/framework/wizards",
	],
	localPlugins: "./plugins/*/src/index.ts",
});
