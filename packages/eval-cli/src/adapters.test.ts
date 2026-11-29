import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { describe, expect, test } from "vitest";

import { EvalPort, ReportPort } from "@physal/framework/eval-core";
import {
	AsrPort,
	CleanupGate,
	DatasetStorePort,
	LlmPort,
	TtsPort,
	type AcousticProfile,
	type EvalQuestion,
	type Sample,
	type TaskEnvelope,
} from "@ktb/eval-consultation";
import { CANNED_ASR, CANNED_EDITS, CANNED_SCRIPT } from "@ktb/eval-adapter-stub";

import {
	capabilityLayer,
	cleanupGateLayer,
	makeHttpAcpTransport,
	makeReadAudioFile,
	modelLayers,
	storeReportLayers,
	stubAsrLayer,
	stubEvalLayer,
	stubLlmLayer,
	stubTtsLayer,
	type WireContext,
} from "./adapters.ts";

const ctx = (over: Partial<WireContext> = {}): WireContext => ({
	workdir: fs.mkdtempSync(path.join(os.tmpdir(), "eval-wire-")),
	profile: "stub",
	env: {},
	...over,
});

const acoustic: AcousticProfile = {
	ttsModel: "stub",
	voiceId: "br_male_1",
	noise: "clean",
	sampleRate: 16000,
};

const envelope: TaskEnvelope = {
	taskId: "t1",
	role: "generator",
	input: "say hi",
	outputSchema: "Text",
};

describe("stub port layers", () => {
	test("TtsPort synthesizes a stub audio ref", async () => {
		const out = await Effect.runPromise(
			Effect.gen(function* () {
				const tts = yield* TtsPort;
				return yield* tts.synthesize({ script: "oi", voiceId: "v1", acoustic });
			}).pipe(Effect.provide(stubTtsLayer)),
		);
		expect(out.audio.uri).toBe("stub://tts/v1");
		expect(out.record.stage).toBe("synthesize");
		expect(out.record.engine).toBe("stub-tts");
	});

	test("AsrPort returns the canned transcript", async () => {
		const out = await Effect.runPromise(
			Effect.gen(function* () {
				const asr = yield* AsrPort;
				return yield* asr.transcribe({ uri: "stub://a" });
			}).pipe(Effect.provide(stubAsrLayer)),
		);
		expect(out.asr).toBe(CANNED_ASR);
		expect(out.record.stage).toBe("transcribe");
	});

	test("LlmPort generate/correct return canned payloads", async () => {
		const out = await Effect.runPromise(
			Effect.gen(function* () {
				const llm = yield* LlmPort;
				const g = yield* llm.generate(envelope);
				const c = yield* llm.correct({ ...envelope, outputSchema: "EditList" });
				return { g, c };
			}).pipe(Effect.provide(stubLlmLayer)),
		);
		expect(out.g.text).toBe(CANNED_SCRIPT);
		expect(out.g.record.stage).toBe("script_gen");
		expect(out.c.edits).toBe(CANNED_EDITS);
		expect(out.c.record.stage).toBe("cleanup");
	});

	test("EvalPort answers every question kind", async () => {
		const questions: EvalQuestion[] = [
			{ id: "n", kind: "noul", text: "t" },
			{ id: "c", kind: "choice", text: "t", options: ["a", "b"] },
			{ id: "c2", kind: "choice", text: "t" },
			{ id: "s", kind: "score", text: "t" },
		];
		const out = await Effect.runPromise(
			Effect.gen(function* () {
				const ev = yield* EvalPort;
				return yield* ev.judge({ state: {}, questions });
			}).pipe(Effect.provide(stubEvalLayer)),
		);
		expect(out.answers).toEqual([
			{ id: "n", kind: "noul", value: true, probability: 0.95 },
			{ id: "c", kind: "choice", value: "a", probability: 0.95 },
			{ id: "c2", kind: "choice", value: "", probability: 0.95 },
			{ id: "s", kind: "score", value: 0, probability: 0.95 },
		]);
		expect(out.record.stage).toBe("judge");
	});
});

