import { describe, expect, it } from "vitest";

import type { ChromeProps } from "@physal/framework/kernel";

import { createPortalChrome } from "./portal-chrome.tsx";

describe("createPortalChrome", () => {
	it("defaults to the kernel chrome collector when none is injected", () => {
		const { PortalChrome } = createPortalChrome({
			plugins: [],
			portalInstances: [],
			usePathname: () => "/",
			useRootData: () => ({}),
			headerEnabled: false,
			itemLabel: (_to, fallback) => fallback,
			groupLabel: () => "",
			chromeProps: () => ({}) as ChromeProps,
			shell: () => null,
			brandMark: () => null,
			previewBanner: () => null,
			admitsPortal: () => false,
			signOut: async () => {},
		});
		expect(PortalChrome).toBeTypeOf("function");
	});
});
