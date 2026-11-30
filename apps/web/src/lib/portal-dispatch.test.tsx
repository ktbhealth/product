// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const getSessionUserFn = vi.fn(
	async (): Promise<{ id: string; email: string; name: string } | null> => ({
		id: "u1",
		email: "doc@x.com",
		name: "Dra",
	}),
);
const pluginStatesFn = vi.fn(async () => ({ enabled: [] as string[] }));
const portalAudiencesFn = vi.fn(async () => [] as string[]);
const portalPageDataFn = vi.fn(
	async (_path: string): Promise<{ status: string; data?: unknown }> => ({
		status: "ok",
		data: null,
	}),
);
const boundTenantFn = vi.fn(
	async () => null as { id: number; role: string; roleRank: number } | null,
);
const signOut = vi.fn(async () => {});

vi.mock("@physal/framework/auth-better/client", () => ({
	authClient: { signOut: () => signOut() },
}));

vi.mock("#/lib/fns.ts", () => ({
	getSessionUserFn: () => getSessionUserFn(),
	pluginStatesFn: () => pluginStatesFn(),
	portalAudiencesFn: () => portalAudiencesFn(),
	portalPageDataFn: (arg: { data: string }) => portalPageDataFn(arg.data),
	boundTenantFn: () => boundTenantFn(),
	appPageDataFn: vi.fn(),
	platformAdminFn: vi.fn(async () => true),
	consoleDeniedFn: vi.fn(async (): Promise<string[]> => []),
	listMyNotificationsFn: vi.fn(async () => []),
	countMyUnreadNotificationsFn: vi.fn(async () => 0),
	markMyNotificationsReadFn: vi.fn(),
	markAllMyNotificationsReadFn: vi.fn(),
	i18nRouteFn: vi.fn(async () => undefined),
}));
// Theme resolution is a server fn — stub it so the loader stays pure.
vi.mock("@physal/framework/theme/fns", () => ({
	themeScopeFn: vi.fn(async () => null),
}));
// The sidebar review-badge feed is a server fn — stub it like theme.
vi.mock("@ktb/consultations/fns", () => ({
	countPendingReviewFn: vi.fn(async () => ({ count: 0 })),
}));

vi.mock("#/lib/registry.ts", async (importOriginal) => {
	const actual = await importOriginal<typeof import("#/lib/registry.ts")>();
	return {
		...actual,
		// A locale-pinned instance no real plugin declares — appended so
		// the pinned-locale chrome branch is reachable in tests.
		portalInstances: [
			...actual.portalInstances,
			{
				instance: {
					id: "clinician-pt",
					basePath: "/portal/clinician-pt",
					label: "Clinician PT",
					locale: "pt-BR",
				},
				pluginId: "test.pinned",
			},
		],
		collectChrome: (...args: Parameters<typeof actual.collectChrome>) => [
			...actual.collectChrome(...args),
			...chromeExtra.filter((entry) => entry.region === args[1]),
		],
	};
});

let pathname = "/portal/doctor/test";
let rootData: { user: unknown; pluginStates: { enabled: string[] }; i18n?: unknown } = {
	user: { id: "u1", email: "doc@x.com", name: "Dra" },
	pluginStates: { enabled: [] },
};
let chromeExtra: { id: string; region: string; content: Record<string, unknown> }[] = [];

beforeAll(() => {
	window.matchMedia =
		window.matchMedia ??
		((query: string) =>
			({
				matches: false,
				media: query,
				onchange: null,
				addListener: () => {},
				removeListener: () => {},
				addEventListener: () => {},
				removeEventListener: () => {},
				dispatchEvent: () => false,
			}) as MediaQueryList);
});

vi.mock("@tanstack/react-router", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@tanstack/react-router")>();
	return {
		...actual,
		useLocation: (opts?: { select?: (l: { pathname: string }) => unknown }) => {
			const loc = { pathname };
			return opts?.select ? opts.select(loc) : loc;
		},
		getRouteApi: () => ({
			useLoaderData: () => rootData,
		}),
		Link: (props: Record<string, unknown>) => {
			const { to, children, ...rest } = props;
			return createElement("a", { href: to as string, ...rest }, children as never);
		},
	};
});