describe("capabilityLayer selection", () => {
	test("stub keys return working layers", async () => {
		const layer = capabilityLayer(ctx(), "asr", "stub") as Layer.Layer<AsrPort>;
		const out = await Effect.runPromise(
			Effect.gen(function* () {
				const asr = yield* AsrPort;
				return yield* asr.transcribe({ uri: "x" });
			}).pipe(Effect.provide(layer)),
		);
		expect(out.asr.text).toContain("cabeca");
	});

	test("unknown capability and unknown adapter key throw", () => {
		expect(() => capabilityLayer(ctx(), "ghost", "stub")).toThrow(/no adapter implementation/);
		expect(() => capabilityLayer(ctx(), "tts", "bogus")).toThrow(/no adapter implementation/);
		expect(() => capabilityLayer(ctx(), "asr", "bogus")).toThrow(/no adapter implementation/);
		expect(() => capabilityLayer(ctx(), "llm", "bogus")).toThrow(/no adapter implementation/);
		expect(() => capabilityLayer(ctx(), "eval", "bogus")).toThrow(/no adapter implementation/);
	});

	test("noop llm adapter returns canned generate + empty cleanup", async () => {
		const layer = capabilityLayer(ctx(), "llm", "noop") as Layer.Layer<LlmPort>;
		const out = await Effect.runPromise(
			Effect.gen(function* () {
				const llm = yield* LlmPort;
				const g = yield* llm.generate(envelope);
				const c = yield* llm.correct({ ...envelope, outputSchema: "EditList" });
				return { g, c };
			}).pipe(Effect.provide(layer)),
		);
		expect(out.g.text).toBe(CANNED_SCRIPT);
		expect(out.g.record.engine).toBe("noop-llm");
		expect(out.g.record.stage).toBe("script_gen");
		expect(out.c.edits).toEqual({ ops: [] });
		expect(out.c.record.engine).toBe("noop-llm");
		expect(out.c.record.stage).toBe("cleanup");
	});

	test("non-stub adapters require their env vars", () => {
		expect(() => capabilityLayer(ctx({ profile: "local" }), "llm", "acp")).toThrow(/EVAL_ACP_URL/);
		expect(() => capabilityLayer(ctx({ profile: "local" }), "eval", "jev")).toThrow(/EVAL_JEV_URL/);
		expect(() => capabilityLayer(ctx({ profile: "local-systemone" }), "eval", "systemone")).toThrow(
			/EVAL_SYSTEMONE_URL/,
		);
		expect(() => capabilityLayer(ctx({ profile: "cloud" }), "asr", "workers-ai")).toThrow(
			/EVAL_CF_ACCOUNT_ID/,
		);
		expect(() => capabilityLayer(ctx({ profile: "cloud" }), "llm", "workers-ai")).toThrow(
			/EVAL_CF_ACCOUNT_ID/,
		);
		expect(() => capabilityLayer(ctx({ profile: "cloud" }), "eval", "workers-ai")).toThrow(
			/EVAL_CF_ACCOUNT_ID/,
		);
	});

	test("acp-cli builds a spawned-agent layer with defaults and overrides", () => {
		// Construction only — spawning happens per call at run time.
		expect(() => capabilityLayer(ctx({ profile: "devin" }), "llm", "acp-cli")).not.toThrow();
		expect(() =>
			capabilityLayer(
				ctx({
					profile: "devin",
					env: {
						EVAL_ACP_AGENT_CMD: "claude-agent-acp --verbose",
						EVAL_ACP_CWD: "/tmp/agent-cwd",
						EVAL_ACP_TIMEOUT_MS: "45000",
					},
				}),
				"llm",
				"acp-cli",
			),
		).not.toThrow();
		// Blank/invalid env values fall back to defaults; a blank
		// agent command is a config error, not a spawn of "".
		expect(() =>
			capabilityLayer(
				ctx({
					profile: "devin",
					env: { EVAL_ACP_AGENT_CMD: "  ", EVAL_ACP_TIMEOUT_MS: "abc", EVAL_ACP_CWD: "" },
				}),
				"llm",
				"acp-cli",
			),
		).toThrow(/EVAL_ACP_AGENT_CMD/);
		// EVAL_ACP_PERMISSION accepts the three spec policies; anything
		// else falls back to the transport default (refuse).
		for (const permission of ["allow", "reject", "refuse", "bogus"]) {
			expect(() =>
				capabilityLayer(
					ctx({ profile: "devin", env: { EVAL_ACP_PERMISSION: permission } }),
					"llm",
					"acp-cli",
				),
			).not.toThrow();
		}
	});

	test("openai-compat builds a chat layer with env config and overrides", () => {
		// Construction only — fetch happens per call at run time.
		expect(() => capabilityLayer(ctx({ profile: "local-chat" }), "llm", "openai-compat")).toThrow(
			/EVAL_LLM_BASE_URL/,
		);
		expect(() =>
			capabilityLayer(
				ctx({ profile: "local-chat", env: { EVAL_LLM_BASE_URL: "http://x" } }),
				"llm",
				"openai-compat",
			),
		).toThrow(/EVAL_LLM_MODEL/);
		// Minimal env — optional knobs unset.
		expect(() =>
			capabilityLayer(
				ctx({
					profile: "local-chat",
					env: {
						EVAL_LLM_BASE_URL: "http://localhost:11434/v1",
						EVAL_LLM_MODEL: "qwen3:4b",
					},
				}),
				"llm",
				"openai-compat",
			),
		).not.toThrow();
		// Full env — api key, timeout and fetch override all wire through.
		expect(() =>
			capabilityLayer(
				ctx({
					profile: "local-chat",
					env: {
						EVAL_LLM_BASE_URL: "http://localhost:11434/v1",
						EVAL_LLM_MODEL: "qwen3:4b",
						EVAL_LLM_API_KEY: "sk-test",
						EVAL_LLM_TIMEOUT_MS: "300000",
					},
					fetchImpl: fetch,
				}),
				"llm",
				"openai-compat",
			),
		).not.toThrow();
		// Blank/invalid env values fall back to defaults rather than
		// failing construction.
		for (const timeout of ["abc", "", "0"]) {
			expect(() =>
				capabilityLayer(
					ctx({
						profile: "local-chat",
						env: {
							EVAL_LLM_BASE_URL: "http://localhost:11434/v1",
							EVAL_LLM_MODEL: "qwen3:4b",
							EVAL_LLM_API_KEY: "",
							EVAL_LLM_TIMEOUT_MS: timeout,
						},
					}),
					"llm",
					"openai-compat",
				),
			).not.toThrow();
		}
	});

	test("openai-compat sends structured output unless EVAL_LLM_STRUCTURED_OUTPUT opts out", async () => {
		const sent = async (flag: string | undefined) => {
			let body: Record<string, unknown> = {};
			const fetchImpl = (async (_url: string, init?: RequestInit) => {
				body = JSON.parse((init?.body ?? "") as string);
				return {
					ok: true,
					json: async () => ({ choices: [{ message: { content: '{"ops":[]}' } }] }),
					text: async () => "",
				};
			}) as unknown as typeof fetch;
			const layer = capabilityLayer(
				ctx({
					profile: "local-chat",
					env: {
						EVAL_LLM_BASE_URL: "http://localhost:11434/v1",
						EVAL_LLM_MODEL: "qwen2.5:7b",
						...(flag !== undefined ? { EVAL_LLM_STRUCTURED_OUTPUT: flag } : {}),
					},
					fetchImpl,
				}),
				"llm",
				"openai-compat",
			) as Layer.Layer<LlmPort>;
			await Effect.runPromise(
				Effect.flatMap(LlmPort, (l) =>
					l.correct({ taskId: "t", role: "corrector", input: "raw", outputSchema: "EditList" }),
				).pipe(Effect.provide(layer)),
			);
			return "response_format" in body;
		};
		expect(await sent(undefined)).toBe(true);
		expect(await sent("1")).toBe(true);
		expect(await sent("0")).toBe(false);
		expect(await sent(" False ")).toBe(false);
	});

	test("faster-whisper builds with default and configured endpoints", () => {
		expect(() => capabilityLayer(ctx({ profile: "local" }), "asr", "faster-whisper")).not.toThrow();
		expect(() =>
			capabilityLayer(
				ctx({ profile: "local", env: { EVAL_ASR_URL: "http://asr" }, fetchImpl: fetch }),
				"asr",
				"faster-whisper",
			),
		).not.toThrow();
		// EVAL_ASR_TIMEOUT_MS wires the port timeout; junk values fall
		// back to the 60s default rather than failing construction.
		expect(() =>
			capabilityLayer(
				ctx({ profile: "local", env: { EVAL_ASR_TIMEOUT_MS: "300000" } }),
				"asr",
				"faster-whisper",
			),
		).not.toThrow();
		expect(() =>
			capabilityLayer(
				ctx({ profile: "local", env: { EVAL_ASR_TIMEOUT_MS: "abc" } }),
				"asr",
				"faster-whisper",
			),
		).not.toThrow();
		expect(() =>
			capabilityLayer(
				ctx({ profile: "local", env: { EVAL_ASR_TIMEOUT_MS: "0" } }),
				"asr",
				"faster-whisper",
			),
		).not.toThrow();
		// edge-tts constructs the same way (needs no env).
		expect(() => capabilityLayer(ctx({ profile: "local" }), "tts", "edge-tts")).not.toThrow();
	});

	test("configured adapters build layers", () => {
		// Construction only — the services need live endpoints to run.
		expect(() =>
			capabilityLayer(ctx({ env: { EVAL_ACP_URL: "http://x" } }), "llm", "acp"),
		).not.toThrow();
		expect(() =>
			capabilityLayer(ctx({ env: { EVAL_ACP_URL: "http://x" }, fetchImpl: fetch }), "llm", "acp"),
		).not.toThrow();
		expect(() =>
			capabilityLayer(ctx({ env: { EVAL_JEV_URL: "http://j" } }), "eval", "jev"),
		).not.toThrow();
		expect(() =>
			capabilityLayer(ctx({ env: { EVAL_JEV_URL: "http://x" }, fetchImpl: fetch }), "eval", "jev"),
		).not.toThrow();
		expect(() =>
			capabilityLayer(ctx({ env: { EVAL_SYSTEMONE_URL: "http://s" } }), "eval", "systemone"),
		).not.toThrow();
		expect(() =>
			capabilityLayer(
				ctx({
					env: { EVAL_SYSTEMONE_URL: "http://s", EVAL_SYSTEMONE_MODEL: "m" },
					fetchImpl: fetch,
				}),
				"eval",
				"systemone",
			),
		).not.toThrow();
		// Empty-string model counts as unset.
		expect(() =>
			capabilityLayer(
				ctx({ env: { EVAL_SYSTEMONE_URL: "http://s", EVAL_SYSTEMONE_MODEL: "" } }),
				"eval",
				"systemone",
			),
		).not.toThrow();
		expect(() =>
			capabilityLayer(
				ctx({
					profile: "cloud",
					env: {
						EVAL_CF_ACCOUNT_ID: "a",
						EVAL_CF_API_TOKEN: "t",
						EVAL_ASR_MODEL: "m",
						EVAL_CF_API_ENDPOINT: "http://ep",
					},
					fetchImpl: fetch,
				}),
				"asr",
				"workers-ai",
			),
		).not.toThrow();
		// No fetchImpl → the adapter falls back to global fetch.
		expect(() =>
			capabilityLayer(
				ctx({
					profile: "cloud",
					env: {
						EVAL_CF_ACCOUNT_ID: "a",
						EVAL_CF_API_TOKEN: "t",
						EVAL_ASR_MODEL: "m",
					},
				}),
				"asr",
				"workers-ai",
			),
		).not.toThrow();
		// Empty-string endpoint counts as unset.
		expect(() =>
			capabilityLayer(
				ctx({
					profile: "cloud",
					env: {
						EVAL_CF_ACCOUNT_ID: "a",
						EVAL_CF_API_TOKEN: "t",
						EVAL_ASR_MODEL: "m",
						EVAL_CF_API_ENDPOINT: "",
					},
					fetchImpl: fetch,
				}),
				"asr",
				"workers-ai",
			),
		).not.toThrow();
		// Empty-string env counts as missing.
		expect(() => capabilityLayer(ctx({ env: { EVAL_ACP_URL: "" } }), "llm", "acp")).toThrow(
			/EVAL_ACP_URL/,
		);
	});

	test("workers-ai llm/eval layers build from CF env + model pins", () => {
		const cfEnv = {
			EVAL_CF_ACCOUNT_ID: "acct",
			EVAL_CF_API_TOKEN: "tok",
			EVAL_LLM_MODEL: "@cf/test/llm",
		};
		// Both ports construct; the eval judge falls back to
		// EVAL_LLM_MODEL when EVAL_EVAL_MODEL is unset.
		expect(() =>
			capabilityLayer(ctx({ profile: "cloud", env: cfEnv }), "llm", "workers-ai"),
		).not.toThrow();
		// Optional endpoint + fetchImpl on the LLM port too.
		expect(() =>
			capabilityLayer(
				ctx({
					profile: "cloud",
					env: { ...cfEnv, EVAL_CF_API_ENDPOINT: "http://ep" },
					fetchImpl: fetch,
				}),
				"llm",
				"workers-ai",
			),
		).not.toThrow();
		// Empty-string endpoint counts as unset; no fetchImpl falls back
		// to global fetch.
		expect(() =>
			capabilityLayer(
				ctx({ profile: "cloud", env: { ...cfEnv, EVAL_CF_API_ENDPOINT: "" } }),
				"llm",
				"workers-ai",
			),
		).not.toThrow();
		expect(() =>
			capabilityLayer(ctx({ profile: "cloud", env: cfEnv }), "eval", "workers-ai"),
		).not.toThrow();
		// Optional endpoint + fetchImpl + a dedicated judge model.
		expect(() =>
			capabilityLayer(
				ctx({
					profile: "cloud",
					env: { ...cfEnv, EVAL_EVAL_MODEL: "@cf/test/judge", EVAL_CF_API_ENDPOINT: "http://ep" },
					fetchImpl: fetch,
				}),
				"eval",
				"workers-ai",
			),
		).not.toThrow();
		// Empty-string endpoint counts as unset; an empty
		// EVAL_EVAL_MODEL falls back to EVAL_LLM_MODEL like every
		// other empty-string env read.
		expect(() =>
			capabilityLayer(
				ctx({
					profile: "cloud",
					env: { ...cfEnv, EVAL_EVAL_MODEL: "", EVAL_CF_API_ENDPOINT: "" },
					fetchImpl: fetch,
				}),
				"eval",
				"workers-ai",
			),
		).not.toThrow();
		// Missing model pin is a named env error on both ports.
		expect(() =>
			capabilityLayer(
				ctx({
					profile: "cloud",
					env: { EVAL_CF_ACCOUNT_ID: "a", EVAL_CF_API_TOKEN: "t" },
				}),
				"llm",
				"workers-ai",
			),
		).toThrow(/EVAL_LLM_MODEL/);
		expect(() =>
			capabilityLayer(
				ctx({
					profile: "cloud",
					env: { EVAL_CF_ACCOUNT_ID: "a", EVAL_CF_API_TOKEN: "t" },
				}),
				"eval",
				"workers-ai",
			),
		).toThrow(/EVAL_LLM_MODEL/);
	});

	test("systemone honours a valid timeout override", () => {
		expect(() =>
			capabilityLayer(
				ctx({ env: { EVAL_SYSTEMONE_URL: "http://s", EVAL_SYSTEMONE_TIMEOUT_MS: "5000" } }),
				"eval",
				"systemone",
			),
		).not.toThrow();
		// Empty-string timeout counts as unset.
		expect(() =>
			capabilityLayer(
				ctx({ env: { EVAL_SYSTEMONE_URL: "http://s", EVAL_SYSTEMONE_TIMEOUT_MS: "" } }),
				"eval",
				"systemone",
			),
		).not.toThrow();
	});
});

