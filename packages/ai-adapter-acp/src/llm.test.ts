import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { describe, expect, it, vi } from "vitest";

import { PortError } from "@physal/framework/eval-core";
import { ACP_VERSION, fnvHex, LlmPort, type AcpRequest } from "@ktb/eval-consultation";

import { evalLlmAcpDriver, makeAcpLlm, type AcpTransport } from "./llm.ts";

const respond = (payload: unknown, id = "t-1") => ({
	jsonrpc: ACP_VERSION,
	id,
	result: { payload },
});

const transport = (requests: AcpRequest[], impl: (r: AcpRequest) => unknown): AcpTransport => {
	return (r) =>
		Effect.sync(() => {
			requests.push(r);
			return impl(r);
		});
};

const env = (over?: Record<string, unknown>) => ({
	taskId: "t-1",
	role: "generator" as const,
	input: "i",
	outputSchema: "Text",
	...over,
});

const runGenerate = (t: AcpTransport, sessionId?: string, over?: Record<string, unknown>) =>
	Effect.runPromise(
		Effect.gen(function* () {
			const llm = yield* LlmPort;
			return yield* llm.generate(env(over));
		}).pipe(Effect.provide(makeAcpLlm({ transport: t, sessionId }))),
	);

describe("makeAcpLlm", () => {
	it("generate: encodes, transports, validates, returns text+record", async () => {
		const reqs: AcpRequest[] = [];
		const r = await runGenerate(
			transport(reqs, (r) => respond("texto gerado", r.id)),
			"sess-9",
		);
		expect(r.text).toBe("texto gerado");
		expect(r.record.engine).toBe("acp");
		expect(r.record.runId).toBe("sess-9");
		expect(r.record.stage).toBe("script_gen");
		expect(r.record.inputHash).toMatch(/^[0-9a-f]{8}$/);
		expect("engineVersion" in r.record).toBe(false);
		expect(r.record.latencyMs).toBeGreaterThanOrEqual(0);
		expect(r.record.latencyMs).toBeLessThan(60_000);
		expect(reqs[0]?.method).toBe("task.submit");
		expect(reqs[0]?.params.sessionId).toBe("sess-9");
	});

	it("records engineVersion when the caller supplies one", async () => {
		const r = await Effect.runPromise(
			Effect.gen(function* () {
				const llm = yield* LlmPort;
				return yield* llm.generate(env());
			}).pipe(
				Effect.provide(
					makeAcpLlm({
						transport: transport([], (r) => respond("ok", r.id)),
						engineVersion: "ep-abc123",
					}),
				),
			),
		);
		expect(r.record.engineVersion).toBe("ep-abc123");
	});

	it("correct: decodes EditList payloads", async () => {
		const edits = { ops: [{ at: 0, remove: "a", insert: "b", kind: "fix" }] };
		const reqs: AcpRequest[] = [];
		const layer = makeAcpLlm({ transport: transport(reqs, (r) => respond(edits, r.id)) });
		const r = await Effect.runPromise(
			Effect.gen(function* () {
				const llm = yield* LlmPort;
				return yield* llm.correct(env({ role: "corrector", outputSchema: "EditList" }));
			}).pipe(Effect.provide(layer)),
		);
		expect(r.edits.ops).toHaveLength(1);
		expect(r.record.stage).toBe("cleanup");
	});

	it("transport failure surfaces as typed PortError", async () => {
		const dead: AcpTransport = () =>
			Effect.fail(new PortError({ port: "llm", message: "session dead" }));
		const err = await runGenerate(dead).then(
			() => null,
			(e) => e,
		);
		expect(err).toBeInstanceOf(PortError);
		expect(err.message).toBe("session dead");
	});

	it("generate flows a declared ConsultationScript envelope end-to-end", async () => {
		// S0 script generation declares outputSchema
		// "ConsultationScript" — the adapter must resolve it through the
		// registry, not a hardcoded "Text" literal.
		const reqs: AcpRequest[] = [];
		const r = await runGenerate(
			transport(reqs, (r) => respond("Doctor: o que sente? Patient: nada.", r.id)),
			undefined,
			{ outputSchema: "ConsultationScript" },
		);
		expect(r.text).toBe("Doctor: o que sente? Patient: nada.");
		expect(r.record.runId).toBe("acp");
		expect(reqs[0]?.params.envelope.outputSchema).toBe("ConsultationScript");
	});

	it("hashes the declared input contract including the seed", async () => {
		const r = await runGenerate(
			transport([], (r) => respond("ok", r.id)),
			undefined,
			{
				seed: 7,
			},
		);
		expect(r.record.inputHash).toBe(fnvHex("t-1:Text:i:7"));
	});

	it("generate rejects a validated non-string payload (declared EditList)", async () => {
		const edits = { ops: [{ at: 0, remove: "a", insert: "b", kind: "fix" }] };
		const err = await runGenerate(
			transport([], (r) => respond(edits, r.id)),
			undefined,
			{
				outputSchema: "EditList",
			},
		).then(
			() => null,
			(e) => e,
		);
		expect(err).toBeInstanceOf(PortError);
		expect(err.message).toContain("requires a string payload");
	});

	it("rejects a mis-declared envelope before the transport is touched", async () => {
		let called = 0;
		const layer = makeAcpLlm({
			transport: (r) => {
				called++;
				return Effect.succeed(respond("ok", r.id));
			},
		});
		const err = await Effect.runPromise(
			Effect.gen(function* () {
				const llm = yield* LlmPort;
				// correct() but envelope declares Text — contract mismatch.
				return yield* llm.correct(env({ role: "corrector", outputSchema: "Text" }));
			}).pipe(Effect.provide(layer)),
		).then(
			() => null,
			(e) => e,
		);
		expect(err).toBeInstanceOf(PortError);
		expect(err).toMatchObject({ port: "llm" });
		expect(err.message).toContain("outputSchema=EditList");
		expect(called).toBe(0); // transport never reached
	});

	it("times out a hanging transport as a typed PortError", async () => {
		const hanging: AcpTransport = () => Effect.never;
		const layer = makeAcpLlm({ transport: hanging, timeoutMs: 30 });
		const err = await Effect.runPromise(
			Effect.gen(function* () {
				const llm = yield* LlmPort;
				return yield* llm.generate(env());
			}).pipe(Effect.provide(layer)),
		).then(
			() => null,
			(e) => e,
		);
		expect(err).toBeInstanceOf(PortError);
		expect(err).toMatchObject({ port: "llm" });
		expect(err.message).toContain("timeout after 30ms");
	});

	it("invalid payloads are typed PortErrors, never silent", async () => {
		const r = await runGenerate(transport([], () => respond({ not: "text" }))).then(
			() => null,
			(e) => e,
		);
		expect(r).toBeInstanceOf(PortError);
		expect(r).toMatchObject({ port: "llm" });
	});

	it("agent errors surface with code+message", async () => {
		const agentErr: AcpTransport = (r) =>
			Effect.succeed({ jsonrpc: ACP_VERSION, id: r.id, error: { code: -1, message: "busy" } });
		const r = await runGenerate(agentErr).then(
			() => null,
			(e) => e,
		);
		expect(r.message).toContain("agent error -1");
	});
});

