// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { PanelPageContext } from "@physal/framework/kernel";

import { JobsPlatformPage } from "./platform-page.tsx";

vi.mock("./views/JobsConsolePage.tsx", () => ({
	JobsConsolePage: (props: Record<string, unknown>) => (
		<div data-testid="jobs-console">{JSON.stringify(props)}</div>
	),
}));

const ctx = (locale = "en") =>
	({ plugins: [], locale, i18n: undefined }) as unknown as PanelPageContext;

const viewProps = () =>
	JSON.parse(screen.getByTestId("jobs-console").textContent ?? "{}") as Record<string, unknown>;

afterEach(cleanup);

describe("JobsPlatformPage", () => {
	it("narrows loader data into view props", () => {
		render(
			<JobsPlatformPage
				data={{
					queues: [{ id: "jobs", name: "ktb:jobs" }],
					runs: [{ id: "run-1", kind: "jobs.ping" }],
					kinds: ["jobs.ping"],
					jobs: [{ id: 9, audioStatus: "failed" }],
					queue: { pending: 1, processing: 0, done: 2, failed: 0 },
					storage: { objects: 3, bytes: 99, truncated: false },
				}}
				ctx={ctx("pt-BR")}
			/>,
		);
		expect(viewProps()).toMatchObject({
			queues: [{ id: "jobs", name: "ktb:jobs" }],
			runs: [{ id: "run-1", kind: "jobs.ping" }],
			kinds: ["jobs.ping"],
			jobs: [{ id: 9, audioStatus: "failed" }],
			queue: { pending: 1, processing: 0, done: 2, failed: 0 },
			storage: { objects: 3, bytes: 99, truncated: false },
			locale: "pt-BR",
		});
	});

	it("degrades missing loader data to null props", () => {
		render(<JobsPlatformPage data={undefined} ctx={ctx()} />);
		expect(viewProps()).toMatchObject({
			queues: null,
			runs: null,
			kinds: null,
			jobs: null,
			queue: null,
			storage: null,
			locale: "en",
		});
	});
});
