// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const zkMocks = vi.hoisted(() => ({
	decryptConsultation: vi.fn(async () => null as unknown),
}));
vi.mock("../zk.ts", async (importOriginal) => ({
	...(await importOriginal<typeof import("../zk.ts")>()),
	...zkMocks,
}));

const routerMocks = vi.hoisted(() => ({
	navigate: vi.fn<() => void>(),
	invalidate: vi.fn<() => void>(),
}));
const zkMocks = vi.hoisted(() => ({
	decryptConsultation: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
}));
vi.mock("../zk.ts", async (importOriginal) => {
	const orig = await importOriginal<typeof import("../zk.ts")>();
	return { ...orig, decryptConsultation: zkMocks.decryptConsultation };
});
vi.mock("@tanstack/react-router", async () => {
	const React = await import("react");
	return {
		Link: (props: Record<string, unknown>) =>
			React.createElement(
				"a",
				{ href: typeof props.to === "string" ? props.to : "#", ...props },
				props.children as never,
			),
		useNavigate: () => routerMocks.navigate,
		useRouter: () => ({ invalidate: routerMocks.invalidate }),
	};
});

import type { Anamnesis } from "@ktb/anamnesis";
import type { ConsultationDetail, ConsultationDetailApi } from "./ConsultationDetailPage.tsx";
import type { ConsultationListItem } from "./ConsultationsPage.tsx";
import { serializeTranscriptSegments } from "../segments.ts";
import { serializeTranscriptEdits } from "../transcript-edits.ts";
import { bytesToB64, genesisUpdate } from "../transcript-projection.ts";
import { ReviewModePage } from "./ReviewModePage.tsx";

const SECTION = { content: "", confidence: "alta" as const, evidence: [] as string[] };
const ANAMNESIS: Anamnesis = {
	historico: SECTION,
	queixa_principal: {
		content: "Dor de garganta",
		confidence: "alta",
		evidence: ["dor de garganta"],
	},
	hda: { content: "HDA", confidence: "baixa", evidence: ["há três dias"] },
	antecedentes: SECTION,
	alergias: SECTION,
	medicamentos_em_uso: SECTION,
	exame_fisico: SECTION,
	hipoteses: SECTION,
	conduta: SECTION,
};

const SEGMENTS = [
	{ start: 0, end: 2.5, text: "Bom dia, como está?", avgLogprob: -0.1 },
	{ start: 2.5, end: 5, text: "Dor de garganta há três dias", avgLogprob: -0.9 },
	{ start: 5, end: 8, text: "Vou examinar agora.", avgLogprob: -0.2 },
];

const DETAIL: ConsultationDetail = {
	id: 10,
	userId: "u1",
	patientId: 1,
	botId: null,
	createdAt: new Date("2026-11-06T14:30:00"),
	transcript: "Bom dia, como está? Dor de garganta há três dias Vou examinar agora.",
	source: "browser",
	status: "done",
	engine: null,
	patientName: "Lívia",
	consentAt: null,
	anamnesis: ANAMNESIS,
	audioKey: "k10",
	audioStatus: "done",
	audioError: null,
	serverTranscript: "Bom dia, como está? Dor de garganta há três dias Vou examinar agora.",
	correctedTranscript: null,
	enhancementEngine: null,
	transcriptSegments: serializeTranscriptSegments(SEGMENTS),
};

const detail = (over: Partial<ConsultationDetail>): ConsultationDetail => ({
	...DETAIL,
	...over,
});

const QUEUE_BASE: ConsultationListItem = {
	id: 10,
	engine: null,
	createdAt: new Date("2026-11-06T14:30:00"),
	transcript: "t",
	source: null,
	status: "done",
	consentAt: null,
	patientName: "Lívia",
	chiefComplaint: null,
	hasAnamnesis: true,
	anamnesisVersion: 1,
};
const item = (over: Partial<ConsultationListItem>): ConsultationListItem => ({
	...QUEUE_BASE,
	...over,
});

const api = (over: Partial<ConsultationDetailApi> = {}): ConsultationDetailApi => ({
	getConsultation: vi.fn(async (): Promise<null> => null),
	reviewTranscript: vi.fn(async (): Promise<{ ok: boolean }> => ({ ok: true })),
	approveAnamnesis: vi.fn(async (): Promise<{ ok: boolean }> => ({ ok: true })),
	saveTranscriptEdits: vi.fn(async (): Promise<{ ok: boolean }> => ({ ok: true })),
	deferConsultation: vi.fn(async (): Promise<{ ok: boolean }> => ({ ok: true })),
	nextPendingReview: vi.fn(async (): Promise<{ id: number | null }> => ({ id: null })),
	generateAnamnesis: vi.fn(async (): Promise<{ ok: boolean }> => ({ ok: true })),
	...over,
});

const renderPage = (
	props: Partial<Parameters<typeof ReviewModePage>[0]> = {},
	queue: ConsultationListItem[] = [item({})],
	c: ConsultationDetail | null = DETAIL,
) =>
	render(
		<ReviewModePage
			queue={queue}
			c={c}
			author="u1"
			api={api()}
			portalBase="/portal/doctor"
			{...props}
		/>,
	);

beforeEach(() => {
	// jsdom media elements can't play — stub the promise-returning methods.
	window.HTMLMediaElement.prototype.play = vi.fn((): Promise<void> => Promise.resolve());
	window.HTMLMediaElement.prototype.pause = vi.fn<() => void>();
	// jsdom has no layout engine — karaoke auto-scroll targets are stubs.
	window.Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
	cleanup();
	vi.clearAllMocks();
});

