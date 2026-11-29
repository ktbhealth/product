/**
 * @ktb/transcript-cleanup — KTB domain binding over
 * `@physal/framework/transcript-cleanup`.
 *
 * The cleanup chain itself (corrector orchestration, reversible-edit
 * contract, ASR-range detection) is framework code. What stays here
 * is the domain contract: the persisted prompt identities and the
 * medical pt-BR judge wording, so RunRecord identities and detector
 * behavior do not drift.
 */
import {
	cleanupPrompt,
	cleanupTranscript as baseCleanupTranscript,
	cleanupTranscriptGated as baseCleanupTranscriptGated,
	detectAsrErrorRanges as baseDetectAsrErrorRanges,
	type AsrPrompts,
	type AsrRangeLang,
} from "@physal/framework/transcript-cleanup";

export * from "@physal/framework/transcript-cleanup";

/** Cleanup corrector prompt identity — persisted on RunRecords and
 * compared across runs, so the `eval.consultation/…` spelling must
 * not drift. */
export const CLEANUP_PROMPT = cleanupPrompt("eval.consultation/cleanup-corrector");

const MEDICAL_ASR_PROMPTS: Record<AsrRangeLang, AsrPrompts> = {
	pt: {
		task:
			"Revisão de uma transcrição automática (ASR, Whisper) de uma consulta médica " +
			"em português brasileiro. O texto foi gerado a partir do áudio e pode conter " +
			"erros de reconhecimento de fala.",
		question: (i) =>
			`O segmento [${i}] contém erro de transcrição — palavra trocada por outra de som ` +
			"parecido, palavra inexistente ou sem sentido no contexto, nome de medicamento, " +
			"dose, número ou data reconhecidos errado? Ignore pontuação, maiúsculas e fala " +
			"coloquial ou repetida (isso é fala real, não erro).",
	},
	en: {
		task:
			"Review of an automatic speech recognition (ASR, Whisper) transcript of a " +
			"Brazilian Portuguese medical consultation. The text may contain speech " +
			"recognition errors.",
		question: (i) =>
			`Does segment [${i}] contain a transcription error — a word replaced by a ` +
			"similar-sounding one, a non-existent or nonsensical word in context, or a " +
			"misrecognized medication name, dose, number or date? Ignore punctuation, " +
			"casing and colloquial or repeated speech (that is real speech, not an error).",
	},
};

type DetectOptions = Parameters<typeof baseDetectAsrErrorRanges>[1];

/** ASR-range detection with the medical pt-BR judge prompts as the
 * default (explicit `prompts` still wins). */
export const detectAsrErrorRanges = (
	segments: Parameters<typeof baseDetectAsrErrorRanges>[0],
	options: DetectOptions = {},
) =>
	baseDetectAsrErrorRanges(segments, {
		...options,
		prompts: options?.prompts ?? MEDICAL_ASR_PROMPTS[options?.lang ?? "pt"],
	});

type CleanupInput = Parameters<typeof baseCleanupTranscript>[0];
type GatedInput = Parameters<typeof baseCleanupTranscriptGated>[0];

/** Corrector chain stamping the persisted KTB prompt identity. */
export const cleanupTranscript = (input: CleanupInput) =>
	baseCleanupTranscript({ ...input, prompt: input.prompt ?? CLEANUP_PROMPT });

/** Gated variant — same prompt-identity contract. */
export const cleanupTranscriptGated = (input: GatedInput) =>
	baseCleanupTranscriptGated({ ...input, prompt: input.prompt ?? CLEANUP_PROMPT });
