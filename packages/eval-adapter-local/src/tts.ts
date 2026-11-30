/**
 * tts.ts — local TtsPort backed by the edge-tts CLI + ffmpeg.
 *
 * Side effects (documented): this is a LOCAL adapter with a NETWORK
 * call — edge-tts speaks to a hosted TTS endpoint, no credentials
 * needed. ffmpeg is fully local. Audio lands under `workDir/audio/`;
 * intermediate files are removed per attempt.
 *
 * Provider details stay at the edge: the domain passes an abstract
 * `voiceId` alias (e.g. "br_male_1"); `voiceMap` resolves it to the
 * engine's voice name here. Engine literals never reach the domain.
 *
 * Resilience: edge-tts is transient-flaky (~20% in the benchmark) —
 * synthesis retries on a Schedule (default: exponential ∩ 3 recurs)
 * and runs under a Semaphore cap (default 2) to avoid rate limiting.
 * Known-permanent failures (retired voices → NoAudioReceived, auth
 * rejection → 401/403) skip the schedule entirely — a dead voice
 * would otherwise burn the full retry budget per sample. ffmpeg
 * degradation is a single invocation per profile.
 *
 * WARNING: script text is sent to a hosted edge-tts endpoint —
 * synthetic scripts only, never real consult/PHI text (LGPD).
 */

import { execFile } from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";

import { PortError } from "@physal/framework/eval-core";
import { TtsPort, type AcousticProfile, type NoiseProfile } from "@ktb/eval-consultation";

import { fsyncDir, fsyncFile } from "./fsx.ts";

export type CliRunner = (cmd: readonly string[]) => Effect.Effect<void, PortError>;

export interface LocalTtsOptions {
	/** Where audio + intermediates land. Created if absent. */
	readonly workDir: string;
	/** Domain voice alias → engine voice name. Unknown alias → PortError. */
	readonly voiceMap: Readonly<Record<string, string>>;
	/** Command executor — injectable for tests; default spawns processes. */
	readonly run?: CliRunner;
	/** Max in-flight edge-tts calls. Default 2. */
	readonly maxConcurrent?: number;
	/** Retry policy for transient synth failures. Default: exp ∩ recurs(3). */
	readonly retry?: Schedule.Schedule<unknown, PortError>;
}

// Verified against `edge-tts --list-voices` + live synthesis
// (edge-tts 7.3.1, 2026-11): Microsoft retired pt-BR-FabioNeural,
// pt-BR-HumbertoNeural and pt-BR-GiovannaNeural — they fail
// deterministically with NoAudioReceived. Only these resolve;
// the _3 aliases duplicate a live voice until Microsoft ships
// more pt voices. Duarte is pt-PT (accent caveat) — the only
// second male voice available.
const DEFAULT_VOICES: Record<string, string> = {
	br_male_1: "pt-BR-AntonioNeural",
	br_male_2: "pt-PT-DuarteNeural",
	br_male_3: "pt-BR-AntonioNeural",
	br_female_1: "pt-BR-FranciscaNeural",
	br_female_2: "pt-BR-ThalitaMultilingualNeural",
	br_female_3: "pt-BR-FranciscaNeural",
};

/** Per-command exec timeouts — edge-tts is a network hop (120s),
 * ffmpeg is local (60s); unknown binaries get the ffmpeg budget. */
const RUN_TIMEOUT_MS: Record<string, number> = {
	"edge-tts": 120_000,
	ffmpeg: 60_000,
};

const runTimeoutMs = (cmd: readonly string[]): number => RUN_TIMEOUT_MS[cmd[0]!] ?? 60_000;

/** edge-tts stderr signatures that will NEVER succeed on retry:
 * - NoAudioReceived — Microsoft retired the voice; the endpoint
 *   accepts the request then streams zero audio, deterministically.
 * - 401/403 — auth rejection / forbidden; credentials or WAF block.
 * - voice-not-found wording — the engine rejected the voice name.
 * Anything else is treated as transient and retried. */
const PERMANENT_TTS_PATTERNS: readonly RegExp[] = [
	/NoAudioReceived/,
	/\b(?:401|403)\b/,
	/(?:voice|speaker)[^\n]*(?:not found|does not exist|invalid)/i,
];

/** True when an edge-tts PortError is a known-permanent failure —
 * those bypass the retry schedule and fail fast. */
export const isPermanentTtsError = (error: PortError): boolean =>
	PERMANENT_TTS_PATTERNS.some((re) => re.test(error.message));

const fsError = (op: string) => (cause: unknown) =>
	new PortError({
		port: "tts",
		message: `${op}: ${cause instanceof Error ? cause.message : /* v8 ignore next -- fs throws Errors */ String(cause)}`,
		cause,
	});

