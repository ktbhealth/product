import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import {
	ArrowLeftIcon,
	CheckIcon,
	ClipboardCheckIcon,
	ClockIcon,
	PencilIcon,
	QuoteIcon,
	TriangleAlertIcon,
	XIcon,
} from "lucide-react";
import type { Locale as CalendarLocale } from "react-day-picker";
import { enUS, es, ptBR } from "react-day-picker/locale";

import type { Anamnesis, AnamnesisSectionKey } from "@ktb/anamnesis";
import { sliceMessages } from "@physal/framework/i18n";
import type { PageI18nSlice } from "@physal/framework/kernel";
import { LocalDateTime } from "@physal/framework/views/views";

import { Badge } from "@physal/framework/ui/components/badge";
import { Button } from "@physal/framework/ui/components/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@physal/framework/ui/components/card";
import { Calendar } from "@physal/framework/ui/components/calendar";
import {
	Empty,
	EmptyContent,
	EmptyDescription,
	EmptyHeader,
	EmptyMedia,
	EmptyTitle,
} from "@physal/framework/ui/components/empty";
import { PageContainer } from "@physal/framework/ui/components/page-container";
import { PageHeader } from "@physal/framework/ui/components/page-header";
import { Popover, PopoverContent, PopoverTrigger } from "@physal/framework/ui/components/popover";
import { ScrollArea } from "@physal/framework/ui/components/scroll-area";
import {
	AnamnesisAudioSegment,
	AnamnesisReview,
	AnamnesisSection,
	AnamnesisSectionBody,
	PendingDataStrip,
	type AnamnesisTranscriptTurn,
} from "@ktbhealth/ui/components/anamnesis-review";
import {
	ConfidenceBanner,
	ReviewFooter,
	ReviewHeader,
	ReviewStepTabs,
	TranscriptFeed,
	TranscriptSegment as ReviewSegmentCard,
	type ReviewTurn,
} from "@ktbhealth/ui/components/transcript-review";

import {
	parseTranscriptSegments,
	resolveSegmentStart,
	type TranscriptSegment,
} from "../segments.ts";
import {
	parseTranscriptEdits,
	serializeTranscriptEdits,
	type TranscriptEditEntry,
} from "../transcript-edits.ts";
import {
	bytesToB64,
	editsBaseText,
	projectTranscript,
	segBaseOffsets,
	segProjOffset,
	TranscriptEditSession,
} from "../transcript-projection.ts";
import { consultationMessages, I18N_NAMESPACE } from "../i18n.ts";
import { isDeferred, reviewDone, type ConsultationListItem } from "./ConsultationsPage.tsx";
import type { ConsultationDetail, ConsultationDetailApi } from "./ConsultationDetailPage.tsx";
import { evidenceRegex, markedText, ReviewAudioPlayer, useZkAudioUrl } from "./-transcript.tsx";
import { BADGE_TONES, speakerNumber } from "./-ui.ts";
import { decryptConsultation, isEnvelope, parseAnamnesis, type ConsultationZk } from "../zk.ts";

/** Whisper `avg_logprob` below this marks a segment as uncertain — the
 * "conflict markers" of the PR-review metaphor. */
const UNCERTAIN_LOGPROB = -0.5;

const CALENDAR_LOCALES: Record<string, CalendarLocale> = {
	en: enUS,
	"pt-BR": ptBR,
	es,
};

type Step = "transcript" | "anamnesis";

const fmtTime = (s: number) =>
	`${Math.floor(s / 60)}:${Math.floor(s % 60)
		.toString()
		.padStart(2, "0")}`;

/**
 * Guided end-of-day review (PL-023): a PR-review-style shell where the
 * physician clears the pending queue item by item — transcript step
 * (karaoke + inline corrections over a Loro edit log) then anamnesis
 * step (evidence on click, approve & next). Viewing stays on the
 * detail page; this screen is for *working*.
 */
