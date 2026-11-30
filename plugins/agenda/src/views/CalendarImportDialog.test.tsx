// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { FilterExpr } from "@physal/framework/filters";

import { agendaMessages } from "../i18n.ts";
import { buildImportFilter, CalendarImportDialog } from "./CalendarImportDialog.tsx";

const base = {
	dateFrom: "2026-11-01",
	dateTo: "2026-11-30",
	text: "",
	location: "",
	participant: "",
	eventTypes: [] as readonly string[],
	tagKey: "",
	tagValue: "",
};

describe("buildImportFilter", () => {
	it("composes just the window when every optional input is blank", () => {
		const filter = buildImportFilter(base);
		expect(filter).not.toBeNull();
		expect(filter?.op).toBe("and");
		if (filter?.op !== "and") return;
		expect(filter.args).toHaveLength(2);
		const [endsBound, startBound] = filter.args;
		expect(endsBound).toMatchObject({ op: "gt", field: "endsAt" });
		expect(startBound).toMatchObject({ op: "lt", field: "startsAt" });
		// Local-midnight boundaries; the end date is exclusive +1 day.
		if (endsBound?.op === "gt" && startBound?.op === "lt") {
			expect(new Date(String(endsBound.value)).getTime()).toBe(
				new Date("2026-11-01T00:00:00").getTime(),
			);
			expect(new Date(String(startBound.value)).getTime()).toBe(
				new Date("2026-12-01T00:00:00").getTime(),
			);
		}
	});

	it("adds text, location, participant, types and tag conditions", () => {
		const filter = buildImportFilter({
			...base,
			text: "consulta",
			location: "clínica",
			participant: "maria@",
			eventTypes: ["default", "outOfOffice"],
			tagKey: "workspace",
			tagValue: "ktb",
		});
		if (filter?.op !== "and") throw new Error("expected and node");
		expect(filter.args).toContainEqual({ op: "contains", field: "text", value: "consulta" });
		expect(filter.args).toContainEqual({ op: "contains", field: "location", value: "clínica" });
		expect(filter.args).toContainEqual({ op: "contains", field: "attendee", value: "maria@" });
		expect(filter.args).toContainEqual({
			op: "in",
			field: "eventType",
			values: ["default", "outOfOffice"],
		});
		expect(filter.args).toContainEqual({ op: "eq", field: "property.workspace", value: "ktb" });
	});

	it("drops blank optional inputs and half-filled tag pairs", () => {
		const filter = buildImportFilter({ ...base, tagKey: "workspace", tagValue: "" });
		if (filter?.op !== "and") throw new Error("expected and node");
		expect(filter.args).toHaveLength(2);
	});

	it("returns null without a valid date range", () => {
		expect(buildImportFilter({ ...base, dateFrom: "" })).toBeNull();
		expect(buildImportFilter({ ...base, dateTo: "" })).toBeNull();
		expect(buildImportFilter({ ...base, dateFrom: "not-a-date" })).toBeNull();
		expect(buildImportFilter({ ...base, dateTo: "not-a-date" })).toBeNull();
	});
});

const t = agendaMessages("en");

const renderDialog = ({ busy = false }: { busy?: boolean } = {}) => {
	const onImport = vi.fn<(filter: FilterExpr) => void>();
	const onClose = vi.fn<() => void>();
	render(<CalendarImportDialog open busy={busy} t={t} onImport={onImport} onClose={onClose} />);
	return { onImport, onClose };
};

afterEach(cleanup);