describe("modelLayers", () => {
	test("builds one layer per needed capability", () => {
		const layers = modelLayers(ctx(), { asr: "stub", llm: "stub", eval: "stub" }, [
			"asr",
			"llm",
			"eval",
		]);
		expect(layers).toHaveLength(3);
	});

	test("missing adapter in the map is an error", () => {
		expect(() => modelLayers(ctx(), {}, ["asr"])).toThrow(/no adapter under profile/);
	});
});

describe("cleanupGateLayer", () => {
	test("stays off without EVAL_CLEANUP_GATE (and on explicit off values)", () => {
		expect(cleanupGateLayer(ctx())).toBeUndefined();
		for (const off of ["", "off", "0", "false", " OFF "]) {
			expect(cleanupGateLayer(ctx({ env: { EVAL_CLEANUP_GATE: off } }))).toBeUndefined();
		}
	});

	test("systemone requires EVAL_SYSTEMONE_URL and builds a working gate", async () => {
		expect(() => cleanupGateLayer(ctx({ env: { EVAL_CLEANUP_GATE: "systemone" } }))).toThrow(
			/EVAL_SYSTEMONE_URL/,
		);
		const gate = cleanupGateLayer(
			ctx({
				env: {
					EVAL_CLEANUP_GATE: "systemone",
					EVAL_SYSTEMONE_URL: "http://127.0.0.1:8009",
					EVAL_SYSTEMONE_MODEL: "wev-x",
					EVAL_SYSTEMONE_TIMEOUT_MS: "5000",
					EVAL_CLEANUP_GATE_THRESHOLD: "0.4",
				},
				// One noul batch: s0 p=0.1 (below), s1 p=0.9 (flagged).
				fetchImpl: (async () =>
					new Response(
						JSON.stringify({
							answers: {
								s0: { type: "noul", noul: 0.1 },
								s1: { type: "noul", noul: 0.9 },
							},
						}),
						{ status: 200 },
					)) as typeof fetch,
			}),
		)!;
		const out = await Effect.runPromise(
			Effect.gen(function* () {
				const g = yield* CleanupGate;
				return yield* g.select({
					sampleId: "s1",
					text: "x",
					segments: [{ text: "a" }, { text: "b" }],
				});
			}).pipe(Effect.provide(gate)),
		);
		expect(out.ranges).toEqual([{ start: 1, end: 1 }]);
	});

	test("scores-file defaults to <workdir>/cleanup-gate-scores.json and honors env path", async () => {
		const c = ctx({ env: { EVAL_CLEANUP_GATE: "scores-file" } });
		const defaultPath = path.join(c.workdir, "cleanup-gate-scores.json");
		fs.writeFileSync(defaultPath, JSON.stringify({}));
		const probe = (layer: NonNullable<ReturnType<typeof cleanupGateLayer>>) =>
			Effect.runPromise(
				Effect.exit(
					Effect.gen(function* () {
						const g = yield* CleanupGate;
						return yield* g.select({ sampleId: "s", text: "t", segments: [] });
					}).pipe(Effect.provide(layer)),
				),
			);
		// Default path exists but holds no entry for the sample —
		// the lookup itself works, the sample misses.
		const miss = await probe(cleanupGateLayer(c)!);
		expect(String(miss)).toContain("no gate scores");
		// Explicit env path: a missing file surfaces its own name.
		const custom = ctx({
			env: {
				EVAL_CLEANUP_GATE: "scores-file",
				EVAL_CLEANUP_GATE_SCORES: "/tmp/definitely-missing-scores.json",
				EVAL_CLEANUP_GATE_THRESHOLD: "not-a-number",
			},
		});
		const gone = await probe(cleanupGateLayer(custom)!);
		expect(String(gone)).toContain("definitely-missing-scores");
	});

	test("a missing or unusable EVAL_SYSTEMONE_TIMEOUT_MS is ignored", () => {
		const env = { EVAL_CLEANUP_GATE: "systemone", EVAL_SYSTEMONE_URL: "http://127.0.0.1:8009" };
		// Absent, unparseable, and non-positive timeouts all fall back
		// to the adapter default instead of failing gate construction.
		expect(cleanupGateLayer(ctx({ env }))).toBeDefined();
		for (const bad of ["", "abc", "0", "-5"]) {
			expect(
				cleanupGateLayer(ctx({ env: { ...env, EVAL_SYSTEMONE_TIMEOUT_MS: bad } })),
			).toBeDefined();
		}
	});

	test("an unknown gate mode throws instead of silently running ungated", () => {
		expect(() => cleanupGateLayer(ctx({ env: { EVAL_CLEANUP_GATE: "magic" } }))).toThrow(
			/unknown EVAL_CLEANUP_GATE/,
		);
	});
});

