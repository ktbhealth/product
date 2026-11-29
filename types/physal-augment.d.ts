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
		"cron.chrome": true;
		"cron.panel": true;
		"cron.services": true;
		"dashboard.panel": true;
		"flows.services": true;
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
		"pages.chrome": true;
		"pages.panel": true;
		"pages.render": true;
		"pages.services": true;
		"pages.tables": true;
		"pipeline.admin.chrome": true;
		"pipeline.admin.panel": true;
		"pipeline.core": true;
		"rich-text.chrome": true;
		"rich-text.elements": true;
		"rich-text.panel": true;
		"rich-text.services": true;
		"rich-text.tables": true;
		"schemas.chrome": true;
		"schemas.panel": true;
		"schemas.services": true;
		"schemas.tables": true;
		"site-builder.panel": true;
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
		"test.toggle": true;
		"theme.brand": true;
		"theme.chrome": true;
		"theme.header": true;
		"theme.panel": true;
		"theme.routes": true;
		"theme.services": true;
		"triggers.services": true;
		"vault.chrome": true;
		"vault.pages": true;
		"vault.secrets": true;
		"vault.services": true;
		"vault.tables": true;
		"wizards.chrome": true;
		"wizards.panel": true;
		"wizards.render": true;
		"wizards.services": true;
		"wizards.tables": true;
	}
}

declare module "@physal/framework/platform/routes" {
	interface RouteRegistry {
		"invites.index": "/invite";
		"manager.routes": "/platform/routes";
		"pages.admin": "/platform/pages";
		"pages.custom": "/*";
		"site-builder.layout.edit": "/platform/layouts/:id/edit";
		"site-builder.page.edit": "/platform/pages/:id/edit";
	}
}
