// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const invalidate = vi.fn(async () => {});
vi.mock("@tanstack/react-router", () => ({
	useRouter: () => ({ invalidate }),
}));

const retryAudioJobFn = vi.fn(async (_arg?: { data?: { consultationId: number } }) => ({
	ok: true as const,
}));
const enqueueJobFn = vi.fn<
	(_arg?: { data?: { kind: string; payload: unknown } }) => Promise<{ ok: boolean }>
>(async (_arg) => ({
	ok: true,
}));
vi.mock("../fns.ts", () => ({
	retryAudioJobFn: (arg?: { data?: { consultationId: number } }) => retryAudioJobFn(arg),
	enqueueJobFn: (arg?: { data?: { kind: string; payload: unknown } }) => enqueueJobFn(arg),
}));

// Base UI's Select needs pointer/portal plumbing jsdom lacks; render a
// native <select> with the same value/onValueChange contract. Options
// come from SelectItem children; a11y props ride on SelectTrigger and
// are forwarded onto the <select> element.
vi.mock("@physal/framework/ui/components/select", async () => {
	const React = await import("react");
	const SelectTriggerMock = (props: Record<string, unknown>) =>
		React.createElement("ktb-select-trigger", props);
	const Select = ({
		value,
		onValueChange,
		children,
	}: {
		value?: string | null;
		onValueChange?: (v: string | null) => void;
		children?: React.ReactNode;
	}) => {
		let triggerProps: Record<string, unknown> = {};
		const inner = React.Children.map(children, (child) => {
			if (React.isValidElement(child) && child.type === SelectTriggerMock) {
				const { children: _c, size: _s, ...props } = child.props as Record<string, unknown>;
				triggerProps = props;
				return null;
			}
			return child;
		});
		return React.createElement(
			"select",
			{
				value: value ?? "",
				onChange: (e: { target: { value: string } }) => onValueChange?.(e.target.value),
				...triggerProps,
			},
			inner,
		);
	};
	return {
		Select,
		SelectTrigger: SelectTriggerMock,
		SelectValue: () => null,
		SelectContent: ({ children }: { children?: React.ReactNode }) =>
			React.createElement(React.Fragment, null, children),
		SelectItem: ({ value, children }: { value: string; children?: React.ReactNode }) =>
			React.createElement("option", { value }, children),
	};
});

import type { JobRecord } from "@physal/framework/jobs-port";
import type { AudioStorageStats, QueueDepth, QueueInfo } from "@physal/framework/server-fns";

import type { AudioJobRow } from "../jobs.ts";
import { JobsConsolePage } from "./JobsConsolePage.tsx";

const queue = (over: Partial<QueueInfo> = {}): QueueInfo => ({
	id: "jobs",
	name: "ktb:jobs",
	transport: "redis",
	consumer: "jobs-worker",
	depth: { pending: 2, processing: 1, done: 40, failed: 3 },
	...over,
});

const job = (over: Partial<AudioJobRow> = {}): AudioJobRow => ({
	id: 1,
	audioStatus: "failed",
	audioError: "whisper exploded",
	createdAt: "2025-01-01T00:00:00.000Z",
	patientName: "Maria Silva",
	...over,
});

const queueDepth: QueueDepth = { pending: 2, processing: 1, done: 40, failed: 3 };
const storage: AudioStorageStats = {
	objects: 12,
	bytes: 5 * 1024 * 1024,
	truncated: false,
};

const run = (over: Partial<JobRecord> = {}): JobRecord => ({
	id: "run-1",
	kind: "jobs.ping",
	status: "done",
	payloadRef: null,
	error: null,
	tenantId: null,
	createdAt: 1700000000000,
	updatedAt: 1700000001000,
	...over,
});

const page = (over: Partial<Parameters<typeof JobsConsolePage>[0]> = {}) => (
	<JobsConsolePage
		queues={[queue()]}
		runs={[run()]}
		kinds={["jobs.ping"]}
		jobs={[job()]}
		queue={queueDepth}
		storage={storage}
		locale="en"
		{...over}
	/>
);

const openTab = (name: string) => {
	fireEvent.click(screen.getByRole("tab", { name }));
};

