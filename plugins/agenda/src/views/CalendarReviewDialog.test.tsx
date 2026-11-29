// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { agendaMessages } from "../i18n.ts";
import {
	CalendarReviewDialog,
	type CalendarReviewItem,
	type CalendarReviewResolution,
} from "./CalendarReviewDialog.tsx";

const selectMock = vi.hoisted(() => ({ onValueChange: (_value: string | null) => {} }));
vi.mock("@physal/framework/ui/components/select", async () => {
	const React = await import("react");
	return {
		Select: ({
			onValueChange,
			children,
		}: {
			onValueChange?: (v: string | null) => void;
			children?: unknown;
		}) => {
			selectMock.onValueChange = onValueChange ?? (() => {});
			return React.createElement("div", null, children as never);
		},
		SelectTrigger: ({ children, ...props }: { children?: unknown }) =>
			React.createElement("button", { type: "button", ...props }, children as never),
		SelectValue: () => null,
		SelectContent: ({ children }: { children?: unknown }) =>
			React.createElement(
				"div",
				null,
				children as never,
				React.createElement(
					"button",
					{ type: "button", onClick: () => selectMock.onValueChange(null) },
					"Clear",
				),
			),
		SelectItem: ({ children, value }: { children?: unknown; value: string }) =>
			React.createElement(
				"button",
				{ type: "button", onClick: () => selectMock.onValueChange(value) },
				children as never,
			),
	};
});

const t = agendaMessages("en");
const patients = [
	{ id: 1, name: "Ana" },
	{ id: 2, name: null },
];
const base: CalendarReviewItem = {
	externalEventId: "evt-1",
	title: "Consulta",
	startsAt: "2030-01-07T12:00:00.000Z",
	endsAt: new Date("2030-01-07T12:30:00.000Z"),
	reason: "patient-needed",
};
const renderDialog = (
	items: readonly CalendarReviewItem[] = [base],
	resolve = vi.fn<() => Promise<CalendarReviewResolution>>(async () => ({
		ok: true,
		status: "created",
	})),
) => {
	const onDone = vi.fn<(id: string, scheduled: boolean) => void>();
	const onClose = vi.fn<() => void>();
	render(
		<CalendarReviewDialog
			items={items}
			patients={patients}
			t={t}
			resolve={resolve}
			onDone={onDone}
			onClose={onClose}
		/>,
	);
	return { onDone, onClose, resolve };
};
const schedule = async () => {
	fireEvent.click(screen.getByText("Ana"));
	fireEvent.click(screen.getByRole("button", { name: "Schedule" }));
	await waitFor(() =>
		expect(screen.getByRole("button", { name: /Schedule|Scheduling/ })).toBeTruthy(),
	);
};

afterEach(cleanup);

describe("CalendarReviewDialog", () => {
	it("schedules an actionable item with the selected patient", async () => {
		const { onDone, resolve } = renderDialog();
		await schedule();
		await waitFor(() => expect(onDone).toHaveBeenCalledWith("evt-1", true));
		expect(resolve).toHaveBeenCalledWith(base, 1);
	});

	it("ignores an item without scheduling it", () => {
		const { onDone, resolve } = renderDialog();
		fireEvent.click(screen.getByRole("button", { name: "Ignore" }));
		expect(onDone).toHaveBeenCalledWith("evt-1", false);
		expect(resolve).not.toHaveBeenCalled();
	});

	it("shows a conflict when the chosen slot is occupied", async () => {
		renderDialog(
			[base],
			vi.fn<() => Promise<CalendarReviewResolution>>(async () => ({
				ok: true,
				status: "conflict",
			})),
		);
		fireEvent.click(screen.getByText("Ana"));
		fireEvent.click(screen.getByRole("button", { name: "Schedule" }));
		expect(await screen.findByText(t.calendar.review.conflict)).toBeTruthy();
	});

	it("shows failure copy for rejected and throwing resolutions", async () => {
		renderDialog(
			[base],
			vi.fn<() => Promise<CalendarReviewResolution>>(async () => ({ ok: false })),
		);
		fireEvent.click(screen.getByText("Ana"));
		fireEvent.click(screen.getByRole("button", { name: "Schedule" }));
		expect(await screen.findByText(t.calendar.review.failed)).toBeTruthy();
		cleanup();
		renderDialog(
			[base],
			vi.fn(async () => {
				throw new Error("boom");
			}),
		);
		fireEvent.click(screen.getByText("Ana"));
		fireEvent.click(screen.getByRole("button", { name: "Schedule" }));
		expect(await screen.findByText(t.calendar.review.failed)).toBeTruthy();
	});

	it("renders every reason and hides patient actions for non-actionable items", () => {
		renderDialog([
			{ ...base, externalEventId: "a", reason: "ambiguous-patient" },
			{ ...base, externalEventId: "b", reason: "all-day" },
			{ ...base, externalEventId: "c", reason: "cancelled" },
		]);
		expect(screen.getByText(t.calendar.review.ambiguousPatient)).toBeTruthy();
		expect(screen.getByText(t.calendar.review.allDay)).toBeTruthy();
		expect(screen.getByText(t.calendar.review.cancelled)).toBeTruthy();
		expect(screen.getAllByRole("button", { name: "Schedule" })).toHaveLength(1);
	});

	it("clears a selection and closes from the footer", () => {
		const { onClose } = renderDialog();
		fireEvent.click(screen.getByText("Ana"));
		fireEvent.click(screen.getByText("Clear"));
		expect(screen.getByRole("button", { name: "Schedule" })).toHaveProperty("disabled", true);
		fireEvent.click(screen.getAllByRole("button", { name: "Close" }).at(-1)!);
		expect(onClose).toHaveBeenCalled();
	});

	it("stays open while items exist", () => {
		renderDialog([]);
		expect(screen.queryByText(t.calendar.review.title)).toBeNull();
	});
});