describe("storeReportLayers", () => {
	test("provides a working store+report pair", async () => {
		const workdir = fs.mkdtempSync(path.join(os.tmpdir(), "eval-sr-"));
		const { store, report } = storeReportLayers(workdir);
		const sample: Sample = {
			id: "s1",
			datasetVersion: "dv",
			origin: "synthetic" as const,
			script: "Doctor: oi? Patient: dor.",
			scriptHash: "h",
			persona: { region: "r", ageBand: "a", register: "f", specialty: "s" },
			gold: { validatedBy: "generator" },
		};
		await Effect.runPromise(
			Effect.gen(function* () {
				const s = yield* DatasetStorePort;
				yield* s.putSample(sample);
				const back = yield* s.getSample("s1");
				expect(back?.id).toBe("s1");
				const r = yield* ReportPort;
				yield* r.append({
					runId: "r1",
					taskId: "t",
					stage: "transcribe",
					engine: "e",
					inputHash: "h",
					startedAt: 0,
				});
				const md = yield* r.render("r1");
				expect(md).toContain("transcribe");
			}).pipe(Effect.provide(Layer.mergeAll(store, report))),
		);
		fs.rmSync(workdir, { recursive: true, force: true });
	});
});

describe("workers-ai adapter wiring", () => {
	const cloudCtx = (): WireContext =>
		ctx({
			profile: "cloud",
			env: {
				EVAL_CF_ACCOUNT_ID: "acct",
				EVAL_CF_API_TOKEN: "tok",
				EVAL_ASR_MODEL: "@cf/test/asr",
			},
			fetchImpl: (async () =>
				new Response(
					JSON.stringify({
						success: true,
						result: { text: "oi", segments: [{ start: 0, end: 1, text: "oi" }] },
					}),
					{ status: 200 },
				)) as typeof fetch,
		});

	test("transcribes a file:// audio ref end-to-end", async () => {
		const c = cloudCtx();
		// Legit eval audio lives under the run workdir (TTS output,
		// dataset blobs) — the reader is confined to it.
		const audioFile = path.join(c.workdir, "tts", "audio", "a.wav");
		fs.mkdirSync(path.dirname(audioFile), { recursive: true });
		fs.writeFileSync(audioFile, new Uint8Array([1, 2, 3]));
		const layer = capabilityLayer(c, "asr", "workers-ai") as Layer.Layer<AsrPort>;
		const out = await Effect.runPromise(
			Effect.gen(function* () {
				const asr = yield* AsrPort;
				return yield* asr.transcribe({ uri: `file://${audioFile}` });
			}).pipe(Effect.provide(layer)),
		);
		expect(out.asr.text).toBe("oi");
		expect(out.asr.segments[0]?.t0).toBe(0);
	});

	test("file:// audio outside the workdir is a typed PortError", async () => {
		const outside = path.join(os.tmpdir(), `eval-outside-${Date.now()}.wav`);
		fs.writeFileSync(outside, new Uint8Array([1, 2, 3]));
		const c = cloudCtx();
		const layer = capabilityLayer(c, "asr", "workers-ai") as Layer.Layer<AsrPort>;
		try {
			const exit = await Effect.runPromise(
				Effect.gen(function* () {
					const asr = yield* AsrPort;
					return yield* asr.transcribe({ uri: `file://${outside}` });
				}).pipe(Effect.exit, Effect.provide(layer)),
			);
			expect(exit._tag).toBe("Failure");
		} finally {
			fs.rmSync(outside, { force: true });
		}
	});

	test("non-file audio uri is a typed PortError", async () => {
		const layer = capabilityLayer(cloudCtx(), "asr", "workers-ai") as Layer.Layer<AsrPort>;
		const exit = await Effect.runPromise(
			Effect.gen(function* () {
				const asr = yield* AsrPort;
				return yield* asr.transcribe({ uri: "stub://nope" });
			}).pipe(Effect.exit, Effect.provide(layer)),
		);
		expect(exit._tag).toBe("Failure");
	});
});