export function ReviewModePage({
	queue,
	c,
	author,
	api,
	i18n,
	locale = "en",
	portalBase,
	zk,
}: {
	/** Pending + deferred queue rows for the rail (PL-022 list shape). */
	queue: readonly ConsultationListItem[];
	/** Current item; null renders the queue overview / session summary. */
	c: ConsultationDetail | null;
	/** Author id stamped into new edit-log entries. */
	author?: string | null;
	api?: ConsultationDetailApi;
	i18n?: PageI18nSlice;
	locale?: string;
	portalBase: string;
	zk?: ConsultationZk;
}) {
	const t = sliceMessages(i18n, I18N_NAMESPACE, consultationMessages(locale));
	const navigate = useNavigate();
	const router = useRouter();
	const now = Date.now();
	const [doneIds, setDoneIds] = useState<readonly number[]>([]);
	const pending = queue.filter(
		(q) => !isDeferred(q, now) && !reviewDone(q) && !doneIds.includes(q.id),
	);
	const deferred = queue.filter(
		(q) => isDeferred(q, now) && !reviewDone(q) && !doneIds.includes(q.id),
	);
	const markDone = (id: number) => setDoneIds((ids) => [...ids, id]);
	const reviewHref = (id: number | null) =>
		id === null ? `${portalBase}/review` : `${portalBase}/review/${id}`;
	/** Next pending id in rail order (id DESC — same traversal as
	 * `nextPendingReviewId`), excluding the row just finished. */
	const nextAfter = (id: number | null) => pending.find((q) => q.id !== id)?.id ?? null;
	const goNext = (id: number | null) => void navigate({ to: reviewHref(nextAfter(id)) });

	// The review workspace pins to the viewport: the page itself never
	// scrolls — the queue rail and the transcript list carry their own
	// scroll instead. The available height is measured, not guessed:
	// header/footer live in the app shell and their sizes vary.
	const frameRef = useRef<HTMLDivElement>(null);
	const hasItem = c !== null;
	useEffect(() => {
		const el = frameRef.current;
		/* v8 ignore next -- every render path attaches frameRef, so the ref is never null here */
		if (!el) return;
		const fit = () => {
			const footer = document.querySelector("footer");
			const reserve = (footer?.getBoundingClientRect().height ?? 0) + 16;
			el.style.height = `${Math.max(320, window.innerHeight - el.getBoundingClientRect().top - reserve)}px`;
		};
		fit();
		window.addEventListener("resize", fit);
		return () => window.removeEventListener("resize", fit);
	}, [hasItem]);

	// ---- queue overview / session summary (no item selected) ----
	if (c === null) {
		return (
			<PageContainer ref={frameRef} className="max-w-none flex min-h-0 flex-col overflow-hidden">
				<PageHeader
					className="shrink-0"
					title={t.review.title}
					actions={
						<Button
							variant="ghost"
							size="sm"
							nativeButton={false}
							render={<Link to={`${portalBase}/consultations`} />}
						>
							<ArrowLeftIcon data-icon="inline-start" />
							{t.review.backToConsultations}
						</Button>
					}
				/>
				{pending.length === 0 ? (
					<Empty className="min-h-0 flex-1 border bg-card px-6 py-16">
						<EmptyHeader>
							<EmptyMedia variant="icon">
								<ClipboardCheckIcon />
							</EmptyMedia>
							<EmptyTitle>{t.review.queueEmptyTitle}</EmptyTitle>
							<EmptyDescription>
								{t.review.queueEmptyDescription}
								{doneIds.length > 0 ? ` · ${t.review.sessionDone(doneIds.length)}` : ""}
							</EmptyDescription>
						</EmptyHeader>
						<EmptyContent>
							<Button
								variant="outline"
								size="sm"
								nativeButton={false}
								render={<Link to={`${portalBase}/consultations`} />}
							>
								{t.review.backToConsultations}
							</Button>
						</EmptyContent>
					</Empty>
				) : (
					<Card className="flex min-h-0 flex-1 flex-col">
						<CardHeader>
							<CardTitle className="text-base">{t.review.queueLabel}</CardTitle>
							<span className="text-xs text-muted-foreground">
								{t.review.pendingCount(pending.length)}
							</span>
						</CardHeader>
						<CardContent className="min-h-0 flex-1 overflow-y-auto p-0">
							<QueueList items={pending} href={reviewHref} t={t} />
							{deferred.length > 0 ? (
								<QueueList items={deferred} href={reviewHref} t={t} dimmed />
							) : null}
						</CardContent>
					</Card>
				)}
			</PageContainer>
		);
	}

	// ---- item view ----
	const transcriptOk = c.transcriptReviewedAt != null;
	const anamnesisOk =
		c.anamnesisReviewedVersion != null && c.anamnesisReviewedVersion === c.anamnesisVersion;
	// Context-bar status chips — same semantics as the queue-rail chips:
	// parked (deferred in the future), stale (approved anamnesis version
	// no longer current) and the audio pipeline state.
	const itemDeferred = c.deferredUntil != null && new Date(c.deferredUntil).getTime() > now;
	const itemStale = c.anamnesisReviewedAt != null && c.anamnesisVersion != null && !anamnesisOk;
	// `ConsultationDetail` carries no duration; the queue row does —
	// fall back to the last segment end (ZK rows decrypt client-side,
	// so the raw column may be an envelope the parser rejects → []).
	const queueDuration = queue.find((q) => q.id === c.id)?.audioDurationSec;
	const segmentDuration = (() => {
		const segs = parseTranscriptSegments(c.transcriptSegments);
		return segs.length > 0 ? segs[segs.length - 1]!.end : undefined;
	})();
	const audioDurationSec = queueDuration ?? segmentDuration;

	return (
		<PageContainer ref={frameRef} className="max-w-none flex min-h-0 flex-col overflow-hidden">
			{/* Review cockpit — one centered column, as in the catalog's
			 * TranscriptReview screen. The queue lives behind the header
			 * button; the overview route lists it. */}
			<div className="mx-auto flex min-h-0 w-full max-w-5xl flex-1 flex-col gap-6">
				<ReviewHeader
					className="shrink-0"
					title={t.review.title}
					patient={{
						name: c.patientName ?? `#${c.id}`,
						consultationNumber: `#${c.id}`,
						consultedAt: <LocalDateTime value={c.createdAt} />,
						durationSec: audioDurationSec,
					}}
					actions={
						<>
							{itemDeferred ? (
								<Badge variant="secondary" className={`text-[10px] ring-1 ${BADGE_TONES.neutral}`}>
									{t.review.deferredTag}
								</Badge>
							) : null}
							{itemStale ? (
								<Badge variant="secondary" className={`text-[10px] ring-1 ${BADGE_TONES.blue}`}>
									{t.list.staleBadge(c.anamnesisVersion!)}
								</Badge>
							) : null}
							{c.audioKey === null ? (
								<Badge variant="secondary" className={`text-[10px] ring-1 ${BADGE_TONES.neutral}`}>
									{t.review.noAudioTag}
								</Badge>
							) : AUDIO_IN_FLIGHT.has(c.audioStatus) ? (
								<Badge variant="secondary" className={`text-[10px] ring-1 ${BADGE_TONES.blue}`}>
									{t.review.audioProcessingTag}
								</Badge>
							) : null}
							{api?.deferConsultation ? (
								<DeferControl
									c={c}
									api={api}
									locale={locale}
									label={t.detail.deferLabel}
									onDone={() => void router.invalidate()}
								/>
							) : null}
							<Button
								variant="secondary"
								size="sm"
								nativeButton={false}
								title={
									doneIds.length > 0
										? `${t.review.pendingCount(pending.length)} · ${t.review.sessionDone(doneIds.length)}`
										: t.review.pendingCount(pending.length)
								}
								render={<Link to={reviewHref(null)} />}
							>
								<ArrowLeftIcon data-icon="inline-start" />
								{t.review.queueLabel}
								<span className="ml-1 flex size-5 items-center justify-center rounded-full bg-primary/15 font-mono text-[11px] font-semibold text-primary">
									{pending.length}
								</span>
							</Button>
						</>
					}
				/>
				<ReviewItem
					key={c.id}
					c={c}
					api={api}
					t={t}
					author={author}
					zk={zk}
					transcriptOk={transcriptOk}
					anamnesisOk={anamnesisOk}
					onFinish={() => {
						markDone(c.id);
						goNext(c.id);
					}}
				/>
			</div>
		</PageContainer>
	);
}

type Slice = ReturnType<typeof consultationMessages>;

/** Anamnesis confidence scale (alta/media/baixa) → the ui review
 * blocks' high/medium/low. */
const ANAMNESIS_CONFIDENCE = { alta: "high", media: "medium", baixa: "low" } as const;

const AUDIO_IN_FLIGHT = new Set(["stored", "queued", "processing"]);

/** Speaker display name (P-118): SPEAKER_NN → localized "Speaker N";
 * named speakers keep their label; undiarized rows get the generic one. */
const speakerName = (t: Slice, speaker: string | undefined): string => {
	if (speaker === undefined) return t.transcriptPanel.speakerUnknown;
	const n = speakerNumber(speaker);
	return n !== null ? t.transcriptPanel.speakerN(n) : speaker;
};

