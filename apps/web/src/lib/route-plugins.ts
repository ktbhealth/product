import type { Plugin } from "@physal/framework/kernel";
import { plugins as agendaPlugins } from "@ktb/agenda";
import { plugins as aiProviderPlugins } from "@ktb/ai-provider";
import { plugins as apiPlugins } from "@physal/framework/api";
import { plugins as authPlugins } from "@physal/framework/auth-plugin";
import { plugins as authDoctorPlugins } from "@ktb/auth-plugin";
import { plugins as consultationsPlugins } from "@ktb/consultations";
import { plugins as credentialsPlugins } from "@physal/framework/credentials";
import { plugins as doctorsPlugins } from "@ktb/doctors";
import { plugins as evalPersonaPlugins } from "@ktb/eval-persona";
import { plugins as evalValidatorPlugins } from "@ktb/eval-validator";
import { plugins as imagePlugins } from "@physal/framework/image";
import { plugins as invitesPlugins } from "@physal/framework/invites";
import { plugins as jobsPlugins } from "@ktb/jobs";
import { plugins as notificationsPlugins } from "@physal/framework/notifications";
import { plugins as patientAccessPlugins } from "@ktb/patient-access";
import { plugins as patientPortalPlugins } from "@ktb/patient-portal";
import { plugins as patientsPlugins } from "@ktb/patients";
import { plugins as platformPlugins } from "@physal/framework/platform";
import { plugins as secretariesPlugins } from "@ktb/secretaries";
import { plugins as themePlugins } from "@physal/framework/theme";

/**
 * Static plugin imports for route-tree composition. Route-tree generation
 * (@tanstack/router-generator via tsr.config.json → src/routes.ts) evaluates
 * this module under jiti, where `import.meta.glob` — the mechanism
 * @ktb/app-host uses for plugin discovery — is unavailable. Every plugin
 * package whose manifest contributes `routes` MUST appear here, or its
 * routes silently never mount; route-plugins.test.ts guards the set
 * against the server registry.
 *
 * Keep this file free of JSX/TSX-only constructs beyond what plugin entry
 * modules already pull in — jiti only parses it (with JITI_JSX=1, see
 * vite.config.ts), it never bundles it.
 */
export const routePluginEntries: ReadonlyArray<{
	readonly pkg: string;
	readonly plugins: readonly Plugin[];
}> = [
	{ pkg: "@ktb/agenda", plugins: agendaPlugins },
	{ pkg: "@ktb/ai-provider", plugins: aiProviderPlugins },
	{ pkg: "@physal/api", plugins: apiPlugins },
	{ pkg: "@physal/framework/auth-plugin", plugins: authPlugins },
	// Doctor sign-in surface — the clinical half physal severed; lives in
	// the slim local plugins/auth package (same `auth` pkg stamp).
	{ pkg: "@ktb/auth-plugin", plugins: authDoctorPlugins },
	{ pkg: "@ktb/consultations", plugins: consultationsPlugins },
	{ pkg: "@physal/framework/credentials", plugins: credentialsPlugins },
	{ pkg: "@ktb/doctors", plugins: doctorsPlugins },
	{ pkg: "@ktb/eval-persona", plugins: evalPersonaPlugins },
	{ pkg: "@ktb/eval-validator", plugins: evalValidatorPlugins },
	{ pkg: "@physal/image", plugins: imagePlugins },
	{ pkg: "@physal/invites", plugins: invitesPlugins },
	{ pkg: "@ktb/jobs", plugins: jobsPlugins },
	{ pkg: "@physal/framework/notifications", plugins: notificationsPlugins },
	{ pkg: "@ktb/patient-access", plugins: patientAccessPlugins },
	{ pkg: "@ktb/patient-portal", plugins: patientPortalPlugins },
	{ pkg: "@ktb/patients", plugins: patientsPlugins },
	{ pkg: "@physal/platform", plugins: platformPlugins },
	{ pkg: "@ktb/secretaries", plugins: secretariesPlugins },
	{ pkg: "@physal/theme", plugins: themePlugins },
];

/**
 * Physal plugin manifests declare `physical()` route dirs as
 * `../../../../plugins/<pkg>/src/…` — the consumer-layout path the
 * plugins lived at before the @physal/framework swap. In this repo the
 * route modules now live inside the installed package, so rewrite the
 * directory prefix to node_modules for @physal/* entries only; local
 * plugins keep their real plugins/<dir> mounts.
 */
/**
 * Legacy `plugins/<dir>` names whose physal package dir differs —
 * auth-plugin kept the pre-migration `plugins/auth` layout paths in its
 * manifests (same convention as physal-plugins.ts's pkg labels:
 * i18n-plugin→i18n, plugin-pipeline→pipeline, rbac-plugin→rbac,
 * tenant-plugin→tenant have no route mounts, so only auth needs a row).
 */
const PHYSAL_LEGACY_DIRS: Readonly<Record<string, string>> = {
	auth: "auth-plugin",
};

const physalRouteDir = (directory: string): string =>
	directory.replace(
		/^((?:\.\.\/)+)plugins\/([^/]+)/,
		(_m, prefix: string, dir: string) =>
			`${prefix}node_modules/@physal/framework/packages/${PHYSAL_LEGACY_DIRS[dir] ?? dir}`,
	);

export const rewritePhysalRoutes = (
	entry: (typeof routePluginEntries)[number],
): readonly Plugin[] =>
	entry.pkg.startsWith("@physal/")
		? entry.plugins.map((plugin): Plugin =>
				"routes" in plugin && plugin.routes !== undefined
					? ({
							...plugin,
							routes: plugin.routes.map((node) =>
								node.type === "physical"
									? { ...node, directory: physalRouteDir(node.directory) }
									: node.type === "route" && typeof node.file === "string"
										? { ...node, file: physalRouteDir(node.file) }
										: node,
							),
						} as Plugin)
					: plugin,
			)
		: entry.plugins;

/** Flattened plugin list spliced into the host route tree (src/routes.ts). */
export const routePlugins: readonly Plugin[] = routePluginEntries.flatMap((entry) =>
	rewritePhysalRoutes(entry),
);