describe("ReviewModePage — queue overview", () => {
	it("lists pending items and parks deferred ones below", () => {
		renderPage({ c: null }, [
			item({ id: 10, patientName: "Lívia" }),
			item({ id: 9, patientName: "Ravi", deferredUntil: new Date(Date.now() + 864e5) }),
			item({ id: 8, patientName: "Ana", anamnesisReviewedVersion: 1 }),
		]);
		expect(screen.getByText("Review queue")).toBeTruthy();
		expect(screen.getByText("Lívia")).toBeTruthy();
		expect(screen.getByText("Ravi")).toBeTruthy();
		// Approved rows leave the queue entirely.
		expect(screen.queryByText("Ana")).toBeNull();
		expect(screen.getByText("deferred")).toBeTruthy();
	});

	it("shows the empty-queue summary when nothing is pending", () => {
		renderPage({ c: null }, [item({ anamnesisReviewedVersion: 1 })]);
		expect(screen.getByText("Review queue clear")).toBeTruthy();
	});

	it("queue rows show chief complaint, duration and the pending steps", () => {
		renderPage({}, [item({ chiefComplaint: "dor lombar", audioKey: "k", audioDurationSec: 1452 })]);
		expect(screen.getByText("dor lombar")).toBeTruthy();
		// Duration shows on the queue row and in the patient context bar.
		expect(screen.getAllByText("24:12").length).toBeGreaterThan(0); // 1452s
		// Pending-step chips: transcript unstamped + anamnesis unapproved.
		expect(screen.getAllByText("Transcript").length).toBeGreaterThan(0);
		expect(screen.getAllByText("Anamnesis").length).toBeGreaterThan(0);
	});

	it("queue rows flag audio-less and in-flight recordings", () => {
		renderPage({}, [
			item({ id: 10, audioKey: null }),
			item({ id: 11, audioKey: "k", audioStatus: "processing" }),
		]);
		expect(screen.getByText("no audio")).toBeTruthy();
		expect(screen.getByText("processing")).toBeTruthy();
	});

	it("links each item into its review path", () => {
		renderPage({ c: null }, [item({ id: 42 })]);
		expect(screen.getByText("Lívia").closest("a")?.getAttribute("href")).toBe(
			"/portal/doctor/review/42",
		);
	});
});

describe("ReviewModePage — transcript step", () => {
	it("renders the rail, karaoke segments and the uncertainty jump", () => {
		renderPage();
		expect(screen.getAllByText("Review queue").length).toBeGreaterThan(0);
		expect(screen.getByText("Bom dia, como está?")).toBeTruthy();
		// Only seg #1 is below the logprob threshold.
		expect(screen.getByRole("button", { name: "Next uncertain" })).toBeTruthy();
	});

	it("seek jumps the audio element to the clicked segment", () => {
		renderPage();
		const audio = document.querySelector("audio")!;
		fireEvent.click(screen.getByText("Vou examinar agora."));
		expect(audio.currentTime).toBe(5);
		expect(audio.play).toHaveBeenCalled();
	});

	it("next-uncertain seeks the low-confidence segment", () => {
		renderPage();
		const audio = document.querySelector("audio")!;
		fireEvent.click(screen.getByRole("button", { name: "Next uncertain" }));
		expect(audio.currentTime).toBe(2.5);
	});

	it("triage: the playhead reaching an uncertain segment auto-checks it", () => {
		renderPage();
		const audio = document.querySelector("audio")!;
		expect(screen.getByText("0 of 1 checked")).toBeTruthy();
		audio.currentTime = 3; // inside seg 1 (2.5–5, the uncertain one)
		fireEvent.timeUpdate(audio);
		expect(screen.getByText("1 of 1 checked")).toBeTruthy();
	});

	it("unverify reopens a checked uncertain chip", () => {
		renderPage();
		const audio = document.querySelector("audio")!;
		audio.currentTime = 3;
		fireEvent.timeUpdate(audio);
		expect(screen.getByText("1 of 1 checked")).toBeTruthy();
		fireEvent.click(screen.getByTitle("Mark unchecked"));
		expect(screen.getByText("0 of 1 checked")).toBeTruthy();
	});

	it("high-confidence transcript keeps the triage frame with the spot-check note", () => {
		const confident = SEGMENTS.map((s) => ({ ...s, avgLogprob: -0.1 }));
		renderPage(
			{},
			[item({})],
			detail({
				transcriptSegments: serializeTranscriptSegments(confident),
			}),
		);
		// Same card always renders — contents swap chips for the note.
		expect(screen.getByText("Passages to check")).toBeTruthy();
		expect(screen.getByText("High-confidence transcript")).toBeTruthy();
		expect(screen.queryByRole("button", { name: "Next uncertain" })).toBeNull();
		expect(screen.queryByText(/of \d+ checked/)).toBeNull();
	});

	it("saves a segment edit into the Loro log — log gains one entry with seg+text", async () => {
		const save = vi.fn<NonNullable<ConsultationDetailApi["saveTranscriptEdits"]>>(async () => ({
			ok: true,
		}));
		renderPage({ api: api({ saveTranscriptEdits: save }) });
		// Open the inline editor on the uncertain segment.
		fireEvent.click(screen.getAllByTitle("Edit line")[1]!);
		const textarea = screen.getByDisplayValue("Dor de garganta há três dias");
		await userEvent.clear(textarea);
		await userEvent.type(textarea, "Dor abdominal há três dias");
		fireEvent.click(screen.getByText("Save"));
		await waitFor(() => expect(save).toHaveBeenCalled());
		const arg = save.mock.calls[0]![0];
		expect(arg.data.id).toBe(10);
		const log = JSON.parse(arg.data.edits) as { seg?: number; text?: string; u: string }[];
		expect(log).toHaveLength(1);
		expect(log[0]!.seg).toBe(1);
		expect(log[0]!.text).toBe("Dor abdominal há três dias");
		// The edited segment displays the corrected text + "edited" tag.
		expect(screen.getByText("Dor abdominal há três dias")).toBeTruthy();
		expect(screen.getByText("edited")).toBeTruthy();
	});

	it("legacy audio (no segments) falls back to reader + full-text edit", async () => {
		const save = vi.fn<NonNullable<ConsultationDetailApi["saveTranscriptEdits"]>>(async () => ({
			ok: true,
		}));
		renderPage(
			{ api: api({ saveTranscriptEdits: save }) },
			[item({})],
			detail({ transcriptSegments: null }),
		);
		expect(screen.getByText("legacy audio")).toBeTruthy();
		fireEvent.click(screen.getByText("Edit transcript"));
		fireEvent.click(screen.getByText("Save"));
		await waitFor(() => expect(save).toHaveBeenCalled());
	});

	it("audio-less rows read text only and flag the missing audio", () => {
		renderPage({}, [item({})], detail({ audioKey: null, audioStatus: "none" }));
		expect(screen.getByText("no audio to check against")).toBeTruthy();
		expect(document.querySelector("audio")).toBeNull();
	});

	it("confirm stamps the transcript and advances to the anamnesis step", async () => {
		const review = vi.fn(async (): Promise<{ ok: boolean }> => ({ ok: true }));
		renderPage({ api: api({ reviewTranscript: review }) });
		fireEvent.click(screen.getByText("Confirm transcript & continue"));
		await waitFor(() => expect(review).toHaveBeenCalledWith({ data: 10 }));
		// Sections of step 2 are now on screen.
		await waitFor(() => expect(screen.getByText("Dor de garganta")).toBeTruthy());
	});

	it("transcript-only rows finish the item on confirm — navigates to next", async () => {
		const review = vi.fn(async (): Promise<{ ok: boolean }> => ({ ok: true }));
		renderPage(
			{ api: api({ reviewTranscript: review }) },
			[item({ id: 10, hasAnamnesis: false }), item({ id: 9, patientName: "Ravi" })],
			detail({ anamnesis: null }),
		);
		fireEvent.click(screen.getByText("Confirm transcript & continue"));
		await waitFor(() =>
			expect(routerMocks.navigate).toHaveBeenCalledWith({ to: "/portal/doctor/review/9" }),
		);
	});
});

