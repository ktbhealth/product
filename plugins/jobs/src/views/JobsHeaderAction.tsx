import * as React from "react";
import { ListTodoIcon } from "lucide-react";

import { sliceMessages } from "@physal/framework/i18n";
import type { PageI18nSlice } from "@physal/framework/kernel";

import { Button } from "@physal/framework/ui/components/button";
import {
	JobBatchProgress,
	JobEmptyState,
	JobQueue,
	JobStatusTabs,
	type JobStatusFilter,
} from "@physal/framework/ui/components/job-status";
import {
	Popover,
	PopoverContent,
	PopoverHeader,
	PopoverTitle,
	PopoverTrigger,
} from "@physal/framework/ui/components/popover";
import {
	Tooltip,
	TooltipContent,
	TooltipProvider,
	TooltipTrigger,
} from "@physal/framework/ui/components/tooltip";

import { jobFromAudioRow, type AudioJobRow } from "../jobs.ts";
import { jobMessages, I18N_NAMESPACE } from "../i18n.ts";
import { JobsDataContext, type ConsoleJob } from "../context.ts";

const GROUP_ORDER = ["processing", "queued", "failed", "done"] as const;

const jobItemProps = (job: ConsoleJob) => ({
	title: job.title,
	description: job.error ? `${job.description ?? ""} — ${job.error}`.trim() : job.description,
	status: job.status,
	...(job.progress !== undefined ? { progress: job.progress } : {}),
	...(job.meta ? { meta: job.meta } : {}),
});

/**
 * Upsert one live frame into the job list, keyed by job id. Known jobs
 * update in place (a status transition keeps its queue position); new
 * jobs land on top — the stream's backlog is createdAt-desc, so the
 * freshest deltas surface first. A frame mapping to no job removes the
 * id (e.g. the row's audio status reset to a non-job state).
 */
const upsertJob = (
	list: readonly ConsoleJob[],
	id: string,
	job: ConsoleJob | null,
): readonly ConsoleJob[] => {
	const idx = list.findIndex((j) => j.id === id);
	if (job === null) return idx >= 0 ? list.filter((j) => j.id !== id) : list;
	if (idx >= 0) return list.map((j, i) => (i === idx ? job : j));
	return [job, ...list];
};

/**
 * Header action contributed via `portal.header.actions` chrome: a tooltip'd icon
 * button opening a wide popover with the console jobs feed — status
 * filter tabs, batch progress and grouped queue sections. Data comes
 * from JobsDataContext (the host injects it) as the seed; when
 * EventSource is available the component opens /api/jobs — an
 * admin-gated SSE feed that replays the audio-pipeline rows then pushes
 * one fresh row per consultation.audioUpdated event — and upserts each
 * frame by job id (`live` stays null until the first frame so the seed
 * renders meanwhile; without EventSource, e.g. jsdom tests, the seed is
 * authoritative). Empty state when none.
 */
export function JobsHeaderAction({
	i18n,
	locale = "en",
}: {
	readonly i18n?: PageI18nSlice;
	readonly locale?: string;
}) {
	const t = sliceMessages(i18n, I18N_NAMESPACE, jobMessages(locale));
	const seeded = React.useContext(JobsDataContext);
	// null → context seed is authoritative (no live connection yet/ever).
	const [live, setLive] = React.useState<readonly ConsoleJob[] | null>(null);
	const jobs = live ?? seeded;
	const [filter, setFilter] = React.useState<JobStatusFilter>("all");

	React.useEffect(() => {
		if (typeof EventSource === "undefined") return;
		const source = new EventSource("/api/jobs");
		// Each frame is one AudioJobRow (the stream's backlog replays the
		// same projection the loader seeded — upserts dedupe by id).
		source.onmessage = (event) => {
			try {
				const row = JSON.parse(event.data) as AudioJobRow;
				const job = jobFromAudioRow(row, locale, i18n);
				setLive((prev) => upsertJob(prev ?? seeded, `audio-${row.id}`, job));
			} catch {
				// Malformed frame — ignore.
			}
		};
		return () => source.close();
	}, [seeded, locale]);

	const active = jobs.filter((j) => j.status === "queued" || j.status === "processing");

	const visible = filter === "all" ? jobs : jobs.filter((j) => j.status === filter);
	const groups = GROUP_ORDER.map((status) => ({
		status,
		collapsible: status === "done",
		defaultOpen: status !== "done",
		jobs: visible
			.filter((j) => j.status === status)
			.map((j) => ({ ...jobItemProps(j), key: j.id })),
	})).filter((g) => g.jobs.length > 0);

	const counts: Partial<Record<JobStatusFilter, number>> = { all: jobs.length };
	for (const j of jobs) counts[j.status] = (counts[j.status] ?? 0) + 1;

	return (
		<TooltipProvider>
			<Popover>
				<Tooltip>
					<TooltipTrigger
						render={
							<PopoverTrigger
								render={
									<Button variant="ghost" size="icon" className="relative" aria-label={t.label} />
								}
							/>
						}
					>
						<ListTodoIcon className="size-4" />
						{active.length > 0 ? (
							<span className="absolute -top-0.5 -right-0.5 flex size-4 items-center justify-center rounded-full bg-primary text-[9px] font-semibold text-primary-foreground">
								{active.length}
							</span>
						) : null}
					</TooltipTrigger>
					<TooltipContent>{t.label}</TooltipContent>
				</Tooltip>
				<PopoverContent
					align="end"
					className="flex max-h-[min(36rem,calc(100dvh-2rem))] w-96 max-w-[calc(100dvw-2rem)] flex-col p-0"
				>
					<PopoverHeader className="border-b border-border px-3 py-2">
						<PopoverTitle className="text-sm">{t.label}</PopoverTitle>
					</PopoverHeader>
					<div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
						{jobs.length > 0 ? (
							<>
								<JobBatchProgress jobs={jobs.map((j) => j.status)} />
								{/* TabsList is w-fit by default — pin it to the
								    popover width so the five status tabs share it
								    instead of overflowing (long labels truncate). */}
								<JobStatusTabs
									value={filter}
									onValueChange={setFilter}
									counts={counts}
									className="w-full [&_[data-slot=tabs-list]]:w-full [&_[data-slot=tabs-trigger]]:min-w-0 [&_[data-slot=tabs-trigger]>span:nth-of-type(1)]:min-w-0 [&_[data-slot=tabs-trigger]>span:nth-of-type(1)]:truncate"
								/>
								{groups.length > 0 ? (
									<JobQueue groups={groups} className="shrink-0" />
								) : (
									<JobEmptyState
										title={t.emptyFilteredTitle}
										description={t.emptyFilteredDescription}
									/>
								)}
							</>
						) : (
							<JobEmptyState title={t.emptyAllTitle} description={t.emptyAllDescription} />
						)}
					</div>
				</PopoverContent>
			</Popover>
		</TooltipProvider>
	);
}
