import { useMemo, type ReactNode } from "react";

import {
	ConfirmAction,
	SearchInput,
	TablePage,
	useServerMutation,
	useTableQuery,
	type Column,
} from "@physal/framework/views/table";

import { Button } from "@physal/framework/ui/components/button";
import {
	Empty,
	EmptyDescription,
	EmptyHeader,
	EmptyTitle,
} from "@physal/framework/ui/components/empty";
import { JobStatus, type JobStatusValue } from "@physal/framework/ui/components/job-status";
import type { AudioStorageStats, QueueDepth } from "@physal/framework/server-fns";
import { LocalDateTime } from "@physal/framework/views/views";

import { retryAudioJobFn } from "../fns.ts";
import { isAudioRetryable, jobStatusOf, type AudioJobRow } from "../jobs.ts";
import type { OpsMessages } from "../i18n.ts";

const fmtBytes = (bytes: number, locale: string): string => {
	if (bytes < 1024) return `${bytes} B`;
	const units = ["KB", "MB", "GB", "TB"];
	let value = bytes / 1024;
	let unit = 0;
	while (value >= 1024 && unit < units.length - 1) {
		value /= 1024;
		unit += 1;
	}
	return `${value.toLocaleString(locale, { maximumFractionDigits: 1 })} ${units[unit]}`;
};

const statusLabel = (t: OpsMessages, status: string): string => {
	switch (status) {
		case "stored":
			return t.statusStored;
		case "queued":
			return t.statusQueued;
		case "processing":
			return t.statusProcessing;
		case "done":
			return t.statusDone;
		case "failed":
			return t.statusFailed;
		/* v8 ignore next -- unreachable: jobRows are pre-filtered to mapped audio statuses */
		default:
			return status;
	}
};

/** Shared section chrome — dense console card with a titled header. */
function OpsSection({
	title,
	description,
	children,
}: {
	title: string;
	description: string;
	children: ReactNode;
}) {
	return (
		<section className="overflow-hidden rounded-lg border border-border">
			<header className="border-b border-border px-3 py-2">
				<h2 className="text-sm font-medium">{title}</h2>
				<p className="text-xs text-muted-foreground">{description}</p>
			</header>
			<div className="p-3">{children}</div>
		</section>
	);
}

/** Unavailable-signal placeholder — honest "cannot read" state. */
function OpsUnavailable({ t }: { t: OpsMessages }) {
	return (
		<Empty className="border-0 py-6">
			<EmptyHeader>
				<EmptyTitle className="text-sm">{t.unavailableTitle}</EmptyTitle>
				<EmptyDescription className="text-xs">{t.unavailableDescription}</EmptyDescription>
			</EmptyHeader>
		</Empty>
	);
}

/**
 * Audio-pipeline jobs table (ported from the retired /platform/ops
 * page): the consultation audio-job projection with admin retry for
 * failed/stored rows. Uses the shared table kit (`@physal/views/table`):
 * `useTableQuery` predicate search, `TablePage.Table` columns and
 * `ConfirmAction` + `useServerMutation` for the retry flow.
 */
