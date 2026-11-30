import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { evalLlmAcpDriver } from "@ktb/ai-adapter-acp";
import { systemOneDecisionsDriver } from "@ktb/ai-adapter-systemone";
import { PlatformDecisionsLive, PlatformLlmLive } from "@ktb/ai-provider/services";
import { resolveLlmConfig, type LlmEnv } from "@ktb/app-host/llm-config";
import { correctTranscript } from "@ktb/anamnesis-llm";
import { Db, type DbClient } from "@physal/framework/db";
import {
	DecisionsFactory,
	LlmFactory,
	LlmPort,
	PlatformDecisions,
	PlatformLlm,
} from "@ktb/eval-consultation";
import { evalLlmFactoryDriver } from "@ktb/eval-adapter-local";
import { EnvCorrector } from "@ktb/plugin-pipeline-transcript/pack";

/**
 * ambient.ts — the ambient-context slice the durable orchestration
 * runner's pack kinds probe. This is the worker's counterpart of the
 * subset of app-host's core layer that durable steps can meaningfully
 * bind in THIS process — the same services apps/web's
 * `Effect.context<never>()` capture hands the runner there:
 *
 * - `Db` — the worker's own DbClient (the orchestration_* tables and
 *   ai_endpoint live in the same db job_runs projects to).
 * - `LlmFactory` / `DecisionsFactory` — the always-eligible adapter
 *   drivers app-host's defaultDrivers bind (eval-llm-factory,
 *   systemone-decisions-factory); they resolve ai_endpoint descriptor
 *   rows into concrete port layers per call.
 * - `LlmPort` — only when EVAL_ACP_URL is set (eval-llm-acp driver's
 *   `when`), mirroring app-host's optionalLayerFor(LlmPort.key).
 * - `EnvCorrector` — the transcript env-cleanup stage's durable-safe
 *   port, backed by the same envCorrectTranscript(llmConfig, …) the
 *   web app binds (resolveLlmConfig is shared via @ktb/app-host's
 *   ./llm-config subpath — env vars are composition-root data).
 * - `PlatformLlm` / `PlatformDecisions` — the ai-provider plugin's
 *   default-endpoint capabilities, imported from its React-free
 *   ./services subpath (the manifest index pulls route/UI modules a
 *   Bun worker must not load). They resolve the enabled
 *   scope='platform' is_default ai_endpoint row per call through the
 *   factories above — admin endpoint changes apply without restart,
 *   same as the web app.
 *
 * Deliberately ABSENT (honest degrade, same contract as apps/web):
 * - `AiEndpoints` — the Permissions-gated admin CRUD surface; no pack
 *   kind probes it.
 * - `AsrPort` / `DecisionsPort` direct bindings — the app runtime
 *   binds neither (ASR lives in the eval-cli runner path, decisions
 *   only via PlatformDecisions.defaultLayer), so the worker matches.
 * - `Credentials` / `Secrets` / `Machines` — soft deps descriptorOf
 *   probes via serviceOption; absent they degrade to env-name
 *   secretRefs exactly like a plugin-free app.
 * - `TenantAccess`/`Principal` — request scope; the durable runner
 *   re-binds TenantAccess per run row itself.
 *
 * The built context has no finalizers (every layer is succeed/effect
 * over plain values), so the build scope may close immediately — the
 * context stays valid for the process lifetime, same as the app
 * runtime's ManagedRuntime.
 */

export interface AmbientDeps {
	/** The worker's DbClient — shared by the job_runs projection and
	 * every table the bound services read (ai_endpoint, …). */
	readonly db: DbClient;
	/** Env the driver factories and LLM config resolve against —
	 * defaults to process.env; tests inject a plain record. */
	readonly env?: NodeJS.ProcessEnv;
}

/** The service keys the ambient context MAY carry — every tag the
 * infra slice binds, with LlmPort the only conditional one (present
 * iff EVAL_ACP_URL is set). Typed so tests/composition can
 * `Context.get`/`getOption` without casts; still satisfies the
 * runner's `Context<never>` ambientContext contract. */
export type AmbientServices =
	| Db
	| LlmFactory
	| DecisionsFactory
	| LlmPort
	| EnvCorrector
	| PlatformLlm
	| PlatformDecisions;

/** The string env slice resolveLlmConfig reads. `AI` (the Workers AI
 * binding) cannot arrive via process.env — it stays undefined, same
 * as a Node dev runtime. */
const llmEnv = (env: NodeJS.ProcessEnv): LlmEnv => ({
	ANTHROPIC_API_KEY: env.ANTHROPIC_API_KEY,
	LLM_API_KEY: env.LLM_API_KEY,
	OPENAI_API_KEY: env.OPENAI_API_KEY,
	LLM_BASE_URL: env.LLM_BASE_URL,
	AI_BASE_URL: env.AI_BASE_URL,
	LLM_MODEL: env.LLM_MODEL,
	WORKERS_AI_MODEL: env.WORKERS_AI_MODEL,
});

/** Infra half of the ambient context — everything the Platform*
 * layers probe at build time plus the env corrector. `Layer.provideMerge`
 * on the platform layers below wires these outputs into their
 * construction context (the same mechanism app-host uses to feed core
 * services into plugin layers). */
const infraLive = (deps: AmbientDeps): Layer.Layer<unknown, never, never> => {
	const env = deps.env ?? process.env;
	const llmConfig = resolveLlmConfig(llmEnv(env));
	// Driver provides() return Layer.Any (the driver framework erases
	// the concrete service type) — every driver bound here is a plain
	// Layer.succeed with no requirements, so the cast to a concrete
	// layer is honest (same erasure app-host's layerFor applies).
	return Layer.mergeAll(
		Layer.succeed(Db, deps.db),
		// Always-eligible factories — identical to app-host's
		// defaultDrivers entries (each descriptor carries its own
		// transport; binding them costs nothing until a default
		// endpoint row exists).
		evalLlmFactoryDriver.provides(env) as Layer.Layer<unknown>,
		systemOneDecisionsDriver.provides(env) as Layer.Layer<unknown>,
		// Optional direct LlmPort — the eval-llm-acp driver's `when`
		// gate (EVAL_ACP_URL), mirroring app-host's optionalLayerFor.
		(evalLlmAcpDriver.when?.(env) ?? true)
			? (evalLlmAcpDriver.provides(env) as Layer.Layer<unknown>)
			: Layer.empty,
		Layer.succeed(EnvCorrector, {
			correct: (text: string) => correctTranscript(llmConfig, text),
		}),
	) as Layer.Layer<unknown, never, never>;
};

const ambientLive = (deps: AmbientDeps): Layer.Layer<unknown, never, never> =>
	Layer.mergeAll(PlatformLlmLive, PlatformDecisionsLive).pipe(
		Layer.provideMerge(infraLive(deps)),
	) as Layer.Layer<unknown, never, never>;

/**
 * Build the ambient Context durable steps run under — the worker's
 * replacement for apps/web's runtime `Effect.context<never>()`
 * capture. Callers add process-local services the packs don't own
 * (OrchestratorRegistry for the subworkflow kind) on top.
 */
export const buildAmbientContext = async (
	deps: AmbientDeps,
): Promise<Context.Context<AmbientServices>> =>
	Effect.runPromise(Effect.scoped(Layer.build(ambientLive(deps))));