/** Role of a canonical speaker name; SPEAKER_NN and unrecognized
 * labels assert no role. */
const speakerKind = (speaker: string | undefined): "physician" | "patient" | null => {
	if (speaker === "Doctor" || speaker === "Médico") return "physician";
	if (speaker === "Patient" || speaker === "Paciente") return "patient";
	return null;
};

/** Steps still owed on a queue row — mirrors `reviewDone`: transcript
 * unstamped, and anamnesis whose approved version is missing or stale. */
const pendingSteps = (q: ConsultationListItem, t: Slice): string[] => {
	const steps: string[] = [];
	if (q.transcriptReviewedAt == null) steps.push(t.review.stepTranscript);
	if (q.hasAnamnesis && q.anamnesisReviewedVersion !== q.anamnesisVersion) {
		steps.push(t.review.stepAnamnesis);
	}
	return steps;
};

/** One rail/overview row: patient, chief complaint, recording duration
 * and the pending steps — the doctor picks what fits the time they
 * have (a 4-min item vs a 30-min one). */
function QueueList({
	items,
	href,
	t,
	dimmed,
}: {
	items: readonly ConsultationListItem[];
	href: (id: number | null) => string;
	t: Slice;
	dimmed?: boolean;
}) {
	return (
		<ul className={`divide-y divide-border ${dimmed ? "opacity-60" : ""}`}>
			{items.map((q) => {
				const chips: { label: string; tone: string }[] = pendingSteps(q, t).map((s) => ({
					label: s,
					tone: BADGE_TONES.blue,
				}));
				if (q.audioKey === null)
					chips.push({ label: t.review.noAudioTag, tone: BADGE_TONES.neutral });
				else if (AUDIO_IN_FLIGHT.has(q.audioStatus ?? "")) {
					chips.push({ label: t.review.audioProcessingTag, tone: BADGE_TONES.blue });
				}
				if (dimmed) chips.push({ label: t.review.deferredTag, tone: BADGE_TONES.neutral });
				return (
					<li key={q.id}>
						<Link
							to={href(q.id)}
							className="flex items-start gap-2 px-3 py-2.5 text-sm transition-colors hover:bg-muted/60"
						>
							<div className="min-w-0 flex-1 space-y-1">
								<div className="flex items-center gap-2">
									<span className="truncate">{q.patientName ?? `#${q.id}`}</span>
									{q.audioDurationSec != null ? (
										<span className="shrink-0 font-mono text-[10px] text-muted-foreground tabular-nums">
											{fmtTime(q.audioDurationSec)}
										</span>
									) : null}
								</div>
								{q.chiefComplaint ? (
									<p className="truncate text-xs text-muted-foreground">{q.chiefComplaint}</p>
								) : null}
								{chips.length > 0 ? (
									<div className="flex flex-wrap items-center gap-1">
										{chips.map((chip) => (
											<Badge
												key={chip.label}
												variant="secondary"
												className={`text-[10px] ring-1 ${chip.tone}`}
											>
												{chip.label}
											</Badge>
										))}
									</div>
								) : /* v8 ignore next -- pending/deferred rows always carry at least one step chip */ null}
							</div>
							<span className="shrink-0 pt-0.5 text-xs text-muted-foreground">
								<LocalDateTime value={q.createdAt} />
							</span>
						</Link>
					</li>
				);
			})}
		</ul>
	);
}