describe("ReviewModePage — anamnesis step", () => {
	it("orders sections low-confidence first and auto-marks evidence on click", () => {
		renderPage({ c: detail({ transcriptReviewedAt: new Date(), transcriptReviewedEdits: 0 }) });
		// baixa-confidence HDA renders ahead of alta-confidence chief complaint.
		const titles = [...document.querySelectorAll("h3")].map((h) => h.textContent);
		expect(titles.indexOf("History of present illness")).toBeLessThan(
			titles.indexOf("Chief complaint"),
		);
		// Clicking a section toggles its evidence on — the transcript pane
		// marks the grounding sentences without a second button.
		let section = screen.getByText("HDA").parentElement;
		while (section && !section.className.includes("cursor-pointer")) {
			section = section.parentElement;
		}
		fireEvent.click(section!);
		expect(document.querySelectorAll("mark").length).toBeGreaterThan(0);
	});

	it("chapter index seeks + plays the audio at the evidence anchor", () => {
		renderPage({ c: detail({ transcriptReviewedAt: new Date(), transcriptReviewedEdits: 0 }) });
		const audio = document.querySelector("audio")!;
		// Both evidence sentences land in the same segment (2.5s).
		const chip = screen.getByText("Chief complaint · 0:02");
		fireEvent.click(chip);
		expect(audio.currentTime).toBe(2.5);
		expect(audio.play).toHaveBeenCalled();
	});

	it("omits chapters whose evidence resolves to no segment", () => {
		renderPage({
			c: detail({
				transcriptReviewedAt: new Date(),
				transcriptReviewedEdits: 0,
				anamnesis: {
					...ANAMNESIS,
					queixa_principal: {
						...ANAMNESIS.queixa_principal,
						evidence: ["paráfrase sem match algum"],
					},
					hda: { ...ANAMNESIS.hda, evidence: ["outra frase sem match"] },
				},
			}),
		});
		expect(screen.queryByLabelText("Chapters")).toBeNull();
	});

	it("approve stamps and navigates to the next pending item", async () => {
		const approve = vi.fn(async (): Promise<{ ok: boolean }> => ({ ok: true }));
		renderPage(
			{ api: api({ approveAnamnesis: approve }) },
			[item({ id: 10 }), item({ id: 9, patientName: "Ravi" })],
			detail({ transcriptReviewedAt: new Date(), transcriptReviewedEdits: 0 }),
		);
		fireEvent.click(screen.getByText("Approve & next"));
		await waitFor(() => expect(approve).toHaveBeenCalledWith({ data: 10 }));
		expect(routerMocks.navigate).toHaveBeenCalledWith({ to: "/portal/doctor/review/9" });
	});

	it("section edit saves the merged doc with the edited tag", async () => {
		const edit = vi.fn<NonNullable<ConsultationDetailApi["editAnamnesis"]>>(async () => ({
			ok: true,
		}));
		renderPage(
			{ api: api({ editAnamnesis: edit }) },
			[item({})],
			detail({ transcriptReviewedAt: new Date(), transcriptReviewedEdits: 0 }),
		);
		// Sections sort low-confidence first — [0] is `hda` (baixa).
		fireEvent.click(screen.getAllByRole("button", { name: "Edit section" })[0]);
		const area = screen.getByDisplayValue("HDA");
		fireEvent.change(area, { target: { value: "HDA revisada pelo médico" } });
		fireEvent.click(screen.getByText("Save"));
		await waitFor(() => expect(edit).toHaveBeenCalled());
		expect(edit).toHaveBeenCalledWith({
			data: {
				consultationId: 10,
				anamnesis: {
					...ANAMNESIS,
					hda: { ...ANAMNESIS.hda, content: "HDA revisada pelo médico", edited: true },
				},
			},
		});
	});

	it("cancel discards the section draft", () => {
		renderPage(
			{ api: api({ editAnamnesis: vi.fn(async () => ({ ok: true })) }) },
			[item({})],
			detail({ transcriptReviewedAt: new Date(), transcriptReviewedEdits: 0 }),
		);
		fireEvent.click(screen.getAllByRole("button", { name: "Edit section" })[0]);
		fireEvent.change(screen.getByDisplayValue("HDA"), {
			target: { value: "rascunho" },
		});
		fireEvent.click(screen.getByText("Cancel"));
		expect(screen.queryByDisplayValue("rascunho")).toBeNull();
		expect(screen.getByText("HDA")).toBeTruthy();
	});

	it("no pencil without the edit api (ZK rows stay read-only)", () => {
		renderPage(
			{},
			[item({})],
			detail({ transcriptReviewedAt: new Date(), transcriptReviewedEdits: 0 }),
		);
		expect(screen.queryAllByRole("button", { name: "Edit section" })).toHaveLength(0);
	});

	it("no-anamnesis step offers generate, fed with the projected transcript", async () => {
		const gen = vi.fn<NonNullable<ConsultationDetailApi["generateAnamnesis"]>>(async () => ({
			ok: true,
		}));
		renderPage(
			{ api: api({ generateAnamnesis: gen }) },
			[item({})],
			detail({ anamnesis: null, transcriptReviewedAt: new Date(), transcriptReviewedEdits: 0 }),
		);
		fireEvent.click(screen.getByText("Generate anamnesis"));
		await waitFor(() => expect(gen).toHaveBeenCalled());
		const arg = gen.mock.calls[0]![0];
		expect(arg.data.transcript).toContain("Dor de garganta");
	});
});