import { portalBeforeLoad, portalLoader, PortalInstanceShell } from "./portal-dispatch.tsx";
import { KTB_DEFAULT_THEME } from "@physal/framework/theme/default-theme";
import { portalPages } from "#/lib/registry.ts";
import { plugins } from "#/plugins.ts";
import type { PanelPage } from "@physal/framework/kernel";

const ALL_ENABLED = { enabled: plugins.map((p) => p.id) };

const TEST_PAGE: PanelPage = {
	id: "test.widget",
	path: "/portal/doctor/test",
	component: () => createElement("div", { "data-testid": "portal-page" }, "CLINICIAN PAGE"),
};

const PINNED_PAGE: PanelPage = {
	id: "test.widget.pt",
	path: "/portal/clinician-pt/test",
	component: () => createElement("div", { "data-testid": "portal-page-pt" }, "PT PAGE"),
};

const registerPage = (page: PanelPage = TEST_PAGE) => {
	const pages = portalPages as unknown as Map<
		string,
		{ page: PanelPage; pluginId: string; pkg?: string }
	>;
	// Mirrors a real registry entry: the owning plugin's pkg stamp
	// makes the enable gate package-granular.
	pages.set(page.path, { page, pluginId: "clinician.pages", pkg: "clinician" });
	return () => pages.delete(page.path);
};

const baseLoaderData = {
	path: "/portal/doctor/test",
	instanceId: "doctor",
	data: null,
	audiences: [] as string[],
	pluginStates: ALL_ENABLED,
	theme: null,
	tenant: null,
};

const shell = (overrides: Record<string, unknown> = {}) =>
	createElement(PortalInstanceShell, {
		loaderData: { ...baseLoaderData, ...overrides } as never,
	});

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	chromeExtra = [];
	signOut.mockClear();
	pathname = "/portal/doctor/test";
	getSessionUserFn.mockReset().mockResolvedValue({ id: "u1", email: "doc@x.com", name: "Dra" });
	pluginStatesFn.mockReset().mockResolvedValue(ALL_ENABLED);
	portalAudiencesFn.mockReset().mockResolvedValue([]);
	portalPageDataFn.mockReset().mockResolvedValue({ status: "ok", data: null });
	boundTenantFn.mockReset().mockResolvedValue(null);
	rootData = {
		user: { id: "u1", email: "doc@x.com", name: "Dra" },
		pluginStates: ALL_ENABLED,
	};
});

describe("portalBeforeLoad", () => {
	it.each([
		["doctor", "/login/doctor"],
		["secretary", "/login/secretary"],
		["patient", "/login/patient"],
		["ghost", "/login"],
	] as const)("redirects anonymous /portal/%s visitors to %s", async (instance, login) => {
		getSessionUserFn.mockResolvedValue(null);
		const caught = await portalBeforeLoad(instance).catch((e: unknown) => e);
		expect(caught).toMatchObject({ status: 307, options: { href: login } });
	});

	it("passes for signed-in users", async () => {
		await expect(portalBeforeLoad("doctor")).resolves.toBeUndefined();
	});
});

