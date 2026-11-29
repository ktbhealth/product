import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { and, desc, eq, ne } from "drizzle-orm";

import { Credentials } from "@physal/framework/credentials";
import { Db } from "@physal/framework/db";
import {
	DecisionsFactory,
	LlmFactory,
	PlatformDecisions,
	PlatformLlm,
	type LlmEndpointDescriptor,
} from "@ktb/eval-consultation";
import { Machines, type MachineCard } from "@physal/framework/machines";
import { Secrets } from "@physal/framework/vault";

import { aiEndpoint, type AiEndpoint } from "./schema.ts";

/**
 * services.ts — the ai-provider service layers that are safe to compose
 * OUTSIDE the plugin manifest: no React/route surface, only the
 * ambient-capability bindings orchestration pack kinds probe
 * (PlatformLlm/PlatformDecisions) plus the row→descriptor resolution
 * they share with AiEndpoints. apps/jobs-worker builds exactly this
 * slice into its durable runner's ambientContext; the full
 * AiEndpointsLive admin surface (Permissions-gated CRUD, bridge links)
 * stays in ./index.ts behind the manifest.
 */

/** `secretRef` is an env var NAME, `credential:<id>` (a credentials-
 * store ref, resolved through the credentials service) or
 * `vault:<id>` (a vault secret ref). Resolved secrets are
 * injected into the descriptor as `apiKey` and never leave the
 * server; env names pass through for adapter-side lookup. */
export const descriptorOf = (
	row: AiEndpoint,
): Effect.Effect<LlmEndpointDescriptor, never, unknown> =>
	Effect.gen(function* () {
		const transport = row.transport;
		// Machine registry defaulting: an endpoint bound to a
		// `machine` row inherits sshHost/secretRef when it doesn't spell
		// its own — explicit endpoint fields always win. `Machines.resolve`
		// is the ungated server-side read; absent plugin or missing/
		// disabled machine degrades to the endpoint's own fields.
		let machine: MachineCard | null = null;
		if (row.machineId !== null) {
			const machines = yield* Effect.serviceOption(Machines);
			if (Option.isSome(machines)) {
				machine = yield* machines.value
					.resolve(row.machineId)
					.pipe(Effect.catch(() => Effect.succeed(null)));
			}
		}
		const sshHost = row.sshHost ?? machine?.host ?? null;
		const secretRef = row.secretRef ?? machine?.secretRef ?? null;
		const base: LlmEndpointDescriptor = {
			kind: row.kind === "acp" ? "acp" : row.kind === "systemone" ? "systemone" : "openai",
			baseUrl: row.baseUrl ?? "",
			// DO name for acp+ws bridge endpoints (F3b) — the factory
			// resolves idFromName(endpointId).
			endpointId: row.id,
			...(row.model !== null ? { model: row.model } : {}),
			...(row.sessionId !== null ? { sessionId: row.sessionId } : {}),
			...(row.kind === "acp" && (transport === "child" || transport === "ssh" || transport === "ws")
				? { transport }
				: {}),
			...(row.kind === "acp" && row.agentCmd !== null ? { agentCmd: row.agentCmd } : {}),
			...(row.kind === "acp" && sshHost !== null ? { sshHost } : {}),
			timeoutMs: row.timeoutMs,
		};
		const ref = secretRef;
		if (ref !== null && ref.startsWith("vault:")) {
			const secrets = yield* Effect.serviceOption(Secrets);
			/* v8 ignore next -- soft dep: vault plugin absent */
			if (Option.isNone(secrets)) return base;
			const secret = yield* secrets.value
				.resolve(ref)
				.pipe(Effect.catch(() => Effect.succeed(null)));
			// Deleted/disabled secret leaves the endpoint without a key.
			if (secret === null) return base;
			return { ...base, apiKey: secret };
		}
		if (ref === null || !ref.startsWith("credential:"))
			return { ...base, ...(ref !== null ? { secretRef: ref } : {}) };
		const creds = yield* Effect.serviceOption(Credentials);
		/* v8 ignore next -- soft dep: credentials plugin absent */
		if (Option.isNone(creds)) return base;
		const secret = yield* creds.value.resolve(ref).pipe(
			/* v8 ignore next -- callers gate first; a flipped grant is the only typed failure */
			Effect.catch(() => Effect.succeed(null)),
		);
		/* v8 ignore next -- deleted credential leaves the endpoint without a key */
		if (secret === null) return base;
		return { ...base, apiKey: secret };
	});