describe("ReviewModePage — rail states", () => {
	it("chips reflect per-step state and rows fall back to #id", () => {
		renderPage({ c: null }, [
			item({ id: 10, transcriptReviewedAt: new Date() }),
			item({ id: 11, patientName: null }),
		]);
		// Item 10 has the transcript stamped — only the anamnesis chip.
		// Item 11 is unstamped and nameless → "#11" + both step chips.
		expect(screen.getByText("#11")).toBeTruthy();
		expect(screen.getAllByText("Anamnesis")).toHaveLength(2);
		expect(screen.getAllByText("Transcript")).toHaveLength(1);
	});

	it("shows deferred rows dimmed inside the item rail", () => {
		renderPage(
			{},
			[item({}), item({ id: 9, patientName: "Ravi", deferredUntil: new Date(Date.now() + 864e5) })],
			detail({ transcriptReviewedAt: new Date(), transcriptReviewedEdits: 0 }),
		);
		expect(screen.getByText("deferred")).toBeTruthy();
	});

	it("counts finished items on the empty-queue summary", async () => {
		const review = vi.fn(async (): Promise<{ ok: boolean }> => ({ ok: true }));
		const queue = [item({ id: 10, hasAnamnesis: false })];
		const c = detail({ anamnesis: null });
		const { rerender } = render(
			<ReviewModePage
				queue={queue}
				c={c}
				author="u1"
				api={api({ reviewTranscript: review })}
				portalBase="/portal/doctor"
			/>,
		);
		fireEvent.click(screen.getByText("Confirm transcript & continue"));
		// Last pending item → back to the queue overview.
		await waitFor(() =>
			expect(routerMocks.navigate).toHaveBeenCalledWith({ to: "/portal/doctor/review" }),
		);
		rerender(
			<ReviewModePage queue={queue} c={null} author="u1" api={api()} portalBase="/portal/doctor" />,
		);
		expect(screen.getByText(/1 reviewed this session/)).toBeTruthy();
	});
});

