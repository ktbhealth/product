/**
 * orchestration.ts — `orchestrator.step` wiring for the local jobs
 * worker. Mirrors apps/web/src/lib/orchestration.ts's lazy host, minus
 * the app runtime: this process composes no plugin MANIFESTS, so the
 * registry is `builtinKinds` + every pack in the explicit ./packs.ts
 * list (pipeline.transcript's consultation-transcript def and
 * ai.provider.services' kinds-only `ai` pack today) + `loadStoredDefs`.
 *
 * KNOWN GAPS (honest dev-mode limits):
 * - Plugin-contributed `orchestrations` packs ARE loaded — see
 *   ./packs.ts for the explicit list. Adding a pack-contributing
 *   plugin requires listing it there; there is no glob in Bun.
 *   Stored defs or admin-started runs that reference kinds outside
 *   this set fail kind resolution and mark the run "failed"; defs
 *   using builtin kinds (emit/gate/poll/subworkflow) or pack kinds
 *   (the transcript stages, `ai`) run end to end.
 * - ambientContext is the ./ambient.ts slice — Db, the LlmFactory/
 *   DecisionsFactory drivers, PlatformLlm/PlatformDecisions
 *   (ai-provider's ./services layers over the shared ai_endpoint
 *   table), EnvCorrector, and LlmPort when EVAL_ACP_URL is set — plus
 *   the OrchestratorRegistry added here (so the `subworkflow` kind's
 *   serviceOption probe resolves for nested in-memory runs). It is
 *   NOT the app runtime's full capture: AiEndpoints (admin CRUD),
 *   AsrPort, direct DecisionsPort, Credentials/Secrets/Machines and
 *   request-scoped services stay absent, so pack kinds degrade
 *   honestly where they probe them (`{skipped: true}` / disabled
 *   state, never run failures). See ./ambient.ts for the exact list.
 *
 * Requires the worker db (orchestration_* tables live beside
 * job_runs): callers register only when `openWorkerDb()` returned a
 * client — JOBS_DB=off means no durable runs locally.
 */

import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

import type { DbClient } from "@physal/framework/db";
import type {
	JobHandlerRegistry,
	JobRegistration,
	JobsEnqueuer,
} from "@physal/framework/jobs-port";
import {
	ORCHESTRATOR_STEP_KIND,
	OrchestratorRegistry,
	builtinKinds,
	decodeOrchestrationStepPayload,
	loadStoredDefs,
	makeOrchestrationRunner,
	makeOrchestratorRegistry,
	orchestratorStepRegistration,
	type OrchestrationRunnerService,
	type RunOptions,
} from "@physal/framework/orchestrator";

import { buildAmbientContext } from "./ambient.ts";
import { ORCHESTRATION_PACKS } from "./packs.ts";

export interface OrchestrationWorkerDeps {
	/** The worker's DbClient — orchestration_runs/events/node_runs and
	 * orchestration_defs all live in the same db job_runs projects to. */
	readonly db: DbClient;
	/** Jobs enqueuer bound to the SAME Redis transport the worker
	 * consumes — `orchestrator.step` re-enqueues itself through it. */
	readonly jobs: JobsEnqueuer;
	/** Env the ambient pack ports resolve against (driver factories,
	 * llm config) — defaults to process.env; tests inject a record. */
	readonly env?: NodeJS.ProcessEnv;
}

export interface OrchestrationWorker {
	/** The memoized runner — first call pays the stored-def load and
	 * the ambient-context layer build; a failed build clears the memo
	 * so the next call retries. */
	readonly runner: () => Promise<OrchestrationRunnerService>;
	/** `runner.start` — persists a run and enqueues its first step job.
	 * The worker exposes no admin surface today; this exists for tests
	 * and manual `bun -e` driving. */
	readonly startRun: (defId: string, input?: unknown, opts?: RunOptions) => Promise<string>;
	/** Register `orchestrator.step` in the worker's composition-built
	 * job-handler registry — `{runId}` decoded synchronously, runner
	 * construction deferred to first delivery. */
	readonly registerStepHandler: (registry: JobHandlerRegistry) => void;
}

export const makeOrchestrationWorker = (deps: OrchestrationWorkerDeps): OrchestrationWorker => {
	let runnerPromise: Promise<OrchestrationRunnerService> | undefined;
	const runner = (): Promise<OrchestrationRunnerService> => {
		runnerPromise ??= (async () => {
			// builtinKinds + every pack kind: the `ai` kind arrives via
			// aiOrchestrationPack in ./packs.ts (same ordering contract
			// as app-host's orchestratorRegistryLive — a pack kind
			// shadowing a builtin id throws DuplicateKindError here,
			// loudly, at first use).
			const registry = makeOrchestratorRegistry([
				...builtinKinds,
				...ORCHESTRATION_PACKS.flatMap((pack) => pack.kinds),
			]);
			for (const pack of ORCHESTRATION_PACKS) {
				// `def` is optional on OrchestrationPack (kinds-only
				// packs contribute shared vocabulary, no runnable def) —
				// same filter as plugins/pipeline's
				// orchestratorRegistryLive.
				if (pack.def !== undefined) registry.registerDef(pack.def);
			}
			await loadStoredDefs(registry, deps.db);
			// The ambient slice pack kinds probe — ./ambient.ts mirrors
			// the app-host core services durable steps can bind here.
			// OrchestratorRegistry is added on top (the subworkflow
			// kind's serviceOption probe target), same as before.
			const ambient = await buildAmbientContext({ db: deps.db, env: deps.env });
			return makeOrchestrationRunner({
				db: deps.db,
				jobs: deps.jobs,
				registry,
				ambientContext: Context.add(ambient, OrchestratorRegistry, registry),
			});
		})().catch((error: unknown) => {
			runnerPromise = undefined;
			throw error;
		});
		return runnerPromise;
	};

	let registrationPromise: Promise<JobRegistration> | undefined;
	const stepRegistration = (): Promise<JobRegistration> =>
		(registrationPromise ??= runner()
			.then((r) => orchestratorStepRegistration(r))
			.catch((error: unknown) => {
				registrationPromise = undefined;
				throw error;
			}));

	return {
		runner,
		startRun: (defId, input, opts) =>
			runner().then((r) => Effect.runPromise(r.start(defId, input, opts))),
		registerStepHandler: (registry) => {
			registry.register(ORCHESTRATOR_STEP_KIND, {
				decodePayload: decodeOrchestrationStepPayload,
				handle: async (payload, envelope) => {
					const registration = await stepRegistration();
					await registration.handle(payload, envelope);
				},
				idempotent: true,
			});
		},
	};
};