/** The two-step work surface for the selected consultation. */
function ReviewItem({
	c,
	api,
	t,
	author,
	zk,
	transcriptOk,
	anamnesisOk,
	onFinish,
}: {
	c: ConsultationDetail;
	api?: ConsultationDetailApi;
	t: Slice;
	author?: string | null;
	zk?: ConsultationZk;
	transcriptOk: boolean;
	anamnesisOk: boolean;
	/** Stamp + advance: the item is fully reviewed. */
	onFinish: () => void;
}) {
	const [step, setStep] = useState<Step>(transcriptOk ? "anamnesis" : "transcript");
	const [localTranscriptOk, setLocalTranscriptOk] = useState(transcriptOk);
	const [localAnamnesisOk, setLocalAnamnesisOk] = useState(anamnesisOk);
	// Edits made in this mounted view — feeds the projection + the
	// "unconfirmed edits" chip without waiting for a refetch.
	const [newEdits, setNewEdits] = useState<readonly TranscriptEditEntry[]>([]);

	// ZK overlay: decrypted ciphered fields (transcript, segments,
	// edits). Non-ZK rows arrive plaintext and skip this entirely.
	const [dec, setDec] = useState<Partial<ConsultationDetail>>({});
	// ZK audio (T-147): ciphertext fetch + browser decrypt → object URL;
	// null while locked — the player must not fall back to the endpoint.
	const zkAudioUrl = useZkAudioUrl(zk, c);
	useEffect(() => {
		if (!zk) return;
		let live = true;
		void decryptConsultation(zk.keyring, zk.api, { ...c, anamnesis: c.anamnesisRaw ?? null })
			.then((row) => {
				if (!live || row === null) return;
				const plain = (x: unknown): string | null =>
					typeof x === "string" && isEnvelope(x) ? null : ((x as string | null) ?? null);
				setDec({
					transcript: typeof row.transcript === "string" ? row.transcript : c.transcript,
					serverTranscript: plain(row.serverTranscript),
					correctedTranscript: plain(row.correctedTranscript),
					transcriptSegments: plain(row.transcriptSegments),
					transcriptEdits: plain(row.transcriptEdits),
					anamnesis: parseAnamnesis(row.anamnesis) ?? c.anamnesis,
				});
			})
			.catch(() => {});
		return () => {
			live = false;
		};
	}, [zk, c]);
	const v = { ...c, ...dec };

	const storedEdits = useMemo(() => parseTranscriptEdits(v.transcriptEdits), [v.transcriptEdits]);
	const entries = useMemo(() => [...storedEdits, ...newEdits], [storedEdits, newEdits]);
	const base = editsBaseText(v);
	const projected = useMemo(() => projectTranscript(base, entries), [base, entries]);
	const segments = useMemo(
		() => parseTranscriptSegments(v.transcriptSegments),
		[v.transcriptSegments],
	);
	// The stamp binds the op-count at confirm time (PL-023): edits made
	// after the last confirmation surface as "unconfirmed", never as a
	// silent new truth.
	const reviewedOps = localTranscriptOk ? entries.length : (v.transcriptReviewedEdits ?? 0);
	const unconfirmedEdits = Math.max(0, entries.length - reviewedOps);
	const stamped = v.transcriptReviewedAt != null || localTranscriptOk;
	const confirmed = stamped && unconfirmedEdits === 0;
	const anamnesis = v.anamnesis;

	/** Latest per-segment replacement text from entry metadata. */
	const segEdits = useMemo(() => {
		const m = new Map<number, string>();
		for (const e of entries) if (e.seg != null && e.text != null) m.set(e.seg, e.text);
		return m;
	}, [entries]);

	// One player for both steps, as in the catalog cockpit: it sits at
	// the top of the card and the step content renders beneath it.
	const audioRef = useRef<HTMLAudioElement>(null);
	/** Playhead in seconds; null until the first timeupdate so nothing
	 * counts as "heard" before playback actually starts. */
	const [nowSec, setNowSec] = useState<number | null>(null);
	const hasAudio = v.audioKey != null;
	const rich = hasAudio && segments.length > 0;
	// ZK rows play a decrypted object URL (null while locked — no
	// fallback to the endpoint, it would stream ciphertext); the rest
	// resolve the authenticated endpoint.
	const playSrc = zk ? (zkAudioUrl ?? undefined) : `/api/consultations/${c.id}/audio`;
	const seekTo = (sec: number, play = true) => {
		const el = audioRef.current;
		if (!el) return;
		el.currentTime = sec;
		if (play) void el.play().catch(() => {});
	};

	return (
		<div className="flex min-h-0 min-w-0 flex-1 flex-col gap-6">
			<div className="flex shrink-0 flex-wrap items-center justify-between gap-3">
				{/* Step tabs — order suggested, never gated. */}
				<ReviewStepTabs
					value={step}
					onValueChange={setStep}
					transcriptLabel={t.review.stepTranscript}
					anamnesisLabel={t.review.stepAnamnesis}
					completed={{ transcript: confirmed, anamnesis: localAnamnesisOk }}
				/>
				<div className="flex items-center gap-2">
					{hasAudio && !rich ? (
						<Badge variant="secondary" className={`text-[10px] ring-1 ${BADGE_TONES.neutral}`}>
							{t.review.legacyAudioBadge}
						</Badge>
					) : null}
					{!hasAudio ? (
						<Badge variant="secondary" className={`text-[10px] ring-1 ${BADGE_TONES.neutral}`}>
							{t.review.noAudioBadge}
						</Badge>
					) : null}
					{unconfirmedEdits > 0 ? (
						<Badge variant="secondary" className={`text-[10px] ring-1 ${BADGE_TONES.blue}`}>
							{t.review.pendingEdits(unconfirmedEdits)}
						</Badge>
					) : null}
				</div>
			</div>

			<Card size="sm" className="flex min-h-0 flex-1 flex-col gap-0 overflow-hidden p-0">
				{hasAudio && playSrc ? (
					<div className="shrink-0 border-b p-4">
						<ReviewAudioPlayer
							src={playSrc}
							audioRef={audioRef}
							ariaLabel={t.transcriptPanel.audioLabel}
							segments={segments}
							playbackLabel={t.reviewUi.playback}
							speedLabel={t.transcriptPanel.playbackRate}
							volumeLabel={t.reviewUi.volume}
							skipSilenceLabel={t.transcriptPanel.skipSilence}
							onTimeUpdate={setNowSec}
						/>
					</div>
				) : null}

				{step === "transcript" ? (
					<TranscriptStep
						c={v}
						api={api}
						t={t}
						author={author}
						audioRef={audioRef}
						nowSec={nowSec}
						rich={rich}
						entries={entries}
						segEdits={segEdits}
						base={base}
						projected={projected}
						segments={segments}
						onSeek={seekTo}
						onEdit={(entry) => setNewEdits((e) => [...e, entry])}
						onConfirmed={() => {
							setLocalTranscriptOk(true);
							if (anamnesis !== null) {
								setStep("anamnesis");
							} else {
								onFinish();
							}
						}}
					/>
				) : (
					<AnamnesisStep
						c={v}
						api={api}
						t={t}
						editable={zk === undefined && api?.editAnamnesis !== undefined}
						projected={projected}
						segments={segments}
						segEdits={segEdits}
						hasEdits={entries.length > 0}
						onSeek={hasAudio && playSrc ? seekTo : undefined}
						onApproved={() => {
							setLocalAnamnesisOk(true);
							onFinish();
						}}
					/>
				)}
			</Card>
		</div>
	);
}

/** Step 1 — confer the transcript against the audio. Rich class gets
 * karaoke + uncertainty jumps + per-segment inline edits; legacy and
 * audio-less rows degrade to player/reader + optional full-text edit. */