describe("ReviewModePage — transcript interactions", () => {
	it("step tabs switch between transcript and anamnesis", () => {
		renderPage();
		fireEvent.click(screen.getByRole("button", { name: "Anamnesis" }));
		expect(screen.getByText("Approve & next")).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "Transcript" }));
		expect(screen.getByText("Confirm transcript & continue")).toBeTruthy();
	});

	it("keyboard: space toggles playback, arrows seek, C confirms", async () => {
		const review = vi.fn(async (): Promise<{ ok: boolean }> => ({ ok: true }));
		renderPage({ api: api({ reviewTranscript: review }) });
		const audio = document.querySelector("audio")!;
		// Space on a paused element plays; on a playing one it pauses.
		fireEvent.keyDown(window, { key: " " });
		expect(audio.play).toHaveBeenCalled();
		Object.defineProperty(audio, "paused", { value: false, configurable: true });
		fireEvent.keyDown(window, { key: " " });
		expect(audio.pause).toHaveBeenCalled();
		// ArrowLeft rewinds 10s.
		audio.currentTime = 20;
		fireEvent.keyDown(window, { key: "ArrowLeft" });
		expect(audio.currentTime).toBe(10);
		// ArrowRight jumps to the next uncertain segment.
		fireEvent.keyDown(window, { key: "ArrowRight" });
		expect(audio.currentTime).toBe(2.5);
		// C confirms the transcript.
		fireEvent.keyDown(window, { key: "c" });
		await waitFor(() => expect(review).toHaveBeenCalledWith({ data: 10 }));
	});

	it("ignores shortcuts while typing in a field", async () => {
		const review = vi.fn(async (): Promise<{ ok: boolean }> => ({ ok: true }));
		renderPage({ api: api({ reviewTranscript: review }) });
		fireEvent.click(screen.getAllByTitle("Edit line")[0]!);
		const area = screen.getByRole("textbox");
		fireEvent.keyDown(area, { key: "c" });
		fireEvent.keyDown(area, { key: " " });
		fireEvent.keyDown(area, { key: "ArrowRight" });
		expect(review).not.toHaveBeenCalled();
	});

	it("C without the review api is a no-op", () => {
		renderPage({ api: api({ reviewTranscript: undefined }) });
		fireEvent.keyDown(window, { key: "C" });
		// The confirm affordance is hidden entirely without the api.
		expect(screen.queryByText("Confirm transcript & continue")).toBeNull();
	});

	it("a rejected confirm keeps the transcript step", async () => {
		const review = vi.fn(async (): Promise<{ ok: boolean }> => ({ ok: false }));
		renderPage({ api: api({ reviewTranscript: review }) });
		fireEvent.click(screen.getByText("Confirm transcript & continue"));
		await waitFor(() => expect(review).toHaveBeenCalledWith({ data: 10 }));
		expect(screen.getByText("Confirm transcript & continue")).toBeTruthy();
	});

	it("next-uncertain wraps to the first chip once all are checked", () => {
		renderPage();
		const audio = document.querySelector("audio")!;
		// Check the only uncertain segment via the playhead.
		audio.currentTime = 3;
		fireEvent.timeUpdate(audio);
		expect(screen.getByText("1 of 1 checked")).toBeTruthy();
		// Wrap-around: seeks the same segment again.
		fireEvent.click(screen.getByRole("button", { name: "Next uncertain" }));
		expect(audio.currentTime).toBe(2.5);
	});

	it("next-uncertain is a no-op on a high-confidence transcript", () => {
		const confident = SEGMENTS.map((s) => ({ ...s, avgLogprob: -0.1 }));
		renderPage(
			{},
			[item({})],
			detail({ transcriptSegments: serializeTranscriptSegments(confident) }),
		);
		const audio = document.querySelector("audio")!;
		fireEvent.keyDown(window, { key: "ArrowRight" });
		expect(audio.currentTime).toBe(0);
	});

	it("playhead updates ignore gaps and confident segments", () => {
		renderPage();
		const audio = document.querySelector("audio")!;
		audio.currentTime = 9; // past the last segment
		fireEvent.timeUpdate(audio);
		audio.currentTime = 1; // inside the confident first segment
		fireEvent.timeUpdate(audio);
		// Re-entering the uncertain segment twice stays idempotent.
		audio.currentTime = 3;
		fireEvent.timeUpdate(audio);
		fireEvent.timeUpdate(audio);
		expect(screen.getByText("1 of 1 checked")).toBeTruthy();
	});

	it("uncertain chips and row timestamps seek the audio", () => {
		renderPage();
		const audio = document.querySelector("audio")!;
		// The triage chip carries the segment text as its title.
		fireEvent.click(screen.getByTitle("Dor de garganta há três dias"));
		expect(audio.currentTime).toBe(2.5);
		// The per-row timestamp button seeks too.
		fireEvent.click(screen.getAllByTitle("0:05")[0]!);
		expect(audio.currentTime).toBe(5);
	});

	it("swallows autoplay rejection on segment seek", () => {
		HTMLMediaElement.prototype.play = vi.fn().mockRejectedValue(new Error("blocked"));
		renderPage();
		fireEvent.click(screen.getByText("Vou examinar agora."));
		expect(HTMLMediaElement.prototype.play).toHaveBeenCalled();
	});

	it("a rejected edit save keeps the editor open", async () => {
		const save = vi.fn<NonNullable<ConsultationDetailApi["saveTranscriptEdits"]>>(async () => ({
			ok: false,
		}));
		renderPage({ api: api({ saveTranscriptEdits: save }) });
		fireEvent.click(screen.getAllByTitle("Edit line")[0]!);
		const area = screen.getByRole("textbox");
		fireEvent.change(area, { target: { value: "texto corrigido" } });
		fireEvent.click(screen.getByText("Save"));
		await waitFor(() => expect(save).toHaveBeenCalled());
		expect(screen.getByRole("textbox")).toBeTruthy();
	});

	it("cancels a rich-mode segment edit", () => {
		renderPage();
		fireEvent.click(screen.getAllByTitle("Edit line")[0]!);
		expect(screen.getByRole("textbox")).toBeTruthy();
		fireEvent.click(screen.getByText("Cancel"));
		expect(screen.queryByRole("textbox")).toBeNull();
	});

	it("legacy full-text edit types and cancels", () => {
		const save = vi.fn<NonNullable<ConsultationDetailApi["saveTranscriptEdits"]>>(async () => ({
			ok: true,
		}));
		renderPage(
			{ api: api({ saveTranscriptEdits: save }) },
			[item({})],
			detail({ transcriptSegments: null }),
		);
		fireEvent.click(screen.getByText("Edit transcript"));
		const area = screen.getByRole("textbox");
		fireEvent.change(area, { target: { value: "rascunho digitado" } });
		fireEvent.click(screen.getByText("Cancel"));
		expect(screen.queryByRole("textbox")).toBeNull();
		expect(save).not.toHaveBeenCalled();
	});

	it("stamps 'local' as the edit author when none is provided", async () => {
		const save = vi.fn<NonNullable<ConsultationDetailApi["saveTranscriptEdits"]>>(async () => ({
			ok: true,
		}));
		render(
			<ReviewModePage
				queue={[item({})]}
				c={DETAIL}
				api={api({ saveTranscriptEdits: save })}
				portalBase="/portal/doctor"
			/>,
		);
		fireEvent.click(screen.getAllByTitle("Edit line")[0]!);
		const area = screen.getByRole("textbox");
		fireEvent.change(area, { target: { value: "outro texto" } });
		fireEvent.click(screen.getByText("Save"));
		await waitFor(() => expect(save).toHaveBeenCalled());
		const payload = save.mock.calls[0]![0] as { data: { edits: string } };
		const log = JSON.parse(payload.data.edits) as { by: string }[];
		expect(log[0]!.by).toBe("local");
	});

	it("hides edit affordances and the confirm button without their apis", () => {
		renderPage({
			api: api({ saveTranscriptEdits: undefined, reviewTranscript: undefined }),
		});
		expect(screen.queryAllByTitle("Edit line")).toHaveLength(0);
		expect(screen.queryByText("Confirm transcript & continue")).toBeNull();
	});

	it("legacy rows without the save api hide the full-text edit", () => {
		renderPage(
			{ api: api({ saveTranscriptEdits: undefined }) },
			[item({})],
			detail({ transcriptSegments: null }),
		);
		expect(screen.queryByText("Edit transcript")).toBeNull();
	});

	it("segments without a confidence score count as certain", () => {
		const segs = [{ start: 0, end: 2, text: "sem score de confiança" }];
		renderPage({}, [item({})], detail({ transcriptSegments: serializeTranscriptSegments(segs) }));
		expect(screen.getByText("High-confidence transcript")).toBeTruthy();
	});
});

