import { sliceMessages } from "@physal/framework/i18n";
import type { PageI18nSlice } from "@physal/framework/kernel";
import type { JobRecord } from "@physal/framework/jobs-port";
import type { QueueInfo, AudioStorageStats, QueueDepth } from "@physal/framework/server-fns";
import { PageContainer } from "@physal/framework/ui/components/page-container";
import { PageHeader } from "@physal/framework/ui/components/page-header";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@physal/framework/ui/components/tabs";

import type { AudioJobRow } from "../jobs.ts";
import { I18N_NAMESPACE, opsMessages, queueMessages } from "../i18n.ts";
import { AudioJobsSection, RuntimeSignalsSection } from "./OpsSections.tsx";
import { EnqueueSection, QueuesSection, RunsSection } from "./QueueSections.tsx";

/**
 * /platform/jobs — the consolidated jobs console (merges the retired
 * /platform/ops and /platform/queue pages). Five tabs over two signal
 * families, each honest about degradation:
 *
 * - Queues / Runs / Enqueue: bound queue transports (registry probe),
 *   the job_runs projection and the admin test-enqueue.
 * - Audio jobs: the consultation audio-pipeline projection with admin
 *   retry (failed/stored rows).
 * - Runtime: dev transcription-queue depth, audio bucket storage
 *   stats and the not-yet-instrumented bot-webhook note.
 *
 * `null` in any section means the signal cannot be read — the view
 * renders the unavailable state, never a fabricated empty list.
 */
export interface JobsConsolePageProps {
	readonly queues: readonly QueueInfo[] | null;
	readonly runs: readonly JobRecord[] | null;
	readonly kinds: readonly string[] | null;
	readonly jobs: readonly AudioJobRow[] | null;
	readonly queue: QueueDepth | null;
	readonly storage: AudioStorageStats | null;
	/** DB catalog slice for this route's namespaces. */
	readonly i18n?: PageI18nSlice;
	readonly locale: string;
}

export function JobsConsolePage({
	queues,
	runs,
	kinds,
	jobs,
	queue,
	storage,
	i18n,
	locale,
}: JobsConsolePageProps) {
	const qm = sliceMessages(i18n, I18N_NAMESPACE, queueMessages(locale));
	const om = sliceMessages(i18n, I18N_NAMESPACE, opsMessages(locale));
	return (
		<PageContainer>
			<PageHeader
				title={qm.title}
				description={runs === null ? undefined : qm.description(runs.length)}
			/>
			<Tabs defaultValue="queues">
				<TabsList>
					<TabsTrigger value="queues">{qm.queuesTitle}</TabsTrigger>
					<TabsTrigger value="runs">{qm.runsTitle}</TabsTrigger>
					<TabsTrigger value="enqueue">{qm.enqueueTitle}</TabsTrigger>
					<TabsTrigger value="audio">{om.jobsTitle}</TabsTrigger>
					<TabsTrigger value="runtime">{om.runtimeTitle}</TabsTrigger>
				</TabsList>
				<TabsContent value="queues">
					<QueuesSection queues={queues} m={qm} />
				</TabsContent>
				<TabsContent value="runs">
					<RunsSection runs={runs} kinds={kinds} locale={locale} m={qm} />
				</TabsContent>
				<TabsContent value="enqueue">
					<EnqueueSection kinds={kinds} m={qm} />
				</TabsContent>
				<TabsContent value="audio">
					<AudioJobsSection jobs={jobs} t={om} locale={locale} />
				</TabsContent>
				<TabsContent value="runtime">
					<RuntimeSignalsSection queue={queue} storage={storage} t={om} locale={locale} />
				</TabsContent>
			</Tabs>
		</PageContainer>
	);
}