describe("egress declaration", () => {
	const flag = (egress?: boolean) =>
		Effect.runPromise(
			Effect.gen(function* () {
				const llm = yield* LlmPort;
				return llm.egress;
			}).pipe(
				Effect.provide(
					makeAcpLlm({
						transport: () => Effect.succeed({}),
						...(egress !== undefined ? { egress } : {}),
					}),
				),
			),
		);

	it("defaults to egress (remote ACP agent) and honors the override", async () => {
		expect(await flag()).toBe(true);
		expect(await flag(false)).toBe(false);
	});
});

describe("evalLlmAcpDriver", () => {
	it("is eligible only when EVAL_ACP_URL is set", () => {
		expect(evalLlmAcpDriver.when?.({}) ?? true).toBe(false);
		expect(evalLlmAcpDriver.when?.({ EVAL_ACP_URL: "http://acp" }) ?? false).toBe(true);
	});

	it("provides a working LlmPort layer over real fetch (stubbed)", async () => {
		const calls: string[] = [];
		const fetchImpl = (async (input: RequestInfo | URL) => {
			calls.push(String(input));
			return new Response(
				JSON.stringify({ jsonrpc: "2.0", id: "t-9", result: { payload: "resposta" } }),
				{ headers: { "Content-Type": "application/json" } },
			);
		}) as typeof fetch;
		vi.stubGlobal("fetch", fetchImpl);
		try {
			const layer = evalLlmAcpDriver.provides({
				EVAL_ACP_URL: "http://acp.example/",
				EVAL_ACP_SESSION_ID: "sess-42",
				EVAL_LLM_TIMEOUT_MS: "5000",
			}) as Layer.Layer<LlmPort>;
			const out = await Effect.runPromise(
				Effect.flatMap(LlmPort, (l) => l.generate(env({ taskId: "t-9" }))).pipe(
					Effect.provide(layer),
				),
			);
			expect(out.text).toBe("resposta");
			expect(out.record.runId).toBe("sess-42");
			expect(calls[0]).toBe("http://acp.example");
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it("an invalid EVAL_LLM_TIMEOUT_MS falls back to the 60s default", async () => {
		vi.stubGlobal(
			"fetch",
			(async () =>
				new Response("{}", { headers: { "Content-Type": "application/json" } })) as typeof fetch,
		);
		try {
			// NaN timeout still builds the layer — coverage for the
			// default-timeout branch.
			expect(
				evalLlmAcpDriver.provides({
					EVAL_ACP_URL: "http://acp.example",
					EVAL_LLM_TIMEOUT_MS: "not-a-number",
				}),
			).toBeDefined();
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it("non-positive EVAL_LLM_TIMEOUT_MS values still yield the 60s default", async () => {
		vi.stubGlobal(
			"fetch",
			(async () =>
				new Response(JSON.stringify({ jsonrpc: "2.0", id: "t-0", result: { payload: "ok" } }), {
					headers: { "Content-Type": "application/json" },
				})) as typeof fetch,
		);
		try {
			for (const value of ["0", "-5", "not-a-number"]) {
				const layer = evalLlmAcpDriver.provides({
					EVAL_ACP_URL: "http://acp.example",
					EVAL_LLM_TIMEOUT_MS: value,
				}) as Layer.Layer<LlmPort>;
				const out = await Effect.runPromise(
					Effect.flatMap(LlmPort, (l) => l.generate(env({ taskId: "t-0" }))).pipe(
						Effect.provide(layer),
					),
				);
				expect(out.text).toBe("ok");
			}
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it("honors a small valid EVAL_LLM_TIMEOUT_MS", async () => {
		vi.stubGlobal(
			"fetch",
			(async () =>
				new Promise<Response>((resolve) =>
					setTimeout(
						() =>
							resolve(
								new Response(
									JSON.stringify({
										jsonrpc: "2.0",
										id: "t-s",
										result: { payload: "ok" },
									}),
									{ headers: { "Content-Type": "application/json" } },
								),
							),
						60,
					),
				)) as typeof fetch,
		);
		try {
			const layer = evalLlmAcpDriver.provides({
				EVAL_ACP_URL: "http://acp.example",
				EVAL_LLM_TIMEOUT_MS: "20",
			}) as Layer.Layer<LlmPort>;
			const err = await Effect.runPromise(
				Effect.flatMap(LlmPort, (l) => l.generate(env({ taskId: "t-s" }))).pipe(
					Effect.provide(layer),
				),
			).then(
				() => null,
				(e) => e,
			);
			expect(err).toBeInstanceOf(PortError);
		} finally {
			vi.unstubAllGlobals();
		}
	});
});