describe("ReviewModePage — anamnesis interactions", () => {
	const onAnamnesis = () =>
		detail({ transcriptReviewedAt: new Date(), transcriptReviewedEdits: 0 });

	it("chapter chips no-op without an audio element", () => {
		renderPage({}, [item({})], detail({ ...onAnamnesis(), audioKey: null }));
		fireEvent.click(screen.getByText(/Chief complaint ·/));
		expect(document.querySelector("audio")).toBeNull();
	});

	it("a rejected approve keeps the anamnesis step", async () => {
		const approve = vi.fn(async (): Promise<{ ok: boolean }> => ({ ok: false }));
		renderPage({ api: api({ approveAnamnesis: approve }) }, [item({})], onAnamnesis());
		fireEvent.click(screen.getByText("Approve & next"));
		await waitFor(() => expect(approve).toHaveBeenCalledWith({ data: 10 }));
		expect(screen.getByText("Approve & next")).toBeTruthy();
	});

	it("a rejected section save keeps the editor open", async () => {
		const edit = vi.fn<NonNullable<ConsultationDetailApi["editAnamnesis"]>>(async () => ({
			ok: false,
		}));
		renderPage({ api: api({ editAnamnesis: edit }) }, [item({})], onAnamnesis());
		fireEvent.click(screen.getAllByRole("button", { name: "Edit section" })[0]!);
		fireEvent.click(screen.getByText("Save"));
		await waitFor(() => expect(edit).toHaveBeenCalled());
		expect(screen.getByRole("textbox")).toBeTruthy();
	});

	it("regenerate omits patientId for unlinked records and survives failure", async () => {
		const gen = vi.fn<NonNullable<ConsultationDetailApi["generateAnamnesis"]>>(async () => ({
			ok: false,
		}));
		renderPage(
			{ api: api({ generateAnamnesis: gen }) },
			[item({})],
			detail({ ...onAnamnesis(), anamnesis: null, patientId: null }),
		);
		fireEvent.click(screen.getByText("Generate anamnesis"));
		await waitFor(() => expect(gen).toHaveBeenCalled());
		expect(gen.mock.calls[0]![0].data).not.toHaveProperty("patientId");
	});

	it("flags the anamnesis stale when transcript edits exist", () => {
		const edits = serializeTranscriptEdits([
			{ at: "t", by: "u1", u: bytesToB64(genesisUpdate("base")) },
		]);
		renderPage({}, [item({})], detail({ ...onAnamnesis(), transcriptEdits: edits }));
		expect(screen.getByText(/Transcript has edits/)).toBeTruthy();
		expect(screen.getByText("Regenerate anamnesis")).toBeTruthy();
	});

	it("hides regenerate when the api cannot generate", () => {
		const edits = serializeTranscriptEdits([
			{ at: "t", by: "u1", u: bytesToB64(genesisUpdate("base")) },
		]);
		renderPage(
			{ api: api({ generateAnamnesis: undefined }) },
			[item({})],
			detail({ ...onAnamnesis(), transcriptEdits: edits }),
		);
		expect(screen.getByText(/Transcript has edits/)).toBeTruthy();
		expect(screen.queryByText("Regenerate anamnesis")).toBeNull();
	});

	it("clicking the active section clears its evidence", () => {
		renderPage({}, [item({})], onAnamnesis());
		const find = () => {
			let el = screen.getByText("HDA").parentElement;
			while (el && !el.className.includes("cursor-pointer")) el = el.parentElement;
			return el!;
		};
		fireEvent.click(find());
		expect(document.querySelectorAll("mark").length).toBeGreaterThan(0);
		fireEvent.click(find());
		expect(document.querySelectorAll("mark")).toHaveLength(0);
	});

	it("marks doctor-edited sections and pending placeholders", () => {
		const anamnesis: Anamnesis = {
			...ANAMNESIS,
			hda: { ...ANAMNESIS.hda, edited: true, content: "A preencher pelo médico: hda." },
		};
		renderPage({}, [item({})], detail({ ...onAnamnesis(), anamnesis }));
		expect(screen.getByText("(edited)")).toBeTruthy();
	});

	it("hides the approve button without the api", () => {
		renderPage({ api: api({ approveAnamnesis: undefined }) }, [item({})], onAnamnesis());
		expect(screen.queryByText("Approve & next")).toBeNull();
	});

	it("hides the generate button without the api on an empty anamnesis", () => {
		renderPage(
			{ api: api({ generateAnamnesis: undefined }) },
			[item({})],
			detail({ ...onAnamnesis(), anamnesis: null }),
		);
		expect(screen.queryByText("Generate anamnesis")).toBeNull();
	});
});

