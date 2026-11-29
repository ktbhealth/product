import { defineStateMachine } from "@physal/framework/statemachine";

/**
 * `audio-status.ts` — the `consultations.audio_status` lifecycle as a
 * `@physal/statemachine` declaration — the single source of the status
 * vocabulary + retry set.
 *
 * States (the `audio_status` column):
 *
 *   none ──attach──▶ stored ──enqueue──▶ queued ──begin──▶ processing ──complete──▶ done
 *     │               │  ▲                │  ▲             │
 *     │               │  └──retry─────────┘  │             ├──fail──▶ failed ──retry──▶ queued
 *     │               └──markZk──▶ zk        └──fail──▶ failed ▲
 *     ├──begin──▶ processing   (markers lost; payload carries the ref)
 *     └──fail──▶ failed
 *   (done/zk are terminal for the job; attach still resets them)
 *
 * Event → write mapping (audio-jobs.ts):
 * - `attach`   — attachAudioRecord: a new recording landed (stored).
 *   Allowed from EVERY state including zk — a zk tenant re-uploading
 *   ciphertext still passes through "stored" before the route flips
 *   it back to "zk" (the upload route calls attach, then the zk gate),
 *   and a re-upload while a job is in flight resets the row exactly
 *   like the unconditional UPDATE did before the machine existed.
 * - `enqueue`  — markAudioQueued / owner "queued" mark after the job
 *   was enqueued. `stored` only: re-marking an already-queued row is
 *   a harmless no-op under the conditional write.
 * - `markZk` — owner "zk" mark (ciphertext, no server
 *   pipeline). `stored` only, same reasoning.
 * - `begin`    — consumer picked the job up (processing). Sources
 *   include `stored` (enqueue marker write lost but the message
 *   arrived), `none` (attach AND enqueue markers both lost — the job
 *   payload still carries the recording ref, the pre-machine
 *   unconditional write processed these), `failed` (a redelivered job
 *   revives a permanently failed row — the pre-machine behavior) plus
 *   `processing` itself (idempotent double-delivery).
 * - `complete` — transcript persisted (done). `processing` only: the
 *   row must have been begun by this job lineage.
 * - `fail`     — permanent pipeline failure (failed + audioError).
 *   Every non-`done` state: the consumer fails rows it never began
 *   (missing object, owner mismatch, unconfigured pipeline) and a
 *   `done` row is always skipped before any failure path.
 * - `retry`    — admin requeue (queued). `stored` (enqueue never
 *   landed) + `failed` (terminal pipeline state) — this pair IS
 *   {@link AUDIO_RETRY_STATUSES}, derived below, not hand-listed.
 *
 * Enforcement: every lifecycle write in audio-jobs.ts is a
 * single-statement UPDATE whose `WHERE audio_status IN (…)` guard is
 * derived from this machine's `predecessors(...)` sets (the
 * eval-validator pattern) — a racing writer can no longer flip a row
 * through an undeclared edge. `attach` stays unconditional by design:
 * its source set is every state, so a guard would be a no-op.
 * `done`/`zk` are `terminal` for job purposes — `attach` remains
 * their only way back to work.
 */
export const consultationAudioMachine = defineStateMachine({
	id: "consultations.audio",
	initial: "none",
	states: {
		none: { on: { attach: "stored", begin: "processing", fail: "failed" } },
		stored: {
			on: {
				attach: "stored",
				enqueue: "queued",
				markZk: "zk",
				begin: "processing",
				retry: "queued",
				fail: "failed",
			},
		},
		queued: {
			on: {
				attach: "stored",
				begin: "processing",
				fail: "failed",
			},
		},
		zk: { on: { attach: "stored", fail: "failed" } },
		processing: {
			on: {
				attach: "stored",
				begin: "processing",
				complete: "done",
				fail: "failed",
			},
		},
		done: { on: { attach: "stored" } },
		failed: { on: { attach: "stored", begin: "processing", retry: "queued", fail: "failed" } },
	},
	terminal: ["done", "zk"],
});

/** The `audio_status` column vocabulary — every value the machine
 * declares, in declaration order. */
export type ConsultationAudioStatus = (typeof consultationAudioMachine.states)[number];

/** The lifecycle events audio-jobs.ts writes map onto. */
export type ConsultationAudioEvent =
	| "attach"
	| "enqueue"
	| "markZk"
	| "begin"
	| "complete"
	| "fail"
	| "retry";

/** `audioStatus` values an admin retry may re-queue — DERIVED from
 * the machine (`retry → queued` sources) so the set can never drift
 * from the declared lifecycle. "queued"/"processing" may have a live
 * delivery in flight, "done" is terminal-success, "none"/"zk" never
 * had a server job. */
export const AUDIO_RETRY_SOURCES: readonly ConsultationAudioStatus[] =
	consultationAudioMachine.predecessors("retry", "queued");

/** Statuses a route "queued" mark (`enqueue`) may leave — `stored`
 * only: the upload route attaches (→stored) immediately before
 * marking, so any other source means the row already moved on. */
export const AUDIO_ENQUEUE_SOURCES: readonly ConsultationAudioStatus[] =
	consultationAudioMachine.predecessors("enqueue", "queued");

/** Statuses a route "zk" mark (`markZk`) may leave — `stored` only,
 * same attach-then-mark ordering as `enqueue`. */
export const AUDIO_MARK_ZK_SOURCES: readonly ConsultationAudioStatus[] =
	consultationAudioMachine.predecessors("markZk", "zk");

/** Statuses the consumer `begin` (→processing) write may leave —
 * `none` (attach+enqueue markers both lost; the payload carries the
 * recording ref), `stored` (enqueue marker write lost but the message
 * arrived), `queued`, `processing` (idempotent double-delivery
 * self-loop) and `failed` (a redelivered job revives a permanently
 * failed row). `zk`/`done` are excluded: the consumer never
 * legitimately begins them. */
export const AUDIO_BEGIN_SOURCES: readonly ConsultationAudioStatus[] =
	consultationAudioMachine.predecessors("begin");

/** Statuses the `complete` (→done) write may leave — `processing`
 * only: the row must have been begun by this job lineage. */
export const AUDIO_COMPLETE_SOURCES: readonly ConsultationAudioStatus[] =
	consultationAudioMachine.predecessors("complete");

/** Statuses a `fail` (→failed) write may leave — every state except
 * terminal `done`, so a stale failure can't overwrite a completed
 * transcription. */
export const AUDIO_FAIL_SOURCES: readonly ConsultationAudioStatus[] =
	consultationAudioMachine.predecessors("fail");
