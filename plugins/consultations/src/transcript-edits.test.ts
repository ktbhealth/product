import { describe, expect, it } from "vitest";

import {
	deriveEditsBase,
	isTranscriptEditsLog,
	parseTranscriptEdits,
	serializeTranscriptEdits,
	TRANSCRIPT_EDITS_BASES,
	type TranscriptEditEntry,
} from "./transcript-edits.ts";

const entry = (over: Partial<TranscriptEditEntry> = {}): TranscriptEditEntry => ({
	at: "2024-01-01T00:00:00Z",
	by: "u1",
	u: "QUJD",
	...over,
});

describe("transcript-edits helpers (PL-023)", () => {
	it("parseTranscriptEdits tolerates empty, malformed and non-log payloads", () => {
		expect(parseTranscriptEdits(null)).toEqual([]);
		expect(parseTranscriptEdits(undefined)).toEqual([]);
		expect(parseTranscriptEdits("")).toEqual([]);
		expect(parseTranscriptEdits("not json")).toEqual([]);
		expect(parseTranscriptEdits("{}")).toEqual([]);
		expect(parseTranscriptEdits('"x"')).toEqual([]);
		expect(parseTranscriptEdits("[1]")).toEqual([]);
		expect(parseTranscriptEdits("[null]")).toEqual([]);
		expect(parseTranscriptEdits('[{"at":"t","by":"u"}]')).toEqual([]);
	});

	it("round-trips a valid log through serialize/parse", () => {
		const entries = [entry(), entry({ seg: 2, text: "replacement" })];
		const raw = serializeTranscriptEdits(entries);
		expect(parseTranscriptEdits(raw)).toEqual(entries);
	});

	it("isTranscriptEditsLog checks array shape and every entry", () => {
		expect(isTranscriptEditsLog([])).toBe(true);
		expect(isTranscriptEditsLog([entry()])).toBe(true);
		expect(isTranscriptEditsLog([entry({ seg: 2, text: "x" })])).toBe(true);
		expect(isTranscriptEditsLog({})).toBe(false);
		expect(isTranscriptEditsLog("x")).toBe(false);
		expect(isTranscriptEditsLog([entry(), { at: 1 }])).toBe(false);
		expect(isTranscriptEditsLog([{ at: "a", by: "b" }])).toBe(false); // missing u
	});

	it("deriveEditsBase prefers corrected, then server, then transcript", () => {
		expect(deriveEditsBase({ corrected: true, server: true })).toBe("corrected");
		expect(deriveEditsBase({ corrected: false, server: true })).toBe("server");
		expect(deriveEditsBase({ corrected: false, server: false })).toBe("transcript");
		expect(TRANSCRIPT_EDITS_BASES).toEqual(["corrected", "server", "transcript"]);
	});
});