describe("CalendarImportDialog", () => {
	it("renders the filter form defaulting to the current month", () => {
		renderDialog();
		const dialog = screen.getByRole("dialog");
		expect(within(dialog).getByText("Import from Google")).toBeTruthy();
		const from = screen.getByLabelText("From") as HTMLInputElement;
		const to = screen.getByLabelText("To") as HTMLInputElement;
		expect(from.value).toMatch(/^\d{4}-\d{2}-01$/);
		expect(to.value).toMatch(/^\d{4}-\d{2}-01$/);
		for (const label of ["Regular", "Out of office", "Focus time", "Birthdays"]) {
			expect(within(dialog).getByText(label)).toBeTruthy();
		}
	});

	it("submits the composed filter with every filled input", () => {
		const { onImport } = renderDialog();
		fireEvent.change(screen.getByLabelText("From"), { target: { value: "2026-11-01" } });
		fireEvent.change(screen.getByLabelText("To"), { target: { value: "2026-11-30" } });
		fireEvent.change(screen.getByLabelText("Search text"), { target: { value: "consulta" } });
		fireEvent.change(screen.getByLabelText("Location"), { target: { value: "clínica" } });
		fireEvent.change(screen.getByLabelText("Participant"), { target: { value: "maria@" } });
		const boxes = screen.getAllByRole("checkbox");
		// Toggle the first type on and off, then pick two others — covers
		// both the add and the remove branches of toggleType.
		fireEvent.click(boxes[0]!);
		fireEvent.click(boxes[0]!);
		fireEvent.click(boxes[1]!);
		fireEvent.click(boxes[2]!);
		fireEvent.change(screen.getByLabelText("key"), { target: { value: "workspace" } });
		fireEvent.change(screen.getByLabelText("value"), { target: { value: "ktb" } });
		fireEvent.click(screen.getByRole("button", { name: "Import" }));
		expect(onImport).toHaveBeenCalledTimes(1);
		const filter = onImport.mock.calls[0]?.[0];
		expect(filter?.op).toBe("and");
		if (filter?.op !== "and") return;
		expect(filter.args).toContainEqual({ op: "contains", field: "text", value: "consulta" });
		expect(filter.args).toContainEqual({ op: "contains", field: "location", value: "clínica" });
		expect(filter.args).toContainEqual({ op: "contains", field: "attendee", value: "maria@" });
		expect(filter.args).toContainEqual({
			op: "in",
			field: "eventType",
			values: ["outOfOffice", "focusTime"],
		});
		expect(filter.args).toContainEqual({ op: "eq", field: "property.workspace", value: "ktb" });
	});

	it("blocks submit until the range is complete and while busy", () => {
		const first = renderDialog();
		const submit = screen.getByRole("button", { name: "Import" });
		expect(submit).toHaveProperty("disabled", false);
		fireEvent.change(screen.getByLabelText("From"), { target: { value: "" } });
		expect(submit).toHaveProperty("disabled", true);
		fireEvent.submit(document.querySelector("form")!);
		expect(first.onImport).not.toHaveBeenCalled();
		// From set + To empty hits the last disjunct of the disabled guard.
		fireEvent.change(screen.getByLabelText("From"), { target: { value: "2026-11-01" } });
		fireEvent.change(screen.getByLabelText("To"), { target: { value: "" } });
		expect(submit).toHaveProperty("disabled", true);
		fireEvent.submit(document.querySelector("form")!);
		expect(first.onImport).not.toHaveBeenCalled();
		cleanup();

		const second = renderDialog({ busy: true });
		// The spinner's aria-label joins the button's accessible name.
		const busySubmit = screen.getByRole("button", { name: /Importing/ });
		expect(busySubmit).toHaveProperty("disabled", true);
		expect(screen.getByRole("button", { name: "Cancel" })).toHaveProperty("disabled", true);
		fireEvent.submit(document.querySelector("form")!);
		expect(second.onImport).not.toHaveBeenCalled();
	});

	it("closes via the cancel button and via dialog dismissal", () => {
		const first = renderDialog();
		fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
		expect(first.onClose).toHaveBeenCalledTimes(1);
		cleanup();

		const second = renderDialog();
		fireEvent.keyDown(document.body, { key: "Escape" });
		expect(second.onClose).toHaveBeenCalled();
	});
});