describe("portalLoader", () => {
	it("404s unknown instance ids", async () => {
		await expect(
			portalLoader({ params: { _splat: "portal/ghost/x" }, instanceId: "ghost" }),
		).rejects.toMatchObject({ isNotFound: true });
	});

	it("404s a missing splat — the root path owns no portal page", async () => {
		await expect(portalLoader({ params: {}, instanceId: "doctor" })).rejects.toMatchObject({
			isNotFound: true,
		});
	});

	it("404s paths no portal page owns", async () => {
		const unregister = registerPage();
		try {
			await expect(
				portalLoader({ params: { _splat: "portal/doctor/nope" }, instanceId: "doctor" }),
			).rejects.toMatchObject({ isNotFound: true });
		} finally {
			unregister();
		}
	});

	it("404s when the page's or the instance's package is fully disabled", async () => {
		const unregister = registerPage();
		try {
			// Package granularity: the gate is live while ANY
			// member id of `plugins/<pkg>` is enabled — disabling every
			// clinician member kills both the page gate and the portal
			// instance gate.
			const clinicianIds = plugins.filter((p) => p.pkg === "clinician").map((p) => p.id);
			expect(clinicianIds.length).toBeGreaterThan(1);
			pluginStatesFn.mockResolvedValue({
				enabled: plugins.filter((p) => !clinicianIds.includes(p.id)).map((p) => p.id),
			});
			await expect(
				portalLoader({ params: { _splat: "portal/doctor/test" }, instanceId: "doctor" }),
			).rejects.toMatchObject({ isNotFound: true });
			// The enablement gate runs before the page-data server fn —
			// a disabled package's loader work never starts.
			expect(portalPageDataFn).not.toHaveBeenCalled();
		} finally {
			unregister();
		}
	});

	it("stays live while any member of the package is enabled", async () => {
		const unregister = registerPage();
		try {
			// Disabling only the instance plugin's own id leaves sibling
			// clinician.* ids enabled — the package gate stays open, same
			// contract as pageData and the CQRS gate.
			pluginStatesFn.mockResolvedValue({
				enabled: plugins.filter((p) => p.id !== "clinician.portal").map((p) => p.id),
			});
			const res = (await portalLoader({
				params: { _splat: "portal/doctor/test" },
				instanceId: "doctor",
			})) as { path: string };
			expect(res.path).toBe("/portal/doctor/test");
		} finally {
			unregister();
		}
	});

	it("404s when the data fn reports notfound", async () => {
		const unregister = registerPage();
		try {
			portalPageDataFn.mockResolvedValue({ status: "notfound" });
			await expect(
				portalLoader({ params: { _splat: "portal/doctor/test" }, instanceId: "doctor" }),
			).rejects.toMatchObject({ isNotFound: true });
		} finally {
			unregister();
		}
	});

	it("surfaces a middleware redirect verdict as a router redirect", async () => {
		const unregister = registerPage();
		try {
			portalPageDataFn.mockResolvedValue({
				status: "redirect",
				to: "/login/doctor",
			} as never);
			const err = await portalLoader({
				params: { _splat: "portal/doctor/test" },
				instanceId: "doctor",
			}).catch((e: unknown) => e);
			// redirect({ href }) surfaces as a 307 Response in the loader.
			expect(err).toBeInstanceOf(Response);
			expect((err as Response).status).toBe(307);
			expect((err as Response).headers.get("location")).toBe("/login/doctor");
		} finally {
			unregister();
		}
	});

	it("resolves the bare instance root to the instance path", async () => {
		const unregister = registerPage();
		try {
			portalPageDataFn.mockResolvedValue({ status: "ok", data: { view: "home" } });
			const res = (await portalLoader({
				params: { _splat: "portal/doctor" },
				instanceId: "doctor",
			})) as { path: string; data: unknown };
			expect(res.path).toBe("/portal/doctor");
			expect(portalPageDataFn).toHaveBeenCalledWith("/portal/doctor");
		} finally {
			unregister();
		}
	});

	it("returns path, instance id, data, audiences and plugin states on success", async () => {
		const unregister = registerPage();
		try {
			portalAudiencesFn.mockResolvedValue(["doctor"]);
			pluginStatesFn.mockResolvedValue({ enabled: ["clinician.portal", "clinician.pages"] });
			portalPageDataFn.mockResolvedValue({ status: "ok", data: { rows: [1] } });
			const res = (await portalLoader({
				params: { _splat: "portal/doctor/test" },
				instanceId: "doctor",
			})) as Record<string, unknown>;
			expect(res).toEqual({
				path: "/portal/doctor/test",
				instanceId: "doctor",
				data: { rows: [1] },
				audiences: ["doctor"],
				pluginStates: { enabled: ["clinician.portal", "clinician.pages"] },
				theme: null,
				tenant: null,
				pendingReviewCount: 0,
			});
			expect(portalPageDataFn).toHaveBeenCalledWith("/portal/doctor/test");
		} finally {
			unregister();
		}
	});
});

