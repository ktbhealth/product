/**
 * systemone.ts — DecisionsPort over a System One decision server
 * (`POST /v1/systemone`, TypeSafe wire shape).
 *
 * The wire translation, verdict decode, fetch+timeout+retry shell and
 * `isLoopbackUrl` egress helper all live in this package's shared
 * `systemone-wire` module (re-exported from the index, consumed by
 * `@ktb/eval-adapter-local` too) — this file is only the port
 * binding: the DecisionsPort layer with the PortError
 * `port: "decisions"` tag, bound to the GENERIC decision
 * port (not the eval runner's judge call) so production surfaces
 * (platform decisions, cleanup gates) and eval stages share one wire
 * client. Pure fetch + Schema + Effect — no node:* imports, safe
 * inside workerd. See the shared module's doc for the wire contract,
 * the OpenJev serve command, and the license note.
 *
 * `model` defaults to "wev-latest" (OpenJev's own server-side
 * default); set `model` when pointing at a hosted TypeSafe endpoint
 * that validates model names.
 */

import * as Layer from "effect/Layer";
import type * as Schedule from "effect/Schedule";

import { DecisionsPort, PortError } from "@physal/framework/eval-core";

import { isLoopbackUrl, makeSystemOneJudge } from "./systemone-wire.ts";

export interface SystemOneDecisionsOptions {
	readonly baseUrl: string;
	/** Model name sent in the request body. Opaque to self-hosted
	 * servers (OpenJev ignores it); required by hosted TypeSafe.
	 * Default "wev-latest" — OpenJev's own server-side default. */
	readonly model?: string;
	/** Optional bearer token — sent as `Authorization: Bearer …`.
	 * The TypeSafe wire defines no auth; this exists for hosted
	 * gateways/proxies. Resolved server-side from the endpoint row's
	 * secretRef/vault credential — never persisted. */
	readonly apiKey?: string;
	readonly fetchImpl?: typeof fetch;
	readonly timeoutMs?: number;
	readonly retry?: Schedule.Schedule<unknown, PortError>;
	/** PHI egress declaration — decision state is scrubbed upstream,
	 * but the capability is declared honestly: default auto-derived
	 * from baseUrl (loopback = local-only), override for
	 * remote-but-trusted deployments. */
	readonly egress?: boolean;
}

export const makeSystemOneDecisions = (
	opts: SystemOneDecisionsOptions,
): Layer.Layer<DecisionsPort> =>
	Layer.succeed(
		DecisionsPort,
		DecisionsPort.of({
			egress: opts.egress ?? !isLoopbackUrl(opts.baseUrl),
			judge: makeSystemOneJudge({
				port: "decisions",
				baseUrl: opts.baseUrl,
				...(opts.model !== undefined ? { model: opts.model } : {}),
				...(opts.apiKey !== undefined ? { apiKey: opts.apiKey } : {}),
				...(opts.fetchImpl !== undefined ? { fetchImpl: opts.fetchImpl } : {}),
				...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
				...(opts.retry !== undefined ? { retry: opts.retry } : {}),
			}),
		}),
	);
