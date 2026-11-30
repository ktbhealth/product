import { physical } from "@tanstack/virtual-file-routes";
import * as Effect from "effect/Effect";

import { consultationsServicesPlugin } from "@ktb/consultations";
import { definePlugin, type Plugin } from "@physal/framework/kernel";
import { jobsChromePlugin, queueServicesPlugin, QueueAdmin } from "@physal/framework/jobs";
import { platformHeaderPlugin } from "@physal/framework/platform-header";
import {
	adminConsolePage,
	orNullOnForbidden,
	platformAdminPlugin,
	platformPanelPlugin,
} from "@physal/framework/platform";

import { Ops, OpsLive } from "./ops.ts";
import { JobsPlatformPage } from "./platform-page.tsx";
import { JobsHeaderAction } from "./views/JobsHeaderAction.tsx";

/**
 * Console jobs feed: contributes a header action (icon button + wide
 * popover) to the /platform top bar. The action only renders when the
 * `platform.header` extension point is present — hence the optional dep
 * documenting the graceful-degradation contract. Job data reaches the
 * component through JobsDataContext, which the host route provides.
 *
 * Product-only surface: the consultation audio-pipeline feed was severed
 * from @physal/jobs on migration (physal owns no clinical domain) — this
 * package keeps it under the same `jobs` package stamp.
 */
export const jobsHeaderPlugin = definePlugin({
	id: "jobs.header",
	meta: { keywords: ["jobs", "ui"] },
	requiredDeps: [platformPanelPlugin.id],
	optionalDeps: [platformHeaderPlugin.id],
	chrome: [
		{
			id: "jobs.header-action",
			region: "portal.header.actions",
			content: {
				kind: "headerAction",
				id: "jobs",
				component: JobsHeaderAction,
			},
		},
	],
});

// Route subtree composed into the host's virtualRouteConfig:
// the SSE route module lives in THIS package (src/api-routes/**) and is
// discovered by a physical() directory scan mounted under the shared
// "/api" prefix, alongside the host's own api directory. The directory
// path is resolved relative to the host's routes directory
// (apps/web/src/routes) — "../../../../" escapes to the repo root —
// and the module reaches the app runtime through @physal/server-fns (the
// Consultations service comes from @ktb/consultations), so the plugin
// owns the route end to end with zero host route files. Route modules
// must live directly in src/api-routes/ — the generator scans every
// .ts file there, so tests stay outside this directory.
export const jobsRoutesPlugin = definePlugin({
	id: "jobs.routes",
	meta: { keywords: ["jobs", "routes"] },
	routes: [physical("/api", "../../../../plugins/jobs/src/api-routes")],
});

/**
 * Ops console services: the `Ops` port aggregates the
 * audio-pipeline/runtime signals behind /platform/jobs — the
 * audio-pipeline job projection (delegated to Consultations, which
 * re-checks PlatformAdmin) and the host-published queue/storage
 * probes. The dep edge orders it after the consultations services it
 * consumes and the env-composed admin gate. This is the PRODUCT Ops
 * (adds `audioJobs` over @physal/jobs's generic Ops shape).
 */
export const opsServicesPlugin = definePlugin({
	id: "jobs.ops.services",
	meta: { keywords: ["jobs", "services"] },
	requiredDeps: [consultationsServicesPlugin.id, platformAdminPlugin.id],
	services: OpsLive,
});

/**
 * Queue console services + sidebar chrome: the generic halves of the
 * jobs console, contributed by @physal/framework/jobs on the v0.2.0
 * swap — re-exported here (not re-declared) so this package's `plugins`
 * array stays the single registration point for the `jobs` package
 * stamp.
 */
export { queueServicesPlugin, jobsChromePlugin };

// Panel (system console) contribution: /platform/jobs is mounted by the
// platform plugin's physical route subtree; this plugin declares the
// page descriptor — the product variant of physal's jobsPanelPlugin,
// whose loader additionally reads `ops.audioJobs()` for the audio tab.
// The dep edge orders it after the shell and both service ports its
// loader consumes.
export const jobsPanelPlugin = definePlugin({
	id: "jobs.panel",
	meta: { keywords: ["jobs", "ui"] },
	requiredDeps: [platformPanelPlugin.id, opsServicesPlugin.id, queueServicesPlugin.id],
	panel: {
		pages: [
			adminConsolePage({
				id: "jobs.console",
				path: "/platform/jobs",
				component: JobsPlatformPage,
				// Hard 404 for non-admins — same contract as the /platform
				// layout guard; every service call re-checks anyway.
				loader: () =>
					Effect.gen(function* () {
						const ops = yield* Ops;
						const queue = yield* QueueAdmin;
						// Each section degrades independently: a Forbidden or a
						// missing runtime probe yields null → the view renders
						// the unavailable state, never a fabricated zero.
						const [jobs, queueDepth, storage, queues, runs, kinds] = yield* Effect.all(
							[
								orNullOnForbidden(ops.audioJobs()),
								orNullOnForbidden(ops.queueDepth()),
								orNullOnForbidden(ops.storageStats()),
								orNullOnForbidden(queue.queues()),
								orNullOnForbidden(queue.jobRuns()),
								orNullOnForbidden(queue.kinds()),
							],
							{ concurrency: "unbounded" },
						);
						return { jobs, queue: queueDepth, storage, queues, runs, kinds };
					}),
			}),
		],
	},
});

/** Single-concern plugins contributed by this module — the host
 * discovery contract (`discoverPlugins` reads this export). */
export const plugins: readonly Plugin[] = [
	jobsHeaderPlugin,
	jobsRoutesPlugin,
	opsServicesPlugin,
	queueServicesPlugin,
	jobsChromePlugin,
	jobsPanelPlugin,
];

export { JobsDataContext, type ConsoleJob } from "./context.ts";
export {
	isAudioRetryable,
	jobFromAudioRow,
	jobStatusOf,
	jobsFromAudioRows,
	RETRYABLE_AUDIO_STATUSES,
	type AudioJobRow,
} from "./jobs.ts";
export { Ops } from "./ops.ts";
export { QueueAdmin, knownJobKinds, enqueueJobFn } from "@physal/framework/jobs";
export type { EnqueueJobResult, QueueRunFilter } from "@physal/framework/jobs";
export { retryAudioJobFn } from "./fns.ts";
export type { JobsPageData } from "./platform-page.tsx";

// Compile-time dep registry: ids declared here are referenceable in
// requiredDeps/optionalDeps of any plugin that imports this module.
declare module "@physal/framework/kernel" {
	interface PluginRegistry {
		"jobs.header": true;
		"jobs.routes": true;
		"jobs.ops.services": true;
		"jobs.queue.services": true;
		"jobs.chrome": true;
		"jobs.panel": true;
	}
}