describe("ReviewModePage — defer popover", () => {
	const openDefer = () => {
		fireEvent.click(screen.getByText("Defer review"));
		return document.querySelector<HTMLButtonElement>(
			'[data-slot="popover-content"] button[data-day]:not([disabled])',
		)!;
	};

	it("picks a date, calls the api and refreshes", async () => {
		const defer = vi.fn<NonNullable<ConsultationDetailApi["deferConsultation"]>>(async () => ({
			ok: true,
		}));
		renderPage({ api: api({ deferConsultation: defer }) });
		fireEvent.click(openDefer());
		await waitFor(() =>
			expect(defer).toHaveBeenCalledWith({ data: { id: 10, until: expect.any(String) } }),
		);
		await waitFor(() => expect(routerMocks.invalidate).toHaveBeenCalled());
	});

	it("a rejected defer keeps the queue state", async () => {
		const defer = vi.fn<NonNullable<ConsultationDetailApi["deferConsultation"]>>(async () => ({
			ok: false,
		}));
		renderPage({ api: api({ deferConsultation: defer }), locale: "fr" });
		fireEvent.click(openDefer());
		await waitFor(() => expect(defer).toHaveBeenCalled());
		expect(routerMocks.invalidate).not.toHaveBeenCalled();
	});

	it("hides the defer control without the api", () => {
		renderPage({ api: api({ deferConsultation: undefined }) });
		expect(screen.queryByText("Defer review")).toBeNull();
	});
});

describe("ReviewModePage — ZK overlay", () => {
	const zk = { keyring: {} as never, api: {} as never };

	it("overlays decrypted fields into the review surface", async () => {
		zkMocks.decryptConsultation.mockResolvedValueOnce({
			transcript: "transcrição decifrada",
			serverTranscript: "v1.srv.env",
			correctedTranscript: null,
			transcriptSegments: "v1.seg.env",
			transcriptEdits: "[]",
			anamnesis: JSON.stringify(ANAMNESIS),
		});
		renderPage({ zk }, [item({})], detail({ anamnesisRaw: "v1.raw.env" }));
		await waitFor(() =>
			expect(zkMocks.decryptConsultation).toHaveBeenCalledWith(
				expect.anything(),
				expect.anything(),
				expect.objectContaining({ anamnesis: "v1.raw.env" }),
			),
		);
		expect(await screen.findByText("transcrição decifrada")).toBeTruthy();
	});

	it("keeps the plaintext row when decrypt returns null", async () => {
		zkMocks.decryptConsultation.mockResolvedValueOnce(null);
		renderPage({ zk });
		expect(await screen.findByText("Bom dia, como está?")).toBeTruthy();
	});

	it("keeps the plaintext row when decrypt rejects", async () => {
		zkMocks.decryptConsultation.mockRejectedValueOnce(new Error("no grant"));
		renderPage({ zk });
		expect(await screen.findByText("Bom dia, como está?")).toBeTruthy();
	});

	it("drops a decrypt result that lands after unmount", async () => {
		let resolve!: (r: unknown) => void;
		zkMocks.decryptConsultation.mockImplementationOnce(
			() =>
				new Promise((r) => {
					resolve = r;
				}),
		);
		const { unmount } = renderPage({ zk });
		unmount();
		resolve({ transcript: "tarde demais" });
	});

	it("falls back to the stored anamnesis when the decrypted payload does not parse", async () => {
		zkMocks.decryptConsultation.mockResolvedValueOnce({
			anamnesis: "não é json",
			transcript: null,
		});
		renderPage(
			{ zk },
			[item({})],
			detail({ transcriptReviewedAt: new Date(), transcriptReviewedEdits: 0 }),
		);
		// The stored (plaintext) anamnesis still drives step 2.
		expect(await screen.findByText("Dor de garganta")).toBeTruthy();
	});
});

