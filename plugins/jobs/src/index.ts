import { ListTodoIcon } from "lucide-react";
import { physical } from "@tanstack/virtual-file-routes";
import * as Effect from "effect/Effect";

import type { Forbidden } from "@ktb/authz";
import { consultationsServicesPlugin } from "@ktb/consultations";
import { definePlugin, type Plugin } from "@ktb/kernel";
import { platformHeaderPlugin } from "@ktb/platform-header";
import { platformAdminPlugin, platformPanelPlugin, adminConsolePage } from "@ktb/platform";

import { Ops, OpsLive } from "./ops.ts";
import { QueueAdmin, QueueAdminLive } from "./queue-admin.ts";
import { JobsPlatformPage } from "./platform-page.tsx";
import { JobsHeaderAction } from "./views/JobsHeaderAction.tsx";

/**
 * Console jobs feed: contributes a header action (icon button + wide
 * popover) to the /platform top bar. The action only renders when the
 * `platform.header` extension point is present — hence the optional dep
 * documenting the graceful-degradation contract. Job data reaches the
 * component through JobsDataContext, which the host route provides.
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
// and the module reaches the app runtime through @ktb/server-fns (the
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
 * consumes and the env-composed admin gate.
 */
export const opsServicesPlugin = definePlugin({
	id: "jobs.ops.services",
	meta: { keywords: ["jobs", "services"] },
	requiredDeps: [consultationsServicesPlugin.id, platformAdminPlugin.id],
	services: OpsLive,
});

/**
 * Queue console services: the `QueueAdmin` port aggregates the
 * queue-side signals behind /platform/jobs — the bound-transport
 * registry probe, the job_runs projection and the enqueue path (ported
 * from the retired plugins/queue console). The dep edge orders it
 * after the env-composed admin gate.
 */
export const queueServicesPlugin = definePlugin({
	id: "jobs.queue.services",
	meta: { keywords: ["jobs", "services"] },
	requiredDeps: [platformAdminPlugin.id],
	services: QueueAdminLive,
});

// Chrome contribution: the console sidebar entry lives in the
// `portal.sidebar` chrome region under the Concurrency group (the jobs
// console subsumes the retired /platform/queue entry); the dep edge
// orders it after the shell.
export const jobsChromePlugin = definePlugin({
	i18nKeys: {
		labels: {
			"/platform/jobs": "panel_nav_jobs",
		},
		groups: { Concurrency: "panel_group_concurrency" },
	},
	id: "jobs.chrome",
	meta: { keywords: ["jobs", "ui"] },
	requiredDeps: [platformPanelPlugin.id],
	chrome: [
		{
			id: "jobs.sidebar",
			region: "portal.sidebar",
			content: {
				kind: "sidebarItem",
				item: {
					to: "/platform/jobs",
					label: "Jobs",
					icon: ListTodoIcon,
					group: "Concurrency",
				},
			},
		},
	],
});

// Panel (system console) contribution: /platform/jobs is mounted by the
// platform plugin's physical route subtree; this plugin declares the
// page descriptor. The dep edge orders it after the shell and both
// service ports its loader consumes.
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
						const section = <A>(effect: Effect.Effect<A, Forbidden>) =>
							effect.pipe(Effect.catchTag("Forbidden", () => Effect.succeed(null as A | null)));
						const [jobs, queueDepth, storage, queues, runs, kinds] = yield* Effect.all(
							[
								section(ops.audioJobs()),
								section(ops.queueDepth()),
								section(ops.storageStats()),
								section(queue.queues()),
								section(queue.jobRuns()),
								section(queue.kinds()),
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
export { QueueAdmin, knownJobKinds } from "./queue-admin.ts";
export type { EnqueueJobResult, QueueRunFilter } from "./queue-admin.ts";
export { enqueueJobFn, retryAudioJobFn } from "./fns.ts";
export type { JobsPageData } from "./platform-page.tsx";

// Compile-time dep registry: ids declared here are referenceable in
// requiredDeps/optionalDeps of any plugin that imports this module.
declare module "@ktb/kernel" {
	interface PluginRegistry {
		"jobs.header": true;
		"jobs.routes": true;
		"jobs.ops.services": true;
		"jobs.queue.services": true;
		"jobs.chrome": true;
		"jobs.panel": true;
	}
}
