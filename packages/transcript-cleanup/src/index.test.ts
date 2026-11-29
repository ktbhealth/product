import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { describe, expect, it } from "vitest";

import type {
	EvalAnswer,
	EvalQuestion,
	RunRecord,
	TaskEnvelope,
} from "@physal/framework/eval-core";
import { EditList, EvalPort, LlmPort, PortError } from "@physal/framework/eval-core";

import {
	CLEANUP_PROMPT,
	cleanupTranscript,
	cleanupTranscriptGated,
	detectAsrErrorRanges,
} from "./index.ts";

const record: RunRecord = {
	runId: "r",
	taskId: "t",
	stage: "judge",
	engine: "stub",
	inputHash: "h",
	startedAt: 0,
};

type Call = { state: unknown; questions: readonly EvalQuestion[] };

const judgeLayer = (calls: Call[]) =>
	Layer.succeed(
		EvalPort,
		EvalPort.of({
			judge: (input) => {
				calls.push(input);
				const answers: EvalAnswer[] = input.questions.map((q) => ({
					id: q.id,
					kind: "noul",
					value: true,
					probability: 0.9,
				}));
				return Effect.succeed({ answers, record });
			},
		}),
	);

const llmLayer = () =>
	Layer.succeed(
		LlmPort,
		LlmPort.of({
			generate: () => Effect.fail(new PortError({ port: "llm", message: "unused" })),
			correct: (_envelope: TaskEnvelope) =>
				Effect.succeed({ edits: { ops: [] } as EditList, record: { ...record } }),
		}),
	);

describe("domain prompt identities", () => {
	it("keeps the persisted cleanup-corrector name", () => {
		expect(CLEANUP_PROMPT.name).toBe("eval.consultation/cleanup-corrector");
		expect(CLEANUP_PROMPT.version).toBe(1);
		expect(typeof CLEANUP_PROMPT.hash).toBe("string");
	});
});

describe("detectAsrErrorRanges", () => {
	const segs = [{ text: "hello" }, { text: "world" }];

	it("defaults to the pt medical judge prompt", async () => {
		const calls: Call[] = [];
		await Effect.runPromise(detectAsrErrorRanges(segs).pipe(Effect.provide(judgeLayer(calls))));
		expect((calls[0]!.state as { task: string }).task).toContain("consulta médica");
	});

	it("selects the en medical prompt via lang", async () => {
		const calls: Call[] = [];
		await Effect.runPromise(
			detectAsrErrorRanges(segs, { lang: "en" }).pipe(Effect.provide(judgeLayer(calls))),
		);
		expect((calls[0]!.state as { task: string }).task).toContain("medical consultation");
	});

	it("lets an explicit prompts override win", async () => {
		const calls: Call[] = [];
		await Effect.runPromise(
			detectAsrErrorRanges(segs, {
				prompts: { task: "custom task", question: (i) => `q${i}` },
			}).pipe(Effect.provide(judgeLayer(calls))),
		);
		expect((calls[0]!.state as { task: string }).task).toBe("custom task");
		expect(calls[0]!.questions[0]!.text).toBe("q0");
	});
});

describe("cleanupTranscript", () => {
	it("stamps the persisted prompt identity on the record", async () => {
		const records: RunRecord[] = [];
		const out = await Effect.runPromise(
			cleanupTranscript({
				taskId: "t",
				raw: "raw text",
				onRecord: (r) => records.push(r),
			}).pipe(Effect.provide(llmLayer())),
		);
		expect(out.corrected).toBe("raw text");
		expect(records[0]!.prompt?.name).toBe("eval.consultation/cleanup-corrector");
	});

	it("cleanupTranscriptGated stamps the same identity", async () => {
		const records: RunRecord[] = [];
		const out = await Effect.runPromise(
			cleanupTranscriptGated({
				taskId: "t",
				raw: "raw text",
				ranges: [{ start: 0, end: 3 }],
				onRecord: (r) => records.push(r),
			}).pipe(Effect.provide(llmLayer())),
		);
		expect(out.corrected).toBe("raw text");
		expect(records[0]!.prompt?.name).toBe("eval.consultation/cleanup-corrector");
	});
});