/** Best-effort temp removal — a missing file is not an error. */
const removeFile = (p: string): void => {
	try {
		fs.unlinkSync(p);
	} catch {
		/* temp already gone */
	}
};

/** Real CLI executor: `execFile` argv-style — no shell, so no quoting
 * injection. Exit != 0, timeout kill, or missing binary → typed
 * PortError carrying stderr; interruption kills the child process. */
export const makeDefaultRun =
	(timeoutMs?: number): CliRunner =>
	(cmd) =>
		Effect.callback<void, PortError>((resume) => {
			const child = execFile(
				cmd[0]!,
				[...cmd.slice(1)],
				{ timeout: timeoutMs ?? runTimeoutMs(cmd) },
				(err, _stdout, stderr) => {
					resume(
						err === null
							? Effect.void
							: Effect.fail(
									new PortError({
										port: "tts",
										message: `${cmd[0]} failed: ${String(stderr || err.message).slice(0, 300)}`,
									}),
								),
					);
				},
			);
			return Effect.sync(() => {
				child.kill();
			});
		});

export const defaultRun: CliRunner = makeDefaultRun();

/** ffmpeg args for one degradation pass, per NoiseProfile. Clean and
 * bandpass filter through `-af`; noise variants add a lavfi noise
 * source and mix — still a single ffmpeg invocation. */
export const ffmpegDegradeArgs = (
	input: string,
	output: string,
	profile: AcousticProfile,
): string[] => {
	const sr = String(profile.sampleRate);
	const noiseFilter: Record<Exclude<NoiseProfile, "clean">, { src: string; mix: string }> = {
		clinic: {
			src: "anoisesrc=color=brown:amplitude=0.015",
			mix: "amix=inputs=2:duration=first:weights=1 0.4",
		},
		phone_bandpass: {
			src: "anoisesrc=color=white:amplitude=0.008",
			mix: "amix=inputs=2:duration=first",
		},
		far_mic: { src: "anoisesrc=color=pink:amplitude=0.03", mix: "amix=inputs=2:duration=first" },
	};
	if (profile.noise === "clean") {
		return ["-y", "-i", input, "-af", `aresample=${sr}`, "-ac", "1", output];
	}
	const post =
		profile.noise === "phone_bandpass"
			? `highpass=f=300,lowpass=f=3400,aresample=${sr}`
			: profile.noise === "far_mic"
				? `lowpass=f=4500,volume=0.7,aresample=${sr}`
				: `aresample=${sr}`;
	const n = noiseFilter[profile.noise];
	return [
		"-y",
		"-i",
		input,
		"-f",
		"lavfi",
		"-i",
		n.src,
		"-filter_complex",
		`[0:a][1:a]${n.mix}[m];[m]${post}[out]`,
		"-map",
		"[out]",
		"-ac",
		"1",
		output,
	];
};