// ---------------------------------------------------------------------------
// PlatformLlm — the production surface's default-endpoint capability.
// System path (no principal): the audio pipeline resolves the enabled
// `scope='platform'` `is_default` endpoint through LlmFactory per call,
// so "Set as platform default" applies without a restart. Absent
// factory, missing default, disabled endpoint, or a resolve failure all
// answer null — consumers fall back to env config, then deterministic.
// ---------------------------------------------------------------------------

export const PlatformLlmLive = Layer.effect(
	PlatformLlm,
	Effect.gen(function* () {
		const db = yield* Db;
		const factory = yield* Effect.serviceOption(LlmFactory);
		return PlatformLlm.of({
			defaultLayer: () =>
				Effect.gen(function* () {
					if (Option.isNone(factory)) return null;
					const rows = yield* Effect.promise(() =>
						db
							.select()
							.from(aiEndpoint)
							.where(
								and(
									eq(aiEndpoint.scope, "platform"),
									eq(aiEndpoint.isDefault, true),
									eq(aiEndpoint.enabled, true),
									// Generative kinds only — a `systemone`
									// platform default belongs to
									// PlatformDecisions, and LlmFactory would
									// reject the kind anyway.
									ne(aiEndpoint.kind, "systemone"),
								),
							)
							.orderBy(desc(aiEndpoint.id)),
					);
					const row = rows[0];
					if (row === undefined) return null;
					const descriptor = yield* descriptorOf(row);
					return yield* factory.value.resolve(descriptor);
				}).pipe(
					Effect.catch((error) =>
						Effect.logWarning("platform default endpoint resolution failed", {
							error: String(error),
						}).pipe(Effect.as(null)),
					),
				),
		});
	}),
);

// ---------------------------------------------------------------------------
// PlatformDecisions — the decision-model sibling of PlatformLlm: the
// enabled `scope='platform'` `is_default` endpoint OF KIND `systemone`,
// resolved through DecisionsFactory per call. Same degrade-to-null
// contract: absent factory, missing default, or a resolve failure all
// answer null and consumers fall back to env-derived decision config.
// ---------------------------------------------------------------------------

export const PlatformDecisionsLive = Layer.effect(
	PlatformDecisions,
	Effect.gen(function* () {
		const db = yield* Db;
		const factory = yield* Effect.serviceOption(DecisionsFactory);
		return PlatformDecisions.of({
			defaultLayer: () =>
				Effect.gen(function* () {
					if (Option.isNone(factory)) return null;
					const rows = yield* Effect.promise(() =>
						db
							.select()
							.from(aiEndpoint)
							.where(
								and(
									eq(aiEndpoint.scope, "platform"),
									eq(aiEndpoint.isDefault, true),
									eq(aiEndpoint.enabled, true),
									eq(aiEndpoint.kind, "systemone"),
								),
							)
							.orderBy(desc(aiEndpoint.id)),
					);
					const row = rows[0];
					if (row === undefined) return null;
					const descriptor = yield* descriptorOf(row);
					return yield* factory.value.resolve(descriptor);
				}).pipe(
					Effect.catch((error) =>
						Effect.logWarning("platform decision endpoint resolution failed", {
							error: String(error),
						}).pipe(Effect.as(null)),
					),
				),
		});
	}),
);