export function AudioJobsSection({
	jobs,
	t,
	locale,
}: {
	/** null = the signal could not be read (Forbidden/runtime missing). */
	jobs: readonly AudioJobRow[] | null;
	t: OpsMessages;
	locale: string;
}) {
	const jobRows = useMemo(
		() => (jobs ?? []).filter((j) => jobStatusOf(j.audioStatus) !== null),
		[jobs],
	);
	const query = useTableQuery<AudioJobRow>({
		rows: jobRows,
		search: {
			predicate: (job, needle) =>
				[job.patientName ?? "", String(job.id), job.audioError ?? ""]
					.join(" ")
					.toLowerCase()
					.includes(needle),
		},
	});
	const retry = useServerMutation<{ consultationId: number }>(retryAudioJobFn);

	const jobColumns: Column<AudioJobRow>[] = [
		{
			key: "id",
			header: t.colConsultation,
			width: "5rem",
			render: (job) => <span className="font-mono text-xs">#{job.id}</span>,
		},
		{
			key: "patientName",
			header: t.colPatient,
			render: (job) => <span className="text-xs">{job.patientName ?? t.noPatient}</span>,
		},
		{
			key: "status",
			header: t.colStatus,
			render: (job) => {
				const badge = jobStatusOf(job.audioStatus) as JobStatusValue;
				return <JobStatus status={badge} label={statusLabel(t, job.audioStatus)} />;
			},
		},
		{
			key: "error",
			header: t.colError,
			render: (job) => (
				<span className="block max-w-56 truncate text-xs text-muted-foreground">
					{job.audioError ?? ""}
				</span>
			),
		},
		{
			key: "createdAt",
			header: t.colCreated,
			align: "right",
			render: (job) => (
				<span className="text-xs text-muted-foreground">
					<LocalDateTime value={job.createdAt} locale={locale} fallback="" />
				</span>
			),
		},
		{
			key: "actions",
			header: t.colActions,
			align: "right",
			render: (job) =>
				isAudioRetryable(job.audioStatus) ? (
					<ConfirmAction
						trigger={(open) => (
							<Button type="button" variant="ghost" size="sm" disabled={retry.busy} onClick={open}>
								{t.retry}
							</Button>
						)}
						title={t.retryTitle}
						description={t.retryDescription(`#${job.id}`)}
						confirmLabel={t.retryConfirm}
						cancelLabel={t.cancel}
						onConfirm={() => retry.mutate({ consultationId: job.id })}
					/>
				) : null,
		},
	];

	return (
		<OpsSection title={t.jobsTitle} description={t.jobsDescription}>
			{jobs === null ? (
				<OpsUnavailable t={t} />
			) : jobRows.length === 0 ? (
				<Empty className="border">
					<EmptyHeader>
						<EmptyTitle>{t.emptyJobsTitle}</EmptyTitle>
						<EmptyDescription>{t.emptyJobsDescription}</EmptyDescription>
					</EmptyHeader>
				</Empty>
			) : (
				<>
					<TablePage.Toolbar
						search={
							<SearchInput
								value={query.q}
								onChange={query.setQ}
								placeholder={t.searchPlaceholder}
								aria-label={t.searchLabel}
							/>
						}
						resultCount={query.isFiltered ? `${query.shown}/${query.total}` : undefined}
					/>
					{retry.error ? <p className="mb-2 text-xs text-destructive">{t.retryError}</p> : null}
					<TablePage.Table
						columns={jobColumns}
						rows={query.rows}
						rowKey={(job) => String(job.id)}
						total={jobRows.length}
						isFiltered={query.isFiltered}
						noMatch={t.noMatch}
						locale={locale}
					/>
				</>
			)}
		</OpsSection>
	);
}

/**
 * Runtime-signal cards (ported from the retired /platform/ops page):
 * the dev transcription-queue depth, the audio bucket storage stats
 * and the bot-webhook section that reports its missing delivery log
 * instead of faking data.
 */
export function RuntimeSignalsSection({
	queue,
	storage,
	t,
	locale,
}: {
	queue: QueueDepth | null;
	storage: AudioStorageStats | null;
	t: OpsMessages;
	locale: string;
}) {
	return (
		<div className="flex flex-col gap-4">
			<OpsSection title={t.queueTitle} description={t.queueDescription}>
				{queue === null ? (
					<OpsUnavailable t={t} />
				) : (
					<dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
						{(
							[
								["pending", t.queuePending],
								["processing", t.queueProcessing],
								["done", t.queueDone],
								["failed", t.queueFailed],
							] as const
						).map(([key, label]) => (
							<div key={key} className="rounded-md border border-border px-3 py-2">
								<dt className="text-xs text-muted-foreground">{label}</dt>
								<dd className="text-lg font-semibold tabular-nums">{queue[key]}</dd>
							</div>
						))}
					</dl>
				)}
			</OpsSection>

			<OpsSection title={t.storageTitle} description={t.storageDescription}>
				{storage === null ? (
					<OpsUnavailable t={t} />
				) : (
					<div className="flex flex-col gap-1">
						<p className="text-sm">
							<span className="font-semibold tabular-nums">
								{t.storageObjects(storage.objects)}
							</span>{" "}
							<span className="text-muted-foreground">· {fmtBytes(storage.bytes, locale)}</span>
						</p>
						{storage.truncated ? (
							<p className="text-xs text-muted-foreground">{t.storageTruncated}</p>
						) : null}
					</div>
				)}
			</OpsSection>

			<OpsSection title={t.webhooksTitle} description={t.webhooksDescription}>
				<p className="text-xs text-muted-foreground">{t.webhooksUnavailable}</p>
			</OpsSection>
		</div>
	);
}