export const makeLocalTts = (opts: LocalTtsOptions): Layer.Layer<TtsPort, PortError> =>
	Layer.effect(
		TtsPort,
		Effect.gen(function* () {
			const sem = yield* Semaphore.make(opts.maxConcurrent ?? 2);
			const run = opts.run ?? defaultRun;
			const voices = { ...DEFAULT_VOICES, ...opts.voiceMap };
			const retry =
				opts.retry ?? Schedule.exponential("200 millis").pipe(Schedule.upTo({ times: 3 }));
			yield* Effect.try({
				try: () => fs.mkdirSync(path.join(opts.workDir, "audio"), { recursive: true }),
				catch: fsError("mkdir audio"),
			});

			const synthesize = (input: {
				readonly script: string;
				readonly voiceId: string;
				readonly acoustic: AcousticProfile;
				readonly turns?: readonly { readonly speaker: string; readonly text: string }[];
				readonly speakerVoices?: Readonly<Record<string, string>>;
			}) =>
				sem.withPermits(1)(
					Effect.gen(function* () {
						const started = Date.now();
						const resolveVoice = (alias: string) => {
							const v = voices[alias];
							return v === undefined
								? Effect.fail(
										new PortError({
											port: "tts",
											message: `unknown voice alias: ${alias}`,
										}),
									)
								: Effect.succeed(v);
						};
						const key = crypto
							.createHash("sha256")
							.update(input.script)
							.update(
								JSON.stringify({
									voiceId: input.voiceId,
									speakerVoices: input.speakerVoices ?? null,
									acoustic: input.acoustic,
									// Turn segmentation changes which text each
									// voice speaks — same script/voice with
									// different turns must not share artifact
									// paths (concurrent syntheses would
									// cross-write the same mp3/wav files).
									turns: input.turns ?? null,
								}),
							)
							.digest("hex")
							.slice(0, 24);
						const tmp = path.join(opts.workDir, "audio", `${key}.mp3`);
						const out = path.join(opts.workDir, "audio", `${key}.wav`);

						// edge-tts may leave a partial .mp3 when it fails —
						// drop it on ANY non-success exit (typed failure,
						// defect, interruption), not just when ffmpeg runs.
						const synthOne = (text: string, engineVoice: string, target: string) =>
							run([
								"edge-tts",
								"--voice",
								engineVoice,
								"--text",
								text,
								"--write-media",
								target,
							]).pipe(
								Effect.retry({
									schedule: retry as Schedule.Schedule<unknown, PortError>,
									// Permanent failures (dead voice, auth) retry
									// nothing — one attempt, then propagate.
									while: (error) => !isPermanentTtsError(error),
								}),
								Effect.onExit((exit) =>
									Exit.isSuccess(exit) ? Effect.void : Effect.sync(() => removeFile(target)),
								),
							);

						if (input.turns !== undefined && input.turns.length > 0) {
							// Multi-speaker path: each turn gets its own voice
							// (alias → engine voice via the same map; fallback
							// to voiceId), synthesized to its own mp3 then
							// concatenated with a 350ms silence between turns —
							// adjacent same-speaker turns keep the gap too,
							// it reads as a breath.
							const turnFiles: string[] = [];
							try {
								// Turn synthesis is I/O-bound (hosted endpoint) —
								// fan out with a small cap; an 80-turn anamnesis
								// would otherwise run ~3min serial and starve
								// the per-sample timeout.
								const files = yield* Effect.forEach(
									input.turns,
									(turn, i) =>
										Effect.gen(function* () {
											const alias = input.speakerVoices?.[turn.speaker] ?? input.voiceId;
											const engineVoice = yield* resolveVoice(alias);
											const t = path.join(opts.workDir, "audio", `${key}-t${i}.mp3`);
											yield* synthOne(turn.text, engineVoice, t);
											return t;
										}),
									{ concurrency: 4 },
								);
								turnFiles.push(...files);
								const listPath = path.join(opts.workDir, "audio", `${key}.concat.txt`);
								const silence = path.join(opts.workDir, "audio", `${key}-sil.mp3`);
								yield* run([
									"ffmpeg",
									"-f",
									"lavfi",
									"-i",
									"anullsrc=r=24000:cl=mono",
									"-t",
									"0.35",
									"-y",
									silence,
								]);
								const esc = (f: string) => `file '${f.replace(/'/g, "'\\''")}'`;
								const interleaved = turnFiles.flatMap((f, i) =>
									i === turnFiles.length - 1 ? [esc(f)] : [esc(f), esc(silence)],
								);
								fs.writeFileSync(listPath, interleaved.join("\n"));
								yield* run([
									"ffmpeg",
									"-f",
									"concat",
									"-safe",
									"0",
									"-i",
									listPath,
									"-y",
									tmp,
								]).pipe(
									Effect.onExit((exit) =>
										Effect.sync(() => {
											if (Exit.isFailure(exit)) removeFile(tmp);
										}),
									),
								);
							} finally {
								for (const f of turnFiles) removeFile(f);
								removeFile(path.join(opts.workDir, "audio", `${key}.concat.txt`));
								removeFile(path.join(opts.workDir, "audio", `${key}-sil.mp3`));
							}
						} else {
							const engineVoice = yield* resolveVoice(input.voiceId);
							yield* synthOne(input.script, engineVoice, tmp);
						}

						yield* run(["ffmpeg", ...ffmpegDegradeArgs(tmp, out, input.acoustic)]).pipe(
							Effect.onExit((exit) =>
								Effect.sync(() => {
									removeFile(tmp);
									// A failed ffmpeg can leave a partial `out` —
									// the AudioRef is only returned on success, so
									// the orphan is safe (and litter-free) to drop.
									if (Exit.isFailure(exit)) removeFile(out);
								}),
							),
						);

						// Durable before the AudioRef is returned — a
						// crash after this point must not leave a sample
						// pointing at bytes that never hit the disk.
						yield* Effect.try({
							try: () => {
								fsyncFile(out);
								fsyncDir(path.dirname(out));
							},
							catch: fsError(`fsync ${out}`),
						});
						const size = yield* Effect.try({
							try: () => fs.statSync(out).size,
							catch: fsError(`stat ${out}`),
						});
						const audio = {
							uri: `file://${out}`,
							size,
							contentType: "audio/wav",
						};
						return {
							audio,
							record: {
								runId: "tts",
								taskId: input.voiceId,
								stage: "synthesize",
								engine: "edge-tts",
								inputHash: key,
								startedAt: started,
								latencyMs: Date.now() - started,
							},
						};
					}),
				);

			// edge-tts is a HOSTED endpoint — script text leaves the
			// box, so this port declares egress. The PHI policy ensures
			// only scrubbed scripts reach it for untrusted samples.
			return TtsPort.of({ egress: true, synthesize });
		}),
	);