describe("PortalInstanceShell", () => {
	it("renders the contributed page inside PortalShell", () => {
		const unregister = registerPage();
		try {
			render(shell());
			expect(screen.getByTestId("portal-page").textContent).toBe("CLINICIAN PAGE");
			expect(screen.getAllByText("Doctor").length).toBeGreaterThan(0);
		} finally {
			unregister();
		}
	});

	it("pins the locale picker to the instance locale when one is declared", () => {
		const unregister = registerPage(PINNED_PAGE);
		pathname = "/portal/clinician-pt/test";
		rootData = {
			user: { id: "u1", email: "doc@x.com", name: "Dra" },
			pluginStates: ALL_ENABLED,
			i18n: { locale: "en", catalog: {} },
		};
		try {
			render(
				shell({
					path: "/portal/clinician-pt/test",
					instanceId: "clinician-pt",
				}),
			);
			expect(screen.getByTestId("portal-page-pt").textContent).toBe("PT PAGE");
		} finally {
			unregister();
		}
	});

	it("returns null when the instance is unknown", () => {
		const { container } = render(shell({ instanceId: "ghost" }));
		expect(container.innerHTML).toBe("");
	});

	it("returns null when the page path resolves no descriptor", () => {
		const { container } = render(shell({ path: "/portal/doctor/nope" }));
		expect(container.innerHTML).toBe("");
	});

	it("renders injected sidebar and header chrome, skipping mismatched kinds", () => {
		const unregister = registerPage();
		chromeExtra = [
			{
				id: "t.sb",
				region: "portal.sidebar",
				content: {
					kind: "sidebarItem",
					item: { to: "/portal/doctor/test", label: "Test Page", group: "Care" },
				},
			},
			{
				id: "t.hdr",
				region: "portal.header.actions",
				content: {
					kind: "headerAction",
					id: "t.hdr.c",
					component: () => createElement("div", null, "HDR-ACTION"),
				},
			},
			// Mismatched kinds are dropped by the flatMap filters.
			{
				id: "t.sb-link",
				region: "portal.sidebar",
				content: { kind: "link", to: "/x", label: "X" },
			},
			{
				id: "t.hdr-note",
				region: "portal.header.actions",
				content: { kind: "note", key: "k", fallback: "f" },
			},
		];
		try {
			render(shell());
			expect(screen.getAllByText("Test Page").length).toBeGreaterThan(0);
			expect(screen.getAllByText("Care").length).toBeGreaterThan(0);
			expect(screen.getByText("HDR-ACTION")).toBeTruthy();
		} finally {
			unregister();
		}
	});

	it("shows tenant-admin sidebar entries only for admin+ bound tenants", () => {
		const unregister = registerPage();
		try {
			// The real vault.chrome contribution carries
			// `when.minUserCounts: { tenantRoleRank: 2 }` (admin) —
			// personal scope hides it.
			const { unmount } = render(shell({ tenant: null }));
			expect(screen.queryByText("Vault")).toBeNull();
			unmount();
			const member = render(shell({ tenant: { id: 1, role: "member", roleRank: 1 } }));
			expect(member.queryByText("Vault")).toBeNull();
			member.unmount();
			// No session user → clinical/tenant gates fail closed too.
			rootData = { user: null, pluginStates: ALL_ENABLED };
			const anon = render(shell({ tenant: { id: 1, role: "admin", roleRank: 2 } }));
			expect(anon.queryByText("Vault")).toBeNull();
			anon.unmount();
			rootData = { pluginStates: ALL_ENABLED } as never;
			const noUser = render(shell({ tenant: { id: 1, role: "admin", roleRank: 2 } }));
			expect(noUser.queryByText("Vault")).toBeNull();
			noUser.unmount();
			rootData = {
				user: { id: "u1", email: "doc@x.com", name: "Dra" },
				pluginStates: ALL_ENABLED,
			};
			render(shell({ tenant: { id: 1, role: "admin", roleRank: 2 } }));
			expect(screen.getAllByText("Vault").length).toBeGreaterThan(0);
		} finally {
			unregister();
		}
	});

	it("shows the portal switcher when more than one instance admits the user", () => {
		const unregister = registerPage();
		try {
			render(
				shell({
					audiences: ["doctor", "platform-admin", "member"],
				}),
			);
			expect(screen.getByLabelText("Switch portal")).toBeTruthy();
		} finally {
			unregister();
		}
	});

	it("omits header actions when the platform header plugin is absent", async () => {
		// headerEnabled is a module-level registry check — re-import the
		// module with the header plugin filtered out of #/plugins.ts.
		vi.resetModules();
		vi.doMock("#/plugins.ts", async (importOriginal) => {
			const actual = await importOriginal<typeof import("#/plugins.ts")>();
			return {
				...actual,
				plugins: actual.plugins.filter((p) => p.id !== "platform.header"),
			};
		});
		try {
			const [{ PortalInstanceShell: FreshShell }, { portalPages: freshPages }] = await Promise.all([
				import("./portal-dispatch.tsx"),
				import("#/lib/registry.ts"),
			]);
			const pages = freshPages as unknown as Map<string, { page: PanelPage; pluginId: string }>;
			pages.set(TEST_PAGE.path, { page: TEST_PAGE, pluginId: "clinician.pages" });
			chromeExtra = [
				{
					id: "t.hdr",
					region: "portal.header.actions",
					content: {
						kind: "headerAction",
						id: "t.hdr.c",
						component: () => createElement("div", null, "HDR-ACTION"),
					},
				},
			];
			render(
				createElement(FreshShell, {
					loaderData: {
						path: "/portal/doctor/test",
						instanceId: "doctor",
						data: null,
						audiences: [],
						pluginStates: { enabled: plugins.map((p) => p.id) },
						theme: null,
					} as never,
				}),
			);
			expect(screen.getByTestId("portal-page")).toBeTruthy();
			expect(screen.queryByText("HDR-ACTION")).toBeNull();
			pages.delete(TEST_PAGE.path);
		} finally {
			vi.doUnmock("#/plugins.ts");
			vi.resetModules();
		}
	});

	it("signs out and returns to the app", async () => {
		const unregister = registerPage();
		const assign = vi.fn();
		vi.stubGlobal("location", { assign });
		try {
			render(shell());
			fireEvent.click(screen.getByTitle("Sign out"));
			await waitFor(() => expect(assign).toHaveBeenCalledWith("/"));
			expect(signOut).toHaveBeenCalledOnce();
		} finally {
			unregister();
		}
	});

	it("renders the theme brand mark, style block and preview banner", () => {
		const unregister = registerPage();
		try {
			const { container } = render(shell({ theme: { ...KTB_DEFAULT_THEME, preview: true } }));
			expect(screen.getByText("Theme preview active")).toBeTruthy();
			expect(container.querySelector("style")).not.toBeNull();
			expect(container.querySelector('img[src="/brand/logo-horizontal.svg"]')).not.toBeNull();
		} finally {
			unregister();
		}
	});

	it("falls back to the row appName for brand when brand json is empty", () => {
		const unregister = registerPage();
		try {
			render(shell({ theme: { ...KTB_DEFAULT_THEME, brand: null, appName: "Acme Health" } }));
			expect(screen.getByText("Acme Health")).toBeTruthy();
		} finally {
			unregister();
		}
	});

	it("renders no brand slot for a brand-less theme but still emits theme css", () => {
		const unregister = registerPage();
		try {
			const { container } = render(
				shell({ theme: { ...KTB_DEFAULT_THEME, brand: null, appName: null } }),
			);
			expect(container.querySelector("style")).not.toBeNull();
			expect(container.querySelector('img[src^="/brand/"]')).toBeNull();
			expect(screen.queryByText("Theme preview active")).toBeNull();
		} finally {
			unregister();
		}
	});

	it("renders portal.brand chrome with host chrome props and wires sign-out", async () => {
		const unregister = registerPage();
		chromeExtra = [
			{
				id: "t.brand-btn",
				region: "portal.brand",
				content: {
					kind: "component",
					component: (props: { signOut?: () => Promise<void> }) =>
						createElement(
							"button",
							{
								"data-testid": "brand-signout",
								onClick: () => void props.signOut?.(),
							},
							"BRAND-SIGNOUT",
						),
				},
			},
			// Non-component kinds in the brand region are dropped.
			{
				id: "t.brand-note",
				region: "portal.brand",
				content: { kind: "note", key: "k", fallback: "f" },
			},
		];
		const assign = vi.fn();
		vi.stubGlobal("location", { assign });
		try {
			render(shell());
			fireEvent.click(screen.getByTestId("brand-signout"));
			await waitFor(() => expect(assign).toHaveBeenCalledWith("/"));
			expect(signOut).toHaveBeenCalledOnce();
		} finally {
			unregister();
		}
	});
});
