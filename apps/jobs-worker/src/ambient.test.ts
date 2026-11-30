import { describe, expect, it } from "vitest";

import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { Db } from "@physal/framework/db";
import {
	DecisionsFactory,
	LlmFactory,
	LlmPort,
	PlatformDecisions,
	PlatformLlm,
} from "@ktb/eval-consultation";
import { EnvCorrector } from "@ktb/plugin-pipeline-transcript/pack";

import { buildAmbientContext, type AmbientServices } from "./ambient.ts";
import { openWorkerDb } from "./db.ts";

/** Real migrated sqlite (:memory:) — the same store main.ts opens. */
const makeTestDb = () => {
	const db = openWorkerDb({ DATABASE_URL: ":memory:" });
	if (db === undefined) throw new Error("test db failed to open");
	return db;
};

const has = <I, S>(ctx: Context.Context<AmbientServices>, key: Context.Key<I, S>): boolean =>
	Option.isSome(Context.getOption(ctx, key));

describe("buildAmbientContext", () => {
	it("binds the pack-port slice: Db, factories, Platform*, EnvCorrector — no LlmPort without EVAL_ACP_URL", async () => {
		const ctx = await buildAmbientContext({ db: makeTestDb(), env: {} });

		expect(has(ctx, Db)).toBe(true);
		expect(has(ctx, LlmFactory)).toBe(true);
		expect(has(ctx, DecisionsFactory)).toBe(true);
		expect(has(ctx, PlatformLlm)).toBe(true);
		expect(has(ctx, PlatformDecisions)).toBe(true);
		expect(has(ctx, EnvCorrector)).toBe(true);
		// eval-llm-acp's `when` gate — absent EVAL_ACP_URL the direct
		// port stays unbound, same as app-host's optionalLayerFor.
		expect(has(ctx, LlmPort)).toBe(false);
	});

	it("binds LlmPort when EVAL_ACP_URL is set (eval-llm-acp driver)", async () => {
		const ctx = await buildAmbientContext({
			db: makeTestDb(),
			env: { EVAL_ACP_URL: "http://127.0.0.1:9999/acp" },
		});
		expect(has(ctx, LlmPort)).toBe(true);
	});

	it("PlatformLlm/PlatformDecisions degrade to null with no platform default endpoint", async () => {
		const ctx = await buildAmbientContext({ db: makeTestDb(), env: {} });
		const platformLlm = Context.get(ctx, PlatformLlm);
		const platformDecisions = Context.get(ctx, PlatformDecisions);
		// Empty ai_endpoint table → defaultLayer() answers null — the
		// degrade contract every consumer relies on. The declared R is
		// `unknown` (factories may read bound credentials); the empty
		// table short-circuits before any service probe, so the cast to
		// a requirement-free effect is honest here.
		await expect(
			Effect.runPromise(platformLlm.defaultLayer() as Effect.Effect<unknown>),
		).resolves.toBeNull();
		await expect(
			Effect.runPromise(platformDecisions.defaultLayer() as Effect.Effect<unknown>),
		).resolves.toBeNull();
	});

	it("EnvCorrector resolves through the env llm config — null with no provider keys", async () => {
		const ctx = await buildAmbientContext({ db: makeTestDb(), env: {} });
		const corrector = Context.get(ctx, EnvCorrector);
		// No ANTHROPIC/OPENAI/LLM keys → envLlmPort is null → the
		// corrector answers null instead of calling a provider. The
		// declared R is `unknown` (provider layers may read bound
		// services); the unconfigured path never probes any.
		await expect(
			Effect.runPromise(corrector.correct("raw transcript text") as Effect.Effect<unknown>),
		).resolves.toBeNull();
	});
});
