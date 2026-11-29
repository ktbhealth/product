/**
 * Compile-time plugin/route registry augmentation for `@physal/framework`.
 *
 * Physal packages declare their plugin ids via `declare module`
 * augmentations, but ~24 of them target the specifier
 * `"@physal/kernel"` / `"@physal/platform/routes"` — workspace-internal
 * names that do not resolve for consumers of the single
 * `@physal/framework` package, so the augmentations are silently
 * dropped and `PluginId`/`RouteRegistry` keys go missing.
 * (Report upstream: physal should augment
 * `"@physal/framework/kernel"` / `"@physal/framework/platform/routes"`.)
 *
 * This file re-declares those ids against the consumer-facing
 * specifiers. Entries mirror `declare module` blocks in
 * node_modules/@physal/framework/packages/<pkg>/src/*.ts — regenerate
 * with tools/gen-physal-augment.py if the physal pin changes.
 * Local plugins keep augmenting `@physal/framework/kernel`
 * directly from their own index.ts.
 */

export {};

declare module "@physal/framework/kernel" {
	interface PluginRegistry {
		"ai.model.chrome": true;
		"ai.model.panel": true;
		"ai.model.services": true;
		"ai.model.tables": true;
		"ai.prompt.chrome": true;
		"ai.prompt.panel": true;
		"ai.prompt.services": true;
		"ai.prompt.tables": true;
		"api.routes": true;
		"api.services": true;
		"audience.landing": true;
		"audit.chrome": true;
		"audit.panel": true;
		"audit.services": true;
		"audit.tables": true;
		"auth.chrome": true;
		"auth.routes": true;
		"builder-blocks.chrome": true;
		"builder-blocks.elements": true;
		"builder-blocks.panel": true;
		"builder-blocks.services": true;
		"credentials.chrome": true;
		"credentials.panel": true;
		"credentials.services": true;
		"cron.chrome": true;
		"cron.panel": true;
		"cron.services": true;
		"dashboard.chrome": true;
		"dashboard.panel": true;
		"document-store.admin": true;
		"document-store.chrome": true;
		"document-store.panel": true;
		"document-store.services": true;
		"document-store.tables": true;
		"error-page.boundary": true;
		"flows.services": true;
		"fonts.chrome": true;
		"fonts.panel": true;
		"fonts.services": true;
		"forms.pages": true;
		"groups.chrome": true;
		"groups.cqrs": true;
		"groups.panel": true;
		"groups.services": true;
		"groups.tables": true;
		"i18n.admin.services": true;
		"i18n.chrome": true;
		"i18n.panel": true;
		"i18n.services": true;
		"i18n.tables": true;
		"image.chrome": true;
		"image.elements": true;
		"image.panel": true;
		"image.routes": true;
		"image.services": true;
		"image.tables": true;
		"integrity.services": true;
		"integrity.tables": true;
		"invites.routes": true;
		"invites.services": true;
		"invites.tables": true;
		"jobs.chrome": true;
		"jobs.ops.services": true;
		"jobs.panel": true;
		"jobs.queue.services": true;
		"kv.admin.services": true;
		"kv.chrome": true;
		"kv.panel": true;
		"kv.services": true;
		"kv.tables": true;
		"layouts.chrome": true;
		"layouts.panel": true;
		"layouts.services": true;
		"layouts.tables": true;
		"machines.chrome": true;
		"machines.panel": true;
		"machines.services": true;
		"machines.tables": true;
		"manager.chrome": true;
		"manager.panel": true;
		"middleware.chrome": true;
		"middleware.panel": true;
		"not-found-page.boundary": true;
		"notifications.cqrs": true;
		"notifications.dashboard": true;
		"notifications.header": true;
		"notifications.routes": true;
		"notifications.services": true;
		"notifications.tables": true;
		"pages.chrome": true;
		"pages.panel": true;
		"pages.render": true;
		"pages.services": true;
		"pages.tables": true;
		"pipeline.admin.chrome": true;
		"pipeline.admin.panel": true;
		"pipeline.core": true;
		"platform.admin": true;
		"platform.header": true;
		"platform.jobs": true;
		"platform.panel": true;
		"platform.portal": true;
		"platform.routes": true;
		"portal.services": true;
		"portal.shell": true;
		"pubsub.chrome": true;
		"pubsub.panel": true;
		"pubsub.services": true;
		"rbac.chrome": true;
		"rbac.cqrs": true;
		"rbac.panel": true;
		"rbac.services": true;
		"rbac.tables": true;
		"rich-text.chrome": true;
		"rich-text.elements": true;
		"rich-text.panel": true;
		"rich-text.services": true;
		"rich-text.tables": true;
		"schemas.chrome": true;
		"schemas.panel": true;
		"schemas.services": true;
		"schemas.tables": true;
		"sign-in-page.pages": true;
		"site-builder.panel": true;
		"site.chrome": true;
		"t.a": true;
		"t.b": true;
		"t.c": true;
		"t.chrome": true;
		"t.contrib": true;
		"t.d": true;
		"t.landing": true;
		"t.opt": true;
		"t.panel": true;
		"t.pub": true;
		"t.reorder.c": true;
		"t.routes": true;
		"t.services": true;
		"t.tables": true;
		"t.top": true;
		"t.x": true;
		"t.y": true;
		"templates.chrome": true;
		"templates.panel": true;
		"templates.services": true;
		"templates.tables": true;
		"tenant.chrome": true;
		"tenant.panel": true;
		"tenant.services": true;
		"test.dep": true;
		"test.main": true;
		"test.other": true;
		"test.sys": true;
		"test.toggle": true;
		"test.weird": true;
		"theme.brand": true;
		"theme.chrome": true;
		"theme.header": true;
		"theme.panel": true;
		"theme.routes": true;
		"theme.services": true;
		"triggers.services": true;
		"users.chrome": true;
		"users.cqrs": true;
		"users.panel": true;
		"users.services": true;
		"vault.chrome": true;
		"vault.pages": true;
		"vault.secrets": true;
		"vault.services": true;
		"vault.tables": true;
		"verify-email.pages": true;
		"views.pages": true;
		"views.services": true;
		"wizards.chrome": true;
		"wizards.panel": true;
		"wizards.render": true;
		"wizards.services": true;
		"wizards.tables": true;
	}
}

declare module "@physal/framework/platform/routes" {
	interface RouteRegistry {
		"auth.forgot-password": "/forgot-password";
		"auth.login.admin": "/login/admin";
		"auth.reset-password": "/reset-password";
		"invites.index": "/invite";
		"manager.routes": "/platform/routes";
		"pages.admin": "/platform/pages";
		"pages.custom": "/*";
		"site-builder.layout.edit": "/platform/layouts/:id/edit";
		"site-builder.page.edit": "/platform/pages/:id/edit";
		"test.detail": "/test/:id";
		"test.pair": "/test/:tenant/:id";
		"test.static": "/test/static";
	}
}
