// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	props: { current: undefined as Record<string, unknown> | undefined },
}));

vi.mock("@tanstack/react-router", () => ({
	useLocation: (opts: { select: (l: { pathname: string }) => unknown }) =>
		opts.select({ pathname: "/portal/doctor/review" }),
}));
vi.mock("@ktb/consultations/views", () => ({
	ReviewModePage: (props: Record<string, unknown>) => {
		mocks.props.current = props;
		return createElement("div", { "data-testid": "review-mode-page" });
	},
}));

import { ClinicianReviewPage } from "./ClinicianReviewPage.tsx";

const ctx = { plugins: [], locale: "en" };

afterEach(() => {
	cleanup();
	mocks.props.current = undefined;
});

describe("ClinicianReviewPage", () => {
	it("renders nothing for the missing view", () => {
		const { container } = render(<ClinicianReviewPage data={{ view: "missing" }} ctx={ctx} />);
		expect(container.firstChild).toBeNull();
		expect(mocks.props.current).toBeUndefined();
	});

	it("defaults absent loader data to the missing view", () => {
		const { container } = render(<ClinicianReviewPage data={undefined} ctx={ctx} />);
		expect(container.firstChild).toBeNull();
	});

	it("maps queue loader data into ReviewModePage", () => {
		const queue = [{ id: 9 }];
		render(<ClinicianReviewPage data={{ view: "queue", queue, author: "u1" }} ctx={ctx} />);
		expect(mocks.props.current).toMatchObject({
			queue,
			c: null,
			author: "u1",
			locale: "en",
			portalBase: "/portal/doctor",
		});
	});

	it("passes the resolved record through on the item view", () => {
		const c = { id: 9 };
		const queue = [{ id: 9 }];
		render(<ClinicianReviewPage data={{ view: "item", queue, c, author: "u1" }} ctx={ctx} />);
		expect(mocks.props.current).toMatchObject({ queue, c, author: "u1" });
	});
});
