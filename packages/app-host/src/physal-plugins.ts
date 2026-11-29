/**
 * Migrated plugin modules from `@physal/framework` (T-005 phase 1).
 * Each module exports `plugins` (single-concern Plugin objects) — the same
 * shape plugins/<pkg>/src/index.ts modules had before the move to physal.
 *
 * Module keys are synthetic `plugins/<pkg>/src/index.ts` paths so
 * discoverPlugins stamps `pkg` exactly as the old plugins/<dir> glob did
 * (package-granular enable gating + cqrs pkg tags keep working). The
 * <pkg> label preserves the PRE-MIGRATION plugins/<dir> name where the
 * physal package dir differs (i18n-plugin→i18n, plugin-pipeline→pipeline,
 * rbac-plugin→rbac, tenant-plugin→tenant, auth-plugin→auth).
 * `jobs` is deliberately absent: the slim local plugins/jobs package
 * owns that stamp (physal severed its clinical halves).
 */

import * as ai_model from "@physal/framework/ai-model";
import * as ai_prompt from "@physal/framework/ai-prompt";
import * as api from "@physal/framework/api";
import * as audience from "@physal/framework/audience";
import * as audit from "@physal/framework/audit";
import * as auth_plugin from "@physal/framework/auth-plugin";
import * as builder_blocks from "@physal/framework/builder-blocks";
import * as credentials from "@physal/framework/credentials";
import * as cron from "@physal/framework/cron";
import * as dashboard from "@physal/framework/dashboard";
import * as document_store from "@physal/framework/document-store";
import * as error_page from "@physal/framework/error-page";
import * as flows from "@physal/framework/flows";
import * as fonts from "@physal/framework/fonts";
import * as forms from "@physal/framework/forms";
import * as groups from "@physal/framework/groups";
import * as i18n_plugin from "@physal/framework/i18n-plugin";
import * as image from "@physal/framework/image";
import * as integrity from "@physal/framework/integrity";
import * as invites from "@physal/framework/invites";
import * as kv from "@physal/framework/kv";
import * as layouts from "@physal/framework/layouts";
import * as machines from "@physal/framework/machines";
import * as manager from "@physal/framework/manager";
import * as middleware from "@physal/framework/middleware";
import * as not_found_page from "@physal/framework/not-found-page";
import * as notifications from "@physal/framework/notifications";
import * as pages from "@physal/framework/pages";
import * as platform_header from "@physal/framework/platform-header";
import * as plugin_pipeline from "@physal/framework/plugin-pipeline";
import * as portal from "@physal/framework/portal";
import * as pubsub from "@physal/framework/pubsub";
import * as rbac_plugin from "@physal/framework/rbac-plugin";
import * as rich_text from "@physal/framework/rich-text";
import * as schemas from "@physal/framework/schemas";
import * as sign_in_page from "@physal/framework/sign-in-page";
import * as site from "@physal/framework/site";
import * as site_builder from "@physal/framework/site-builder";
import * as templates from "@physal/framework/templates";
import * as tenant_plugin from "@physal/framework/tenant-plugin";
import * as theme from "@physal/framework/theme";
import * as triggers from "@physal/framework/triggers";
import * as users from "@physal/framework/users";
import * as verify_email from "@physal/framework/verify-email";
import * as views from "@physal/framework/views";
import * as vault from "@physal/framework/vault";
import * as wizards from "@physal/framework/wizards";

export const physalPluginModules: Record<string, unknown> = {
	"physal/plugins/ai-model/src/index.ts": ai_model,
	"physal/plugins/ai-prompt/src/index.ts": ai_prompt,
	"physal/plugins/api/src/index.ts": api,
	"physal/plugins/audience/src/index.ts": audience,
	"physal/plugins/audit/src/index.ts": audit,
	"physal/plugins/auth/src/index.ts": auth_plugin,
	"physal/plugins/builder-blocks/src/index.ts": builder_blocks,
	"physal/plugins/credentials/src/index.ts": credentials,
	"physal/plugins/cron/src/index.ts": cron,
	"physal/plugins/dashboard/src/index.ts": dashboard,
	"physal/plugins/document-store/src/index.ts": document_store,
	"physal/plugins/error-page/src/index.ts": error_page,
	"physal/plugins/flows/src/index.ts": flows,
	"physal/plugins/fonts/src/index.ts": fonts,
	"physal/plugins/forms/src/index.ts": forms,
	"physal/plugins/groups/src/index.ts": groups,
	"physal/plugins/i18n/src/index.ts": i18n_plugin,
	"physal/plugins/image/src/index.ts": image,
	"physal/plugins/integrity/src/index.ts": integrity,
	"physal/plugins/invites/src/index.ts": invites,
	"physal/plugins/kv/src/index.ts": kv,
	"physal/plugins/layouts/src/index.ts": layouts,
	"physal/plugins/machines/src/index.ts": machines,
	"physal/plugins/manager/src/index.ts": manager,
	"physal/plugins/middleware/src/index.ts": middleware,
	"physal/plugins/not-found-page/src/index.ts": not_found_page,
	"physal/plugins/notifications/src/index.ts": notifications,
	"physal/plugins/pages/src/index.ts": pages,
	"physal/plugins/platform-header/src/index.ts": platform_header,
	"physal/plugins/pipeline/src/index.ts": plugin_pipeline,
	"physal/plugins/portal/src/index.ts": portal,
	"physal/plugins/pubsub/src/index.ts": pubsub,
	"physal/plugins/rbac/src/index.ts": rbac_plugin,
	"physal/plugins/rich-text/src/index.ts": rich_text,
	"physal/plugins/schemas/src/index.ts": schemas,
	"physal/plugins/sign-in-page/src/index.ts": sign_in_page,
	"physal/plugins/site/src/index.ts": site,
	"physal/plugins/site-builder/src/index.ts": site_builder,
	"physal/plugins/templates/src/index.ts": templates,
	"physal/plugins/tenant/src/index.ts": tenant_plugin,
	"physal/plugins/theme/src/index.ts": theme,
	"physal/plugins/triggers/src/index.ts": triggers,
	"physal/plugins/users/src/index.ts": users,
	"physal/plugins/verify-email/src/index.ts": verify_email,
	"physal/plugins/views/src/index.ts": views,
	"physal/plugins/vault/src/index.ts": vault,
	"physal/plugins/wizards/src/index.ts": wizards,
};
