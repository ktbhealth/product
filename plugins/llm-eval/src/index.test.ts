import { describe, expect, it } from "vitest";

import { ContributionRegistry, EvalPort } from "@physal/framework/eval-core";
import { LlmPort } from "@ktb/eval-consultation/ports";

import { llmEvalContributions, plugins } from "./index.ts";

describe("llm.eval", () => {
	it("declares the llm/eval capabilities and model stages", () => {
		const registry = new ContributionRegistry();
		for (const c of llmEvalContributions) registry.register(c);

		expect(registry.get("eval.capability", "llm").meta?.port).toBe(LlmPort.key);
		expect(registry.get("eval.capability", "llm").meta?.adapters).toEqual({
			stub: "@ktb/eval-adapter-stub",
			noop: "@ktb/eval-adapter-stub",
			acp: "@ktb/ai-adapter-acp",
			"acp-cli": "@ktb/ai-adapter-node",
			"openai-compat": "@ktb/ai-adapter-openai",
			"workers-ai": "@ktb/eval-adapter-cloud",
		});
		expect(registry.get("eval.capability", "eval").meta?.port).toBe(EvalPort.key);
		expect(registry.get("eval.capability", "eval").meta?.adapters).toEqual({
			stub: "@ktb/eval-adapter-stub",
			jev: "@ktb/eval-adapter-local",
			systemone: "@ktb/eval-adapter-local",
			"workers-ai": "@ktb/eval-adapter-cloud",
		});
		expect(registry.get("eval.stage", "script_gen").meta?.port).toBe(LlmPort.key);
		expect(registry.get("eval.stage", "cleanup").meta?.port).toBe(LlmPort.key);
		expect(registry.get("eval.stage", "judge").meta?.port).toBe(EvalPort.key);
	});

	it("exposes a single plugin manifest carrying its contributions", () => {
		expect(plugins.map((p) => p.id)).toEqual(["llm.eval"]);
		expect(plugins[0]?.contributions).toBe(llmEvalContributions);
	});
});
