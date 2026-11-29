/**
 * systemone.ts — EvalPort over a self-hosted System One decision
 * server (`POST /v1/systemone`, TypeSafe wire shape).
 *
 * The wire translation, verdict decode, fetch+timeout+retry shell and
 * `isLoopbackUrl` egress helper all live in the shared
 * `systemone-wire` module of `@ktb/ai-adapter-systemone` (re-exported
 * from its index) — this file is only the port binding: the EvalPort
 * layer with the PortError `port: "eval"` tag. See that module's doc
 * for the wire contract, the OpenJev serve command, and the license
 * note.
 *
 * `model` defaults to "wev-latest" (OpenJev's own server-side
 * default); set `model`/EVAL_SYSTEMONE_MODEL when pointing at a
 * hosted TypeSafe endpoint that validates model names.
 */

import * as Layer from "effect/Layer";
import type * as Schedule from "effect/Schedule";

import { EvalPort, PortError } from "@physal/framework/eval-core";
import { isLoopbackUrl, makeSystemOneJudge } from "@ktb/ai-adapter-systemone";

export interface SystemOneEvalOptions {
	readonly baseUrl: string;
	/** Model name sent in the request body. Opaque to self-hosted
	 * servers (OpenJev ignores it); required by hosted TypeSafe.
	 * Default "wev-latest" — OpenJev's own server-side default. */
	readonly model?: string;
	readonly fetchImpl?: typeof fetch;
	readonly timeoutMs?: number;
	readonly retry?: Schedule.Schedule<unknown, PortError>;
	/** PHI egress declaration — judge state is scrubbed upstream, but
	 * the capability is declared honestly: default auto-derived from
	 * baseUrl (loopback = local-only), override for remote-but-trusted
	 * deployments. */
	readonly egress?: boolean;
}

export const makeSystemOneEval = (opts: SystemOneEvalOptions): Layer.Layer<EvalPort> => {
	// Tolerate a trailing slash on baseUrl — `${baseUrl}/v1/systemone`
	// would otherwise produce `//v1/systemone` (the shared judge
	// normalizes too; the egress check wants the clean URL).
	const baseUrl = opts.baseUrl.replace(/\/+$/, "");
	return Layer.succeed(
		EvalPort,
		EvalPort.of({
			egress: opts.egress ?? !isLoopbackUrl(baseUrl),
			judge: makeSystemOneJudge({
				port: "eval",
				baseUrl,
				...(opts.model !== undefined ? { model: opts.model } : {}),
				...(opts.fetchImpl !== undefined ? { fetchImpl: opts.fetchImpl } : {}),
				...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
				...(opts.retry !== undefined ? { retry: opts.retry } : {}),
			}),
		}),
	);
};