function TranscriptStep({
	c,
	api,
	t,
	author,
	audioRef,
	nowSec,
	rich,
	entries,
	segEdits,
	base,
	projected,
	segments,
	onSeek,
	onEdit,
	onConfirmed,
}: {
	c: ConsultationDetail;
	api?: ConsultationDetailApi;
	t: Slice;
	author?: string | null;
	/** The cockpit's shared <audio> element (keyboard flow). */
	audioRef: RefObject<HTMLAudioElement | null>;
	/** Playhead in seconds; null before playback starts. */
	nowSec: number | null;
	/** Audio + timestamped segments — karaoke, triage and inline edits. */
	rich: boolean;
	entries: readonly TranscriptEditEntry[];
	segEdits: ReadonlyMap<number, string>;
	base: string;
	projected: string;
	segments: readonly TranscriptSegment[];
	onSeek: (sec: number) => void;
	onEdit: (entry: TranscriptEditEntry) => void;
	onConfirmed: () => void;
}) {
	// Last segment the playhead entered — sticky across silence gaps so
	// "next uncertain" keeps walking forward from where the doctor is.
	const [activeIdx, setActiveIdx] = useState(-1);
	const feedRef = useRef<HTMLDivElement>(null);
	useEffect(() => {
		feedRef.current?.querySelector("[data-active]")?.scrollIntoView({ block: "nearest" });
	}, [activeIdx]);
	const [editing, setEditing] = useState<number | "full" | null>(null);
	const [draft, setDraft] = useState("");
	const [busy, setBusy] = useState(false);
	const sessionRef = useRef<TranscriptEditSession | null>(null);

	const uncertainIdxs = useMemo(
		() =>
			segments
				.map((s, i) => ({ s, i }))
				.filter(({ s }) => (s.avgLogprob ?? 0) < UNCERTAIN_LOGPROB)
				.map(({ i }) => i),
		[segments],
	);
	const uncertainSet = useMemo(() => new Set(uncertainIdxs), [uncertainIdxs]);
	// Confidence banner metrics: no single ASR score exists — derive the
	// share of segments NOT flagged uncertain; flagged count is the
	// anomaly number the uncertain queue below itemizes.
	const flaggedCount = uncertainIdxs.length;
	const confidencePct =
		segments.length === 0
			? 100
			: Math.round(((segments.length - flaggedCount) / segments.length) * 100);
	// Triage state (PL-023): a passage counts as checked once the
	// playhead actually reaches it or the doctor edits it — both mean
	// it was heard. `unverify` reopens a chip checked by a stray seek.
	const [checked, setChecked] = useState<ReadonlySet<number>>(new Set());
	const checkedCount = uncertainIdxs.reduce((n, i) => n + (checked.has(i) ? 1 : 0), 0);
	const markChecked = (i: number) =>
		setChecked((prev) => (prev.has(i) ? prev : new Set(prev).add(i)));
	const unverify = (i: number) =>
		setChecked((prev) => {
			/* v8 ignore next -- the unverify control only renders on checked chips */
			if (!prev.has(i)) return prev;
			const next = new Set(prev);
			next.delete(i);
			return next;
		});

	// A passage counts as heard once the playhead actually enters it.
	const liveIdx =
		nowSec === null ? -1 : segments.findIndex((s) => nowSec >= s.start && nowSec < s.end);
	useEffect(() => {
		if (liveIdx === -1) return;
		setActiveIdx(liveIdx);
		if (uncertainSet.has(liveIdx)) markChecked(liveIdx);
	}, [liveIdx, uncertainSet]);

	const baseOffsets = useMemo(() => segBaseOffsets(segments, base), [segments, base]);

	/** Offset of segment `i` inside the *projected* doc — base offset
	 * plus the length deltas of earlier segment rewrites. */
	const projOffset = (i: number): number => segProjOffset(segments, baseOffsets, entries, i);

	const session = () => (sessionRef.current ??= new TranscriptEditSession(entries, base));

	const save = async () => {
		/* v8 ignore next -- save only fires from the edit UI, which requires api.saveTranscriptEdits and a non-null editing target */
		if (!api?.saveTranscriptEdits || editing === null) return;
		setBusy(true);
		try {
			const ses = session();
			const delta =
				editing === "full"
					? ses.edit((tx) => {
							tx.delete(0, ses.text().length);
							tx.insert(0, draft);
						})
					: ses.edit((tx) => {
							const i = editing;
							const oldLen = (segEdits.get(i) ?? segments[i].text).length;
							tx.delete(projOffset(i), oldLen);
							tx.insert(projOffset(i), draft);
						});
			const entry: TranscriptEditEntry = {
				at: new Date().toISOString(),
				by: author ?? "local",
				u: bytesToB64(delta),
				...(editing === "full" ? {} : { seg: editing, text: draft }),
			};
			const res = await api.saveTranscriptEdits({
				data: { id: c.id, edits: serializeTranscriptEdits([...entries, entry]) },
			});
			if (res.ok) {
				onEdit(entry);
				if (editing !== "full") markChecked(editing);
				setEditing(null);
			}
		} finally {
			setBusy(false);
		}
	};

	const seek = (i: number) => {
		/* v8 ignore next -- seek is only wired to rendered segments */
		if (!segments[i]) return;
		onSeek(segments[i].start);
	};

	// Diarized turns for the feed: consecutive same-speaker segments
	// fold into one turn; `turnStarts` maps a turn back to its first
	// global segment index.
	const turns: ReviewTurn[] = [];
	const turnStarts: number[] = [];
	segments.forEach((s, i) => {
		if (i === 0 || s.speaker !== segments[i - 1]?.speaker) {
			const kind = speakerKind(s.speaker);
			turns.push({
				id: String(i),
				speaker: s.speaker,
				name: speakerName(t, s.speaker),
				role: kind ?? "other",
				roleLabel:
					kind === null ? undefined : kind === "physician" ? t.speakers.doctor : t.speakers.patient,
				time: fmtTime(s.start),
				segments: [],
			});
			turnStarts.push(i);
		}
		const uncertain = uncertainSet.has(i);
		turns[turns.length - 1]!.segments!.push({
			text: segEdits.get(i) ?? s.text,
			startSec: s.start,
			endSec: s.end,
			// Checked passages keep the tag but drop the warning tone.
			flagged: uncertain && !checked.has(i),
			label: uncertain ? t.reviewUi.uncertainTag : undefined,
		});
	});

	const nextUncertain = () => {
		// Unchecked first — the triage drains; wrap to any uncertain once done.
		const next =
			uncertainIdxs.find((i) => i > activeIdx && !checked.has(i)) ??
			uncertainIdxs.find((i) => !checked.has(i)) ??
			uncertainIdxs.find((i) => i > activeIdx) ??
			uncertainIdxs[0];
		if (next != null) seek(next);
	};

	const confirm = () =>
		void (async () => {
			if (!api?.reviewTranscript) return;
			setBusy(true);
			try {
				const res = await api.reviewTranscript({ data: c.id });
				if (res.ok) onConfirmed();
			} finally {
				setBusy(false);
			}
		})();

	// Keyboard flow: space toggles playback, → jumps to the next
	// uncertain segment, C confirms. Skipped while typing in inputs.
	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			const el = e.target as HTMLElement | null;
			if (el && (el.tagName === "TEXTAREA" || el.tagName === "INPUT" || el.isContentEditable)) {
				return;
			}
			if (e.key === " ") {
				e.preventDefault();
				const a = audioRef.current;
				if (a) void (a.paused ? a.play().catch(() => {}) : a.pause());
			} else if (e.key === "ArrowLeft") {
				const a = audioRef.current;
				if (a) a.currentTime = Math.max(0, a.currentTime - 10);
			} else if (e.key === "ArrowRight") {
				nextUncertain();
			} else if (e.key === "c" || e.key === "C") {
				confirm();
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	});

	const footer = api?.reviewTranscript ? (
		<ReviewFooter
			shortcuts={[
				{ keys: [t.review.shortcutKeySpace], label: t.review.shortcutPlayPause },
				{ keys: ["←"], label: t.review.shortcutSeekBack },
				{ keys: ["→"], label: t.review.nextUncertain },
				{ keys: ["C"], label: t.review.shortcutConfirm },
			]}
			confirmLabel={t.review.confirmAndContinue}
			confirmingLabel={t.reviewUi.confirming}
			confirming={busy}
			onConfirm={confirm}
		/>
	) : (
		<ShortcutLegend t={t} />
	);

	const editor = (
		<div className="space-y-2">
			<textarea
				className="w-full rounded-md border bg-background px-2 py-1.5 text-sm"
				rows={2}
				value={draft}
				onChange={(e) => setDraft(e.target.value)}
			/>
			<div className="flex gap-2">
				<Button type="button" size="sm" disabled={busy} onClick={save}>
					{t.review.saveEdit}
				</Button>
				<Button type="button" variant="ghost" size="sm" onClick={() => setEditing(null)}>
					{t.review.cancelEdit}
				</Button>
			</div>
		</div>
	);

	if (!rich) {
		// Legacy / audio-less: read the projected transcript; a whole-doc
		// correction still lands in the same edit log.
		return (
			<>
				<div className="flex min-h-0 flex-1 flex-col gap-2 p-4">
					{editing === "full" ? (
						<>
							<textarea
								className="min-h-48 w-full rounded-md border bg-background px-3 py-2 text-sm leading-relaxed"
								value={draft}
								onChange={(e) => setDraft(e.target.value)}
							/>
							<div className="flex gap-2">
								<Button type="button" size="sm" disabled={busy} onClick={save}>
									{t.review.saveEdit}
								</Button>
								<Button type="button" variant="ghost" size="sm" onClick={() => setEditing(null)}>
									{t.review.cancelEdit}
								</Button>
							</div>
						</>
					) : (
						<>
							<ScrollArea className="min-h-0 flex-1">
								<p className="whitespace-pre-wrap pr-4 text-sm leading-relaxed">{projected}</p>
							</ScrollArea>
							{api?.saveTranscriptEdits ? (
								<Button
									type="button"
									variant="ghost"
									size="sm"
									className="self-start"
									onClick={() => {
										setDraft(projected);
										setEditing("full");
									}}
								>
									<PencilIcon data-icon="inline-start" />
									{t.review.editFullText}
								</Button>
							) : null}
						</>
					)}
				</div>
				<div className="shrink-0 border-t p-4">{footer}</div>
			</>
		);
	}

	return (
		<>
			<div className="flex shrink-0 flex-col gap-3 px-4 pt-4">
				<ConfidenceBanner
					confidence={confidencePct}
					anomalies={flaggedCount}
					tone={flaggedCount === 0 ? "success" : "warning"}
					title={
						flaggedCount === 0 ? t.review.highConfTitle : t.reviewUi.flaggedTitle(flaggedCount)
					}
					description={flaggedCount === 0 ? t.review.highConfHint : t.reviewUi.flaggedHint}
					meta={`${confidencePct}%`}
				/>
				{/* Triage strip — the flagged passages to drain, one chip
				 * each; hidden when the banner already says "all clear". */}
				{uncertainIdxs.length > 0 ? (
					<div className="space-y-2 rounded-xl border p-2.5">
						<div className="flex items-center justify-between gap-2">
							<span className="flex items-center gap-1.5 text-[10px] font-semibold tracking-wide text-muted-foreground uppercase">
								<TriangleAlertIcon className="size-3" />
								{t.review.uncertainQueue}
							</span>
							<span className="text-[10px] text-muted-foreground tabular-nums">
								{t.review.uncertainProgress(checkedCount, uncertainIdxs.length)}
							</span>
						</div>
						<div className="flex flex-wrap items-center gap-1">
							{uncertainIdxs.map((i) => {
								const verified = checked.has(i);
								return (
									<span key={i} className="inline-flex items-center">
										<button
											type="button"
											onClick={() => seek(i)}
											title={segments[i]?.text}
											className={`inline-flex items-center gap-1 rounded-md px-2 py-1 font-mono text-[10px] tabular-nums transition-colors ${
												verified
													? "bg-success/10 text-success ring-1 ring-inset ring-success/25 hover:bg-success/20"
													: "bg-warning/15 text-warning ring-1 ring-inset ring-warning/40 hover:bg-warning/25"
											}`}
										>
											{verified ? <CheckIcon className="size-2.5" /> : null}
											{fmtTime(segments[i]!.start)}
										</button>
										{verified ? (
											<button
												type="button"
												title={t.review.unverifySegment}
												onClick={() => unverify(i)}
												className="ml-0.5 rounded p-0.5 text-muted-foreground hover:text-foreground"
											>
												<XIcon className="size-3" />
											</button>
										) : null}
									</span>
								);
							})}
							<Button
								type="button"
								variant="outline"
								size="sm"
								className="ml-auto h-7"
								onClick={nextUncertain}
							>
								{t.review.nextUncertain}
							</Button>
						</div>
					</div>
				) : null}
			</div>

			<div ref={feedRef} className="flex min-h-0 flex-1 flex-col">
				<TranscriptFeed
					turns={turns}
					currentTimeSec={nowSec ?? undefined}
					maxHeight="none"
					onSeekSegment={(turnIdx, segIdx) => seek(turnStarts[turnIdx]! + segIdx)}
					renderSegment={(turnIdx, segIdx, segmentProps) => {
						const i = turnStarts[turnIdx]! + segIdx;
						return (
							<ReviewSegmentCard
								{...segmentProps}
								actions={
									api?.saveTranscriptEdits && editing !== i ? (
										<button
											type="button"
											className="text-muted-foreground hover:text-foreground"
											title={t.review.editSegment}
											onClick={() => {
												setDraft(segmentProps.segment.text);
												setEditing(i);
											}}
										>
											<PencilIcon className="size-3.5" />
										</button>
									) : undefined
								}
								suffix={
									segEdits.has(i) ? (
										<Badge
											variant="secondary"
											className={`ml-2 align-middle text-[9px] ring-1 ${BADGE_TONES.blue}`}
											title={segments[i]!.text}
										>
											{t.review.editedTag}
										</Badge>
									) : undefined
								}
							>
								{editing === i ? editor : undefined}
							</ReviewSegmentCard>
						);
					}}
				/>
			</div>

			<div className="shrink-0 border-t p-4">{footer}</div>
		</>
	);
}