describe("makeReadAudioFile", () => {
	const read = (workdir: string, uri: string) =>
		Effect.runPromise(Effect.exit(makeReadAudioFile(workdir)(uri)));

	test("reads files under the workdir, rejects escapes", async () => {
		const workdir = fs.mkdtempSync(path.join(os.tmpdir(), "eval-ra-"));
		fs.mkdirSync(path.join(workdir, "blobs"), { recursive: true });
		const inside = path.join(workdir, "blobs", "a.wav");
		fs.writeFileSync(inside, new Uint8Array([9, 9]));
		const outside = path.join(os.tmpdir(), `eval-ra-out-${Date.now()}.wav`);
		fs.writeFileSync(outside, new Uint8Array([8]));
		try {
			const ok = await read(workdir, `file://${inside}`);
			expect(ok._tag).toBe("Success");

			// `..` escape and absolute outside paths are refused.
			for (const uri of [
				`file://${workdir}/../escape.wav`,
				`file://${outside}`,
				"stub://nope",
				// Malformed percent-escape — decode falls back to raw.
				"file://%zz",
				// The workdir itself resolves inside the boundary but
				// is a directory — still a typed read error.
				`file://${workdir}`,
			]) {
				const exit = await read(workdir, uri);
				expect(exit._tag).toBe("Failure");
			}
			// A missing file inside the workdir is still a typed error.
			const missing = await read(workdir, `file://${workdir}/nope.wav`);
			expect(missing._tag).toBe("Failure");
		} finally {
			fs.rmSync(workdir, { recursive: true, force: true });
			fs.rmSync(outside, { force: true });
		}
	});
});

