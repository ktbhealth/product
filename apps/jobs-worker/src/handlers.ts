/**
 * Job-kind registrations for the local jobs worker.
 *
 * The worker's job-handler registry (@physal/jobs-port
 * `makeJobHandlerRegistry`) is built at composition time in main.ts —
 * this module only contributes the ops `jobs.ping` smoke kind.
 * Sibling modules own their kinds (orchestration.ts owns
 * `orchestrator.step`). The worker composes no plugin manifests, so
 * plugin-owned JOB kinds like `eval.run` stay unregistered here and
 * degrade to "unknown job kind" — orchestration pack kinds are a
 * different surface (they resolve inside orchestrator.step runs, see
 * orchestration.ts/packs.ts/ambient.ts).
 */

import type { JobHandlerRegistry } from "@physal/framework/jobs-port";

export const registerWorkerHandlers = (registry: JobHandlerRegistry): void => {
	registry.register("jobs.ping", {
		handle: async () => {},
	});
};