afterEach(() => {
	cleanup();
	vi.clearAllMocks();
});

describe("JobsConsolePage", () => {
	it("renders the header and the default queues tab", () => {
		render(page());
		expect(screen.getByText("Jobs")).toBeTruthy();
		expect(screen.getByText("ktb:jobs")).toBeTruthy();
		expect(screen.getByText("Redis")).toBeTruthy();
	});

	it("renders all tabs' sections with data", () => {
		render(page());
		openTab("Job runs");
		expect(screen.getAllByText("jobs.ping").length).toBeGreaterThan(0);
		openTab("Enqueue test job");
		expect(screen.getByText("Send a job envelope", { exact: false })).toBeTruthy();
		openTab("Audio pipeline jobs");
		expect(screen.getByText("#1")).toBeTruthy();
		expect(screen.getByText("Maria Silva")).toBeTruthy();
		expect(screen.getByText("whisper exploded")).toBeTruthy();
		openTab("Runtime");
		expect(screen.getByText("Transcription queue")).toBeTruthy();
		expect(screen.getByText("40")).toBeTruthy();
		expect(screen.getByText("Audio storage")).toBeTruthy();
		expect(screen.getByText(/12 objects/)).toBeTruthy();
		expect(screen.getByText("Bot webhooks")).toBeTruthy();
	});

	it("renders unavailable states for null signals", () => {
		render(page({ queues: null, runs: null, kinds: null, jobs: null, queue: null, storage: null }));
		expect(screen.getAllByText("Signal unavailable").length).toBeGreaterThan(0);
		openTab("Job runs");
		expect(screen.getAllByText("Signal unavailable").length).toBeGreaterThan(0);
		openTab("Enqueue test job");
		expect(screen.getAllByText(/cannot be read/).length).toBeGreaterThan(0);
		openTab("Audio pipeline jobs");
		expect(screen.getAllByText("Signal unavailable").length).toBeGreaterThan(0);
		openTab("Runtime");
		expect(screen.getAllByText("Signal unavailable").length).toBeGreaterThan(0);
		expect(screen.getByText(/not instrumented/)).toBeTruthy();
	});

	it("renders honest empty states", () => {
		render(page({ queues: [], runs: [], kinds: [], jobs: [] }));
		expect(screen.getByText(/No queues bound/)).toBeTruthy();
		openTab("Job runs");
		expect(screen.getByText(/No job runs/)).toBeTruthy();
		openTab("Enqueue test job");
		expect(screen.getByText("No job kinds registered.")).toBeTruthy();
		openTab("Audio pipeline jobs");
		expect(screen.getByText("No audio jobs")).toBeTruthy();
	});

	it("renders null depth as a dash, not a fabricated zero", () => {
		render(page({ queues: [queue({ depth: null })] }));
		// depth cells render "—" for all four counters
		expect(screen.getAllByText("—").length).toBeGreaterThanOrEqual(4);
	});

	it("renders every transport and consumer label", () => {
		render(
			page({
				queues: [
					queue({
						id: "cf",
						name: "cf-q",
						transport: "cloudflare-queue",
						consumer: "in-app",
					}),
					queue({ id: "sq", name: "sq-q", transport: "sqlite", consumer: "external" }),
					queue({ id: "uk", name: "uk-q", transport: "unknown", consumer: "none" }),
				],
			}),
		);
		expect(screen.getByText("Cloudflare Queue")).toBeTruthy();
		expect(screen.getByText("SQLite (dev)")).toBeTruthy();
		expect(screen.getByText("Unknown")).toBeTruthy();
		expect(screen.getByText("In-app worker")).toBeTruthy();
		expect(screen.getByText("External")).toBeTruthy();
		expect(screen.getByText("None")).toBeTruthy();
	});

	it("filters runs by kind and status, deriving kind options when kinds is null", () => {
		render(
			page({
				kinds: null,
				runs: [
					run({
						id: "aaaa1111-0000",
						kind: "jobs.ping",
						status: "done",
						error: "boom",
						payloadRef: "payloads/r1.json",
					}),
					run({
						id: "bbbb2222-0000",
						kind: "audio.transcribe",
						status: "failed",
						// nullish timestamp → fmt renders a dash, never crashes.
						createdAt: null as unknown as number,
					}),
				],
			}),
		);
		openTab("Job runs");
		// kind options derived from the runs themselves when kinds is null.
		expect(screen.getByRole("option", { name: "audio.transcribe" })).toBeTruthy();
		expect(screen.getByText("aaaa1111")).toBeTruthy();
		expect(screen.getByText("boom")).toBeTruthy();
		expect(screen.getByText("payloads/r1.json")).toBeTruthy();
		fireEvent.change(screen.getByLabelText("Filter by kind"), {
			target: { value: "audio.transcribe" },
		});
		expect(screen.queryByText("aaaa1111")).toBeNull();
		expect(screen.getByText("bbbb2222")).toBeTruthy();
		fireEvent.change(screen.getByLabelText("Filter by status"), {
			target: { value: "queued" },
		});
		expect(screen.getByText("No runs match the filters.")).toBeTruthy();
		fireEvent.change(screen.getByLabelText("Filter by status"), {
			target: { value: "failed" },
		});
		expect(screen.getByText("bbbb2222")).toBeTruthy();
		// null error / payloadRef / createdAt all render as dashes.
		expect(screen.getAllByText("—").length).toBeGreaterThanOrEqual(3);
	});

	it("enqueues with an empty payload defaulting to {}", async () => {
		render(page());
		openTab("Enqueue test job");
		fireEvent.change(screen.getByRole("combobox"), { target: { value: "jobs.ping" } });
		fireEvent.click(screen.getByRole("button", { name: "Enqueue" }));
		expect(await screen.findByText("Job enqueued.")).toBeTruthy();
		expect(enqueueJobFn).toHaveBeenCalledWith({
			data: { kind: "jobs.ping", payload: {} },
		});
	});

	it("enqueues a parsed JSON payload and disables submit while pending", async () => {
		let resolveEnqueue!: (value: { ok: boolean }) => void;
		enqueueJobFn.mockImplementationOnce(
			() =>
				new Promise<{ ok: boolean }>((resolve) => {
					resolveEnqueue = resolve;
				}),
		);
		render(page());
		openTab("Enqueue test job");
		const submit = screen.getByRole("button", { name: "Enqueue" }) as HTMLButtonElement;
		expect(submit.disabled).toBe(true);
		fireEvent.change(screen.getByRole("combobox"), { target: { value: "jobs.ping" } });
		expect(submit.disabled).toBe(false);
		fireEvent.change(screen.getByPlaceholderText('{"key": "value"}'), {
			target: { value: '{"a":1}' },
		});
		fireEvent.click(submit);
		await waitFor(() => expect(submit.disabled).toBe(true));
		resolveEnqueue({ ok: true });
		expect(await screen.findByText("Job enqueued.")).toBeTruthy();
		expect(enqueueJobFn).toHaveBeenCalledWith({
			data: { kind: "jobs.ping", payload: { a: 1 } },
		});
	});

	it("rejects invalid JSON without calling the server fn", async () => {
		render(page());
		openTab("Enqueue test job");
		fireEvent.change(screen.getByRole("combobox"), { target: { value: "jobs.ping" } });
		fireEvent.change(screen.getByPlaceholderText('{"key": "value"}'), {
			target: { value: "{not json" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Enqueue" }));
		expect(await screen.findByText("Payload is not valid JSON.")).toBeTruthy();
		expect(enqueueJobFn).not.toHaveBeenCalled();
	});

	it("reports a failed result and a throwing transport as enqueue errors", async () => {
		enqueueJobFn
			.mockResolvedValueOnce({ ok: false })
			.mockRejectedValueOnce(new Error("transport down"));
		render(page());
		openTab("Enqueue test job");
		fireEvent.change(screen.getByRole("combobox"), { target: { value: "jobs.ping" } });
		fireEvent.click(screen.getByRole("button", { name: "Enqueue" }));
		expect(await screen.findByText("Enqueue failed — the job could not be sent.")).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "Enqueue" }));
		await waitFor(() => expect(enqueueJobFn).toHaveBeenCalledTimes(2));
		expect(screen.getByText("Enqueue failed — the job could not be sent.")).toBeTruthy();
	});

	it("filters audio jobs by the search box", () => {
		render(
			page({
				jobs: [
					job(),
					job({
						id: 2,
						patientName: "João",
						audioStatus: "done",
						audioError: null,
					}),
				],
			}),
		);
		openTab("Audio pipeline jobs");
		fireEvent.change(screen.getByLabelText("Filter jobs"), {
			target: { value: "joão" },
		});
		expect(screen.queryByText("Maria Silva")).toBeNull();
		expect(screen.getByText("João")).toBeTruthy();
	});

	it("runs the audio retry flow: confirm → fn → invalidate", async () => {
		render(page());
		openTab("Audio pipeline jobs");
		fireEvent.click(screen.getByText("Retry"));
		expect(screen.getByText("Retry transcription?")).toBeTruthy();
		fireEvent.click(screen.getByText("Retry job"));
		await waitFor(() =>
			expect(retryAudioJobFn).toHaveBeenCalledWith({
				data: { consultationId: 1 },
			}),
		);
		await waitFor(() => expect(invalidate).toHaveBeenCalled());
	});

	it("shows an error when the retry fn fails", async () => {
		retryAudioJobFn.mockResolvedValueOnce({
			ok: false,
			reason: "enqueue-failed",
		} as never);
		render(page());
		openTab("Audio pipeline jobs");
		fireEvent.click(screen.getByText("Retry"));
		fireEvent.click(screen.getByText("Retry job"));
		await waitFor(() => expect(screen.getByText(/could not be re-enqueued/)).toBeTruthy());
		expect(invalidate).not.toHaveBeenCalled();
	});

	it("does not offer retry for non-retryable statuses", () => {
		render(
			page({
				jobs: [
					job({ id: 3, audioStatus: "done", audioError: null }),
					job({ id: 4, audioStatus: "processing", audioError: null }),
					job({ id: 5, audioStatus: "stored", audioError: null }),
					// Covers the statusLabel "queued" arm in OpsSections.
					job({ id: 6, audioStatus: "queued", audioError: null }),
				],
			}),
		);
		openTab("Audio pipeline jobs");
		// Only the "stored" row is retryable — exactly one Retry button.
		expect(screen.getAllByText("Retry")).toHaveLength(1);
		// "Stored"/"Processing" also appear as queue stat labels — assert presence.
		expect(screen.getAllByText("Stored").length).toBeGreaterThan(0);
		expect(screen.getAllByText("Processing").length).toBeGreaterThan(0);
		expect(screen.getAllByText("Queued").length).toBeGreaterThan(0);
	});

	it("searches rows with missing patient names and shows the no-match row", () => {
		render(
			page({
				jobs: [
					job({
						id: 8,
						audioStatus: "done",
						audioError: null,
						patientName: null,
					}),
					job({
						id: 9,
						patientName: "Ana",
						audioStatus: "done",
						audioError: null,
					}),
				],
			}),
		);
		openTab("Audio pipeline jobs");
		fireEvent.change(screen.getByLabelText("Filter jobs"), {
			target: { value: "ana" },
		});
		expect(screen.queryByText("#8")).toBeNull();
		expect(screen.getByText("#9")).toBeTruthy();
		fireEvent.change(screen.getByLabelText("Filter jobs"), {
			target: { value: "zzz" },
		});
		expect(screen.getByText("No jobs match the filter.")).toBeTruthy();
	});

	it("marks truncated storage listings as lower bounds", () => {
		render(page({ storage: { objects: 1000, bytes: 2048, truncated: true } }));
		openTab("Runtime");
		expect(screen.getByText(/lower bound/)).toBeTruthy();
	});

	it("formats sub-kilobyte storage totals", () => {
		render(page({ storage: { objects: 1, bytes: 512, truncated: false } }));
		openTab("Runtime");
		expect(screen.getByText(/512 B/)).toBeTruthy();
	});

	it("localizes the console in pt-BR", () => {
		render(page({ locale: "pt-BR" }));
		expect(screen.getByText("Tarefas")).toBeTruthy();
		openTab("Tarefas do pipeline de áudio");
		expect(screen.getByText("Falhou")).toBeTruthy();
	});
});