describe("ReviewModePage — residual branches", () => {
	const onAnamnesisStep = () =>
		detail({ transcriptReviewedAt: new Date(), transcriptReviewedEdits: 0 });
	const playMock = () =>
		window.HTMLMediaElement.prototype.play as unknown as ReturnType<typeof vi.fn>;

	it("keyboard shortcuts no-op without an audio element; unknown keys fall through", () => {
		renderPage({}, [item({})], detail({ audioKey: null }));
		expect(document.querySelector("audio")).toBeNull();
		fireEvent.keyDown(window, { key: " " });
		fireEvent.keyDown(window, { key: "ArrowLeft" });
		fireEvent.keyDown(window, { key: "x" });
	});

	it("swallows a rejected play() from the space shortcut", () => {
		renderPage();
		playMock().mockRejectedValueOnce(new Error("autoplay blocked"));
		fireEvent.keyDown(window, { key: " " });
		expect(window.HTMLMediaElement.prototype.play).toHaveBeenCalled();
	});

	it("chapter seek swallows a rejected play()", () => {
		renderPage({ c: onAnamnesisStep() });
		playMock().mockRejectedValueOnce(new Error("autoplay blocked"));
		fireEvent.click(screen.getByText("Chief complaint · 0:02"));
		expect(window.HTMLMediaElement.prototype.play).toHaveBeenCalled();
	});

	it("marks the anamnesis tab done when the approved version matches", () => {
		renderPage(
			{},
			[item({})],
			detail({
				...onAnamnesisStep(),
				anamnesisVersion: 1,
				anamnesisReviewedVersion: 1,
			}),
		);
		const tab = screen.getAllByRole("button").find((b) => b.textContent === "Anamnesis")!;
		expect(tab.querySelector("svg.text-success")).toBeTruthy();
	});

	it("leaves the anamnesis tab unmarked when the approved version is stale", () => {
		renderPage(
			{},
			[item({})],
			detail({
				...onAnamnesisStep(),
				anamnesisVersion: 2,
				anamnesisReviewedVersion: 1,
			}),
		);
		const tab = screen.getAllByRole("button").find((b) => b.textContent === "Anamnesis")!;
		expect(tab.querySelector("svg.text-success")).toBeNull();
	});

	it("falls back to #id in the header when the patient name is missing", () => {
		renderPage({}, [item({})], detail({ patientName: null }));
		expect(screen.getAllByText("#10").length).toBeGreaterThan(0);
	});

	it("re-picking a day defers again while the popover stays open", async () => {
		const defer = vi.fn(async () => ({ ok: false }));
		renderPage({ api: api({ deferConsultation: defer }) });
		fireEvent.click(screen.getByText("Defer review"));
		const day = document.querySelector<HTMLButtonElement>(
			'[data-slot="popover-content"] button[data-day]:not([disabled])',
		)!;
		const key = day.getAttribute("data-day")!;
		fireEvent.click(day);
		await waitFor(() => expect(defer).toHaveBeenCalledTimes(1));
		// ok:false keeps the popover open; picking the same day again
		// re-fires onSelect with the date (no deselect without `selected`).
		const again = document.querySelector<HTMLButtonElement>(
			`[data-slot="popover-content"] button[data-day="${key}"]`,
		)!;
		fireEvent.click(again);
		await waitFor(() => expect(defer).toHaveBeenCalledTimes(2));
	});

	it("context bar flags a deferred, stale, audio-less item", () => {
		renderPage(
			{},
			[item({})],
			detail({
				deferredUntil: new Date(Date.now() + 864e5),
				anamnesisReviewedAt: new Date(),
				anamnesisVersion: 2,
				anamnesisReviewedVersion: 1,
				audioKey: null,
			}),
		);
		expect(screen.getAllByText("deferred").length).toBeGreaterThan(0);
		expect(screen.getByText("New version v2")).toBeTruthy();
		expect(screen.getAllByText("no audio").length).toBeGreaterThan(0);
	});

	it("groups chat rows by speaker with role chips and unknown fallbacks", () => {
		const segs = [
			{ start: 0, end: 2, text: "Bom dia", avgLogprob: -0.1, speaker: "Doctor" },
			{ start: 2, end: 4, text: "Estou bem", avgLogprob: -0.1, speaker: "Doctor" },
			{ start: 4, end: 6, text: "Quanto tempo", avgLogprob: -0.1, speaker: "Patient" },
			{ start: 6, end: 8, text: "Falando", avgLogprob: -0.1, speaker: "SPEAKER_01" },
			{ start: 8, end: 10, text: "Sem etiqueta", avgLogprob: -0.1 },
		];
		renderPage({}, [item({})], detail({ transcriptSegments: serializeTranscriptSegments(segs) }));
		// Consecutive Doctor rows share one header; Patient/SPEAKER_01/none
		// each open their own group.
		expect(screen.getAllByText("Doctor").length).toBeGreaterThan(0);
		expect(screen.getByText("Speaker 2")).toBeTruthy();
		expect(screen.getByText("Speaker")).toBeTruthy();
		// Enter on a bubble seeks like a click; other keys are ignored.
		const bubble = screen.getAllByRole("button").find((b) => b.textContent?.includes("Estou bem"))!;
		const audio = document.querySelector("audio")!;
		audio.currentTime = 0;
		fireEvent.keyDown(bubble, { key: "Enter" });
		expect(audio.currentTime).toBe(2);
		fireEvent.keyDown(bubble, { key: "a" });
	});

	it("context bar flags an in-flight audio pipeline", () => {
		renderPage({}, [item({})], detail({ audioStatus: "processing" }));
		expect(screen.getAllByText("processing").length).toBeGreaterThan(0);
	});
});