function Kbd({ children }: { children: string }) {
	return (
		<kbd className="rounded border bg-muted px-1.5 py-0.5 font-mono text-[10px] leading-none text-muted-foreground">
			{children}
		</kbd>
	);
}

function ShortcutLegend({ t }: { t: Slice }) {
	const items: [string, string][] = [
		[t.review.shortcutKeySpace, t.review.shortcutPlayPause],
		["←", t.review.shortcutSeekBack],
		["→", t.review.nextUncertain],
		["C", t.review.shortcutConfirm],
	];
	return (
		<div
			className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-muted-foreground"
			aria-label={t.review.shortcutsTitle}
		>
			<span className="font-medium">{t.review.shortcutsTitle}</span>
			{items.map(([key, label]) => (
				<span key={key} className="flex items-center gap-1.5">
					<Kbd>{key}</Kbd>
					{label}
				</span>
			))}
		</div>
	);
}

/** Step 2 — approve the anamnesis. Sections order by confidence (low
 * first — the "files with conflicts"); clicking one marks its evidence
 * sentences in the transcript pane automatically. */
function AnamnesisStep({
	c,
	api,
	t,
	editable,
	projected,
	segments,
	segEdits,
	hasEdits,
	onSeek,
	onApproved,
}: {
	c: ConsultationDetail;
	api?: ConsultationDetailApi;
	t: Slice;
	/** Non-ZK rows only — ZK re-encryption on edit is the BYOK path. */
	editable: boolean;
	projected: string;
	segments: readonly TranscriptSegment[];
	segEdits: ReadonlyMap<number, string>;
	hasEdits: boolean;
	/** Seeks the cockpit player (and plays unless told not to); absent
	 * when there is nothing to play. */
	onSeek?: (sec: number, play?: boolean) => void;
	onApproved: () => void;
}) {
	const router = useRouter();
	const [busy, setBusy] = useState(false);
	const [evidence, setEvidence] = useState<{
		section: AnamnesisSectionKey;
		sentences: readonly string[];
	} | null>(null);
	const [editingKey, setEditingKey] = useState<AnamnesisSectionKey | null>(null);
	const [editDraft, setEditDraft] = useState("");
	const supportRef = useRef<HTMLDivElement>(null);
	// Bring the first marked evidence sentence into view.
	useEffect(() => {
		supportRef.current?.querySelector("mark")?.scrollIntoView({ block: "nearest" });
	}, [evidence]);
	const doc: Anamnesis | null = c.anamnesis;

	const CONF_ORDER: Record<string, number> = { baixa: 0, media: 1, alta: 2 };
	const confRank = (confidence: string): number => {
		// v8 ignore next -- Confidence is a closed union; the fallback only guards malformed stored docs.
		return CONF_ORDER[confidence] ?? 3;
	};
	const sectionKeys = (
		Object.keys(t.sections).filter((k) => k !== "historico") as AnamnesisSectionKey[]
	)
		.filter((k) => doc?.[k])
		.sort((a, b) => confRank(doc![a].confidence) - confRank(doc![b].confidence));
	// Sections still awaiting physician input — summarized in the
	// pending-data strip above the list.
	const pendingKeys =
		doc === null
			? []
			: sectionKeys.filter((k) => {
					const content = doc[k].content;
					return content.trim() === "" || content.startsWith("A preencher pelo médico");
				});

	// Each section anchors to its first evidence sentence that resolves
	// to a segment timestamp — the "listen to this passage" link.
	const sectionTime = useMemo(() => {
		const m = new Map<AnamnesisSectionKey, number>();
		if (!doc) return m;
		for (const key of Object.keys(doc) as AnamnesisSectionKey[]) {
			for (const sentence of doc[key].evidence) {
				const at = resolveSegmentStart(sentence, segments);
				if (at !== undefined) {
					m.set(key, at);
					break;
				}
			}
		}
		return m;
	}, [doc, segments]);

	const approve = () =>
		void (async () => {
			/* v8 ignore next -- the approve button only renders when api.approveAnamnesis exists */
			if (!api?.approveAnamnesis) return;
			setBusy(true);
			try {
				const res = await api.approveAnamnesis({ data: c.id });
				if (res.ok) onApproved();
			} finally {
				setBusy(false);
			}
		})();

	const saveSection = () =>
		void (async () => {
			/* v8 ignore next -- save only renders while a section editor is open with the api */
			if (!api?.editAnamnesis || doc === null || editingKey === null) return;
			setBusy(true);
			try {
				const updated: Anamnesis = {
					...doc,
					[editingKey]: { ...doc[editingKey], content: editDraft, edited: true },
				};
				const res = await api.editAnamnesis({
					data: { consultationId: c.id, anamnesis: updated },
				});
				if (res.ok) {
					setEditingKey(null);
					void router.invalidate();
				}
			} finally {
				setBusy(false);
			}
		})();

	const regenerate = () =>
		void (async () => {
			/* v8 ignore next -- both regenerate entry points are gated on api.generateAnamnesis */
			if (!api?.generateAnamnesis) return;
			setBusy(true);
			try {
				const res = await api.generateAnamnesis({
					data: {
						consultationId: c.id,
						transcript: projected,
						...(c.patientId === null ? {} : { patientId: c.patientId }),
					},
				});
				if (res.ok) void router.invalidate();
			} finally {
				setBusy(false);
			}
		})();

	if (doc === null) {
		return (
			<div className="p-4">
				<Empty className="border bg-card px-6 py-14">
					<EmptyHeader>
						<EmptyMedia variant="icon">
							<QuoteIcon />
						</EmptyMedia>
						<EmptyTitle>{t.detail.noAnamnesisTitle}</EmptyTitle>
						<EmptyDescription>{t.detail.noAnamnesisDescription}</EmptyDescription>
					</EmptyHeader>
					{api?.generateAnamnesis && projected.trim() ? (
						<EmptyContent>
							<Button type="button" size="sm" disabled={busy} onClick={regenerate}>
								{t.detail.generateAnamnesis}
							</Button>
						</EmptyContent>
					) : null}
				</Empty>
			</div>
		);
	}

	// Support transcript (right column): one turn per timestamped
	// segment, or per "Speaker: text" line when the row has none. The
	// selected section's evidence sentences are marked in place.
	const markRe = evidenceRegex(evidence?.sentences);
	const mark = (text: string) => (markRe ? markedText(text, markRe) : text);
	const supportRole = (speaker: string | undefined) => {
		const kind = speakerKind(speaker);
		return kind === null ? undefined : kind === "physician" ? "doctor" : "patient";
	};
	const supportTurns: AnamnesisTranscriptTurn[] =
		segments.length > 0
			? segments.map((s, i) => ({
					id: i,
					speaker: speakerName(t, s.speaker),
					role: supportRole(s.speaker),
					time: fmtTime(s.start),
					text: mark(segEdits.get(i) ?? s.text),
					uncertain: (s.avgLogprob ?? 0) < UNCERTAIN_LOGPROB,
					onSeek: onSeek ? () => onSeek(s.start) : undefined,
				}))
			: projected
					.split("\n")
					.filter((line) => line.trim())
					.map((line, i) => {
						const m = line.match(/^([\p{L} ]{2,20}):\s*(.*)$/u);
						return {
							id: i,
							speaker: m ? m[1]! : t.review.stepTranscript,
							role: supportRole(m?.[1]),
							text: mark(m ? m[2]! : line),
						};
					});

	const recordCard = (
		<Card size="sm" className="gap-5">
			<CardHeader className="flex-col gap-1 border-b border-border/60 pb-4">
				<CardTitle className="text-lg">{t.reviewUi.recordTitle}</CardTitle>
				<CardDescription>
					{hasEdits ? t.review.staleAnamnesis : t.reviewUi.recordDescription}
				</CardDescription>
			</CardHeader>
			<CardContent className="flex flex-col gap-5">
				{sectionKeys.map((key) => {
					const sec = doc[key];
					const pending = sec.content.startsWith("A preencher pelo médico");
					const active = evidence?.section === key;
					const at = sectionTime.get(key);
					return (
						<AnamnesisSection
							key={key}
							title={t.sections[key]}
							confidence={ANAMNESIS_CONFIDENCE[sec.confidence]}
							confidenceLabel={t.confidence[sec.confidence]}
							edited={sec.edited}
							editedLabel={t.review.editedTag}
							editLabel={t.review.editSection}
							onEdit={
								editable && editingKey !== key
									? () => {
											setEditingKey(key);
											setEditDraft(sec.content);
										}
									: undefined
							}
							// Whole-section click toggles the evidence highlight —
							// interactive descendants (edit pencil, editor
							// buttons, audio link) keep their own behavior.
							onClick={(e) => {
								if ((e.target as HTMLElement).closest("button, textarea, input, select, a")) {
									return;
								}
								setEvidence(active ? null : { section: key, sentences: sec.evidence });
								// Selecting a section also parks the playhead on its
								// evidence — one click shows where it was said and
								// leaves the player ready to play from there.
								if (!active && at !== undefined) onSeek?.(at, false);
							}}
							className={`-mx-2 cursor-pointer rounded-lg px-2 py-1 transition-colors ${
								active ? "bg-info/10" : "hover:bg-muted/50"
							}`}
						>
							{editingKey === key ? (
								<div className="space-y-2">
									<textarea
										className="w-full rounded-md border bg-background px-2 py-1.5 text-sm leading-relaxed"
										rows={Math.min(12, Math.max(3, editDraft.split("\n").length + 1))}
										value={editDraft}
										onChange={(e) => setEditDraft(e.target.value)}
									/>
									<div className="flex gap-2">
										<Button type="button" size="sm" disabled={busy} onClick={saveSection}>
											{t.review.saveEdit}
										</Button>
										<Button
											type="button"
											variant="ghost"
											size="sm"
											onClick={() => setEditingKey(null)}
										>
											{t.review.cancelEdit}
										</Button>
									</div>
								</div>
							) : (
								<AnamnesisSectionBody
									className={`whitespace-pre-wrap ${
										pending || sec.content.trim() === "" ? "text-muted-foreground italic" : ""
									}`}
								>
									{sec.content || t.detail.notReported}
								</AnamnesisSectionBody>
							)}
							{sec.evidence.length ? (
								<p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
									<span>
										<QuoteIcon className="mr-1 inline size-3" />
										{t.detail.evidence(sec.evidence.length)}
									</span>
									{onSeek && at !== undefined ? (
										<AnamnesisAudioSegment
											range={fmtTime(at)}
											label={t.reviewUi.listenSegment}
											onClick={() => onSeek(at)}
										/>
									) : null}
								</p>
							) : null}
						</AnamnesisSection>
					);
				})}
				{pendingKeys.length > 0 ? (
					<PendingDataStrip
						title={t.reviewUi.pendingTitle}
						items={pendingKeys.map((k) => t.sections[k])}
					/>
				) : null}
			</CardContent>
		</Card>
	);

	// The catalog's AnamnesisReview layout — record card (8 cols),
	// support transcript (4 cols), homologation bar underneath. The
	// cockpit already carries the patient header and the player, so
	// both are switched off here.
	return (
		<AnamnesisReview
			className="min-h-0 flex-1 overflow-y-auto p-4"
			// `patient` only feeds the built-in header, which the empty
			// `header` below replaces — the cockpit header carries it.
			patient={{ name: `#${c.id}` }}
			header={<></>}
			sections={{}}
			recordCard={recordCard}
			audio={null}
			transcript={{
				ref: supportRef,
				title: t.reviewUi.supportTranscript,
				turns: supportTurns,
				uncertainLabel: t.reviewUi.uncertainTag,
			}}
			homologation={
				api?.approveAnamnesis || (hasEdits && api?.generateAnamnesis)
					? {
							title: t.review.stepAnamnesis,
							description: t.reviewUi.approveHint,
							onApprove: api?.approveAnamnesis ? approve : undefined,
							approveLabel: t.detail.approveAndNext,
							approveDisabled: busy,
							onRegenerate: hasEdits && api?.generateAnamnesis ? regenerate : undefined,
							regenerateLabel: t.review.regenerateAnamnesis,
							regenerateDisabled: busy,
						}
					: null
			}
		/>
	);
}

/** Defer popover — same calendar pattern as the detail page, kept here
 * so parking an item works without leaving the queue. */
function DeferControl({
	c,
	api,
	locale,
	label,
	onDone,
}: {
	c: ConsultationDetail;
	api: ConsultationDetailApi;
	locale: string;
	label: string;
	onDone: () => void;
}) {
	const [open, setOpen] = useState(false);
	const defer = (until: Date) =>
		void api.deferConsultation!({
			data: { id: c.id, until: until.toISOString() },
		}).then((res) => {
			if (res.ok) {
				setOpen(false);
				onDone();
			}
		});
	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger render={<Button variant="secondary" size="sm" />}>
				<ClockIcon data-icon="inline-start" />
				{label}
			</PopoverTrigger>
			<PopoverContent className="w-auto p-0" align="end">
				<Calendar
					mode="single"
					locale={CALENDAR_LOCALES[locale] ?? enUS}
					disabled={{ before: new Date() }}
					onSelect={(d) => {
						/* v8 ignore next -- rdp single mode re-fires the same day; undefined only arrives via keyboard nav edge cases */
						if (d) defer(d);
					}}
				/>
			</PopoverContent>
		</Popover>
	);
}
