import { describe, expectTypeOf, it } from "vitest";

import type {
	CronDispatchResult,
	CronJobInfo as PortCronJobInfo,
	CronRunOutcome,
} from "@ktb/cron-port";
import type { EnqueueJobOptions, JobsEnqueuer as PortJobsEnqueuer } from "@ktb/jobs-port";
import type {
	PubSubTopicInfo as PortPubSubTopicInfo,
	PubSubTopicListing,
	PubSubTransport as PortPubSubTransport,
} from "@ktb/pubsub-port";
import type {
	QueueConsumer as PortQueueConsumer,
	QueueDepthStats,
	QueueInfo as PortQueueInfo,
	QueueTransportKind as PortQueueTransportKind,
} from "@ktb/queues-port";
import type {
	ScheduleEntry as PortScheduleEntry,
	ScheduleEntrySource as PortScheduleEntrySource,
	ScheduleRunSlice,
	ScheduledJob as PortScheduledJob,
	ScheduledJobPatch,
	ScheduledJobStatus as PortScheduledJobStatus,
	ScheduledJobWrite,
} from "@ktb/scheduler-port";

import type {
	CronJobInfo,
	CronRunResult,
	JobEnqueueOptions,
	JobsEnqueuer,
	PubSubTopicInfo,
	PubSubTopicsResult,
	PubSubTransport,
	QueueConsumer,
	QueueDepth,
	QueueInfo,
	QueueTransportKind,
	ScheduleEntryInfo,
	ScheduleEntrySource,
	ScheduleRunSliceInfo,
	ScheduledJobCreateInput,
	ScheduledJobInfo,
	ScheduledJobStatus,
	ScheduledJobUpdateInput,
} from "./runtime.ts";

/**
 * Compile-time parity guard for the structural mirrors declared in
 * runtime.ts. Each mirror exists so plugin code needs no port
 * dependency; these assertions fail typecheck (`vp check`) the moment a
 * port type drifts — a renamed field, a widened union, a changed
 * optionality — instead of letting the mirror silently diverge.
 *
 * Direction convention: `toMatchTypeOf` asserts assignability. Mirrors
 * that intentionally narrow the port for the wire (JsonValue params,
 * console-facing slices) assert mirror → port only; mirrors that are
 * documented subsets/supersets of optional-field-differing ports assert
 * whichever directions actually hold.
 */
describe("runtime mirror parity", () => {
	it("jobs-port mirrors", () => {
		// JobEnqueueOptions drops the port's optional `runAt` deferral —
		// optional extras keep both directions assignable.
		expectTypeOf<JobEnqueueOptions>().toMatchTypeOf<EnqueueJobOptions>();
		expectTypeOf<EnqueueJobOptions>().toMatchTypeOf<JobEnqueueOptions>();
		// The port enqueuer resolves a JobEnvelope; the mirror widens the
		// return to unknown, so only port → mirror holds.
		expectTypeOf<PortJobsEnqueuer>().toMatchTypeOf<JobsEnqueuer>();
	});

	it("cron-port mirrors", () => {
		// CronRunResult flattens CronDispatchResult's `outcome` — the
		// payload half must stay identical to CronRunOutcome.
		expectTypeOf<Omit<CronRunResult, "id">>().toEqualTypeOf<CronRunOutcome>();
		expectTypeOf<CronDispatchResult["outcome"]>().toEqualTypeOf<CronRunOutcome>();
		// The mirror adds the joined `lastRun` slice — port → mirror
		// cannot hold; mirror → port does (extra field is additive).
		expectTypeOf<CronJobInfo>().toMatchTypeOf<PortCronJobInfo>();
	});

	it("queues-port mirrors", () => {
		expectTypeOf<QueueTransportKind>().toEqualTypeOf<PortQueueTransportKind>();
		expectTypeOf<QueueConsumer>().toEqualTypeOf<PortQueueConsumer>();
		expectTypeOf<QueueDepth>().toEqualTypeOf<QueueDepthStats>();
		expectTypeOf<QueueInfo>().toEqualTypeOf<PortQueueInfo>();
	});

	it("pubsub-port mirrors", () => {
		expectTypeOf<PubSubTransport>().toEqualTypeOf<PortPubSubTransport>();
		expectTypeOf<PubSubTopicInfo>().toEqualTypeOf<PortPubSubTopicInfo>();
		expectTypeOf<PubSubTopicsResult>().toEqualTypeOf<PubSubTopicListing>();
	});

	it("scheduler-port mirrors", () => {
		expectTypeOf<ScheduledJobStatus>().toEqualTypeOf<PortScheduledJobStatus>();
		expectTypeOf<ScheduleEntrySource>().toEqualTypeOf<PortScheduleEntrySource>();
		expectTypeOf<ScheduledJobUpdateInput>().toEqualTypeOf<ScheduledJobPatch>();
		// CreateInput omits the port's optional id/status — optional
		// extras keep both directions assignable.
		expectTypeOf<ScheduledJobCreateInput>().toMatchTypeOf<ScheduledJobWrite>();
		expectTypeOf<ScheduledJobWrite>().toMatchTypeOf<ScheduledJobCreateInput>();
		// ScheduledJobInfo narrows `params` to JsonValue for the wire and
		// omits the port's `claimedUntil` claim bookkeeping — only the
		// shared console fields are asserted, field-for-field.
		type SharedJobFields =
			| "id"
			| "kind"
			| "cronExpr"
			| "runAt"
			| "nextRunAt"
			| "lastRunAt"
			| "status"
			| "tenantId"
			| "createdBy"
			| "createdAt"
			| "updatedAt";
		expectTypeOf<Pick<ScheduledJobInfo, SharedJobFields>>().toEqualTypeOf<
			Pick<PortScheduledJob, SharedJobFields>
		>();
		// ScheduleRunSliceInfo makes `error` required (null, never
		// undefined) — mirror → port holds, the reverse does not.
		expectTypeOf<ScheduleRunSliceInfo>().toMatchTypeOf<ScheduleRunSlice>();
		// ScheduleEntryInfo narrows `params` to JsonValue|null for the
		// wire; every other field mirrors ScheduleEntry, so only
		// mirror → port assignability is asserted.
		expectTypeOf<ScheduleEntryInfo>().toMatchTypeOf<PortScheduleEntry>();
	});
});