describe("makeHttpAcpTransport", () => {
	const request = {
		jsonrpc: "2.0" as const,
		id: "t1",
		method: "task.submit" as const,
		params: { envelope },
	};

	test("returns the decoded response body", async () => {
		const calls: string[] = [];
		const fakeFetch: typeof fetch = async (url, init) => {
			calls.push(typeof url === "string" ? url : url instanceof URL ? url.href : url.url);
			expect(init?.method).toBe("POST");
			return new Response(JSON.stringify({ jsonrpc: "2.0", id: "t1", result: { payload: "hi" } }), {
				status: 200,
			});
		};
		const transport = makeHttpAcpTransport("http://acp.local/", fakeFetch);
		const out = await Effect.runPromise(transport(request));
		expect(calls).toEqual(["http://acp.local"]);
		expect(out).toEqual({ jsonrpc: "2.0", id: "t1", result: { payload: "hi" } });
	});

	test("non-2xx is a typed PortError", async () => {
		const fakeFetch: typeof fetch = async () => new Response("nope", { status: 500 });
		const transport = makeHttpAcpTransport("http://acp", fakeFetch);
		const exit = await Effect.runPromise(Effect.exit(transport(request)));
		expect(exit._tag).toBe("Failure");
	});

	test("transport throw is a typed PortError", async () => {
		const fakeFetch: typeof fetch = async () => {
			throw new Error("conn refused");
		};
		const transport = makeHttpAcpTransport("http://acp", fakeFetch);
		const exit = await Effect.runPromise(Effect.exit(transport(request)));
		expect(exit._tag).toBe("Failure");
	});
});
