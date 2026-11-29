import type { OrchestrationPack } from "@physal/framework/orchestrator";
import { aiOrchestrationPack } from "@ktb/orchestrator-ai";
import { transcriptOrchestrationPack } from "@ktb/plugin-pipeline-transcript/orchestration";

/**
 * packs.ts — plugin-contributed orchestration packs the jobs worker
 * registers alongside `builtinKinds`.
 *
 * apps/web discovers packs through `import.meta.glob` over each
 * plugin's `src/index.ts` (a Vite transform); this process is plain
 * Bun, so the pack list is explicit — add the pack here when a plugin
 * starts contributing `orchestrations`. The list mirrors what
 * app-host's `orchestratorRegistryLive(plugins)` collects today:
 *
 * - pipeline.transcript's `consultation-transcript` def
 *   (@ktb/plugin-pipeline-transcript/orchestration — only that
 *   subpath is imported, never the plugin's index, so UI surfaces
 *   stay out of this process);
 * - ai.provider.services' kinds-only `ai` pack (@ktb/orchestrator-ai —
 *   a package value, not a plugin import).
 *
 * Pack kinds resolve their ambient ports against the runner's
 * ambientContext — see ./ambient.ts for the service slice this
 * process binds (PlatformLlm/PlatformDecisions/EnvCorrector/
 * LlmFactory/DecisionsFactory/…). Ports outside that slice still
 * degrade honestly at fire time (`{skipped: true}` outputs, never
 * run failures).
 */
export const ORCHESTRATION_PACKS: readonly OrchestrationPack[] = [
	transcriptOrchestrationPack,
	aiOrchestrationPack,
];
