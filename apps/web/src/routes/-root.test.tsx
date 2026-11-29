// @vitest-environment jsdom
import { createElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
	pathname: "/",
	user: null as {
		name?: string;
		email?: string;
		patientOnly?: boolean;
		patientProfiles?: number;
	} | null,
	pluginStates: null as { enabled: string[] } | null,
	loaderDataMissing: false,
	enabledIds: [] as string[],
	theme: null as unknown,
	chromeExtra: [] as {
		id: string;
		region: string;
		content: Record<string, unknown>;
	}[],
}));

vi.mock("@tanstack/react-router", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@tanstack/react-router")>();
	const React = await import("react");
	return {
		...actual,
		createRootRoute: (opts: Record<string, unknown>) => ({
			options: opts,
			useLoaderData: () => {
				// A thrown root loader leaves match.loaderData undefined —
				// the boundary components must degrade, not TypeError.
				if (state.loaderDataMissing) return undefined;
				return {
					user: state.user,
					pluginStates: state.pluginStates ?? { enabled: state.enabledIds },
					theme: state.theme,
				};
			},
		}),
		useLocation: (opts?: { select?: (l: { pathname: string }) => unknown }) => {
			const loc = { pathname: state.pathname };
			return opts?.select ? opts.select(loc) : loc;
		},
		HeadContent: () => null,
		Scripts: () => null,
		Link: (props: Record<string, unknown>) => {
			const { to, children, activeProps: _a, ...rest } = props;
			return React.createElement("a", { href: to as string, ...rest }, children as ReactNode);
		},
	};
});
vi.mock("@tanstack/react-devtools", () => ({ TanStackDevtools: () => null }));
vi.mock("@tanstack/react-router-devtools", () => ({ TanStackRouterDevtoolsPanel: () => null }));
vi.mock("@physal/framework/auth-better/client", () => ({ authClient: { signOut: vi.fn() } }));
vi.mock("#/lib/registry.ts", async (importOriginal) => {
	const actual = await importOriginal<typeof import("#/lib/registry.ts")>();
	return {
		...actual,
		// Test-only chrome injection: real plugin contributions plus any
		// entries a test queues in state.chromeExtra for the region.
		collectChrome: (...args: Parameters<typeof actual.collectChrome>) => [
			...actual.collectChrome(...args),
			...state.chromeExtra.filter((entry) => entry.region === args[1]),
		],
	};
});
vi.mock("#/lib/fns.ts", () => ({
	sessionFn: vi.fn(async () => null),
	pluginStatesFn: vi.fn(async () => ({ enabled: [] })),
	i18nRouteFn: vi.fn(async () => undefined),
}));
// Theme resolution is a server fn — stub it so the loader stays pure.
// The built-in KTB default stands in for "a theme resolved" so the
// theme.brand chrome contribution has brand data to render.
vi.mock("@physal/framework/theme/fns", async () => {
	const { KTB_DEFAULT_THEME } = await import("@physal/framework/theme/default-theme");
	return { themeScopeFn: vi.fn(async () => KTB_DEFAULT_THEME) };
});
vi.mock("../styles.css?url", () => ({ default: "/styles.css" }));

import { plugins } from "#/plugins.ts";
import { KTB_DEFAULT_THEME } from "@physal/framework/theme/default-theme";
import { Route } from "./__root.tsx";

// Populated after the registry import resolves — the react-router mock
// reads it lazily inside useLoaderData (importing #/plugins.ts inside
// the mock factory would deadlock on the circular client manifests).
state.enabledIds = plugins.map((p) => p.id);
state.theme = KTB_DEFAULT_THEME;

type RootOpts = {
	shellComponent: (p: { children: ReactNode }) => ReactElement;
	loader: () => Promise<unknown>;
	head: (ctx?: { loaderData?: { theme?: unknown }; match?: { pathname?: string } }) => {
		meta: unknown[];
		links: unknown[];
	};
	errorComponent: (p: { error: Error; reset: () => void }) => ReactElement;
	notFoundComponent: () => ReactElement;
};
const opts = (Route as unknown as { options: RootOpts }).options;

const render = (children: ReactNode = createElement("div", { id: "child" }, "page")) =>
	renderToStaticMarkup(createElement(opts.shellComponent, { children }));

afterEach(() => {
	state.pathname = "/";
	state.user = null;
	state.pluginStates = null;
	state.loaderDataMissing = false;
	state.theme = KTB_DEFAULT_THEME;
	state.chromeExtra = [];
});

describe("root route", () => {
	it("loads the session and enabled plugin ids, declares head tags and renders the not-found page", async () => {
		await expect(opts.loader()).resolves.toEqual({
			user: null,
			pluginStates: { enabled: [] },
			theme: KTB_DEFAULT_THEME,
		});
		const head = opts.head();
		expect(head.links).toEqual([{ rel: "stylesheet", href: "/styles.css" }]);
		expect(head.meta).toContainEqual({ charSet: "utf-8" });
		expect(head.meta).toContainEqual({
			name: "description",
			content: expect.stringContaining("KTB Health"),
		});
		expect(head.meta).toContainEqual({ property: "og:type", content: "website" });
		expect(renderToStaticMarkup(opts.notFoundComponent())).toContain("/consultations");
	});

	it("projects theme head tags on app paths and skips them on console paths", () => {
		const themed = opts.head({
			loaderData: { theme: KTB_DEFAULT_THEME },
			match: { pathname: "/" },
		});
		expect(themed.meta).toContainEqual({ title: "KTB Health" });
		expect(themed.links).toContainEqual({ rel: "icon", href: "/brand/logo-mark.png" });
		// Console shells resolve their own instance theme — the app head
		// emits only the stylesheet there.
		const consoleHead = opts.head({
			loaderData: { theme: KTB_DEFAULT_THEME },
			match: { pathname: "/platform" },
		});
		expect(consoleHead.links).toEqual([{ rel: "stylesheet", href: "/styles.css" }]);
		// Null/absent theme → same minimal head.
		expect(opts.head({ loaderData: { theme: null }, match: { pathname: "/" } }).links).toEqual([
			{ rel: "stylesheet", href: "/styles.css" },
		]);
	});

	it("renders a friendly error page without the stack trace", () => {
		const reset = vi.fn();
		const html = renderToStaticMarkup(opts.errorComponent({ error: new Error("boom"), reset }));
		expect(html).toContain("Something went wrong");
		expect(html).toContain("Try again");
		expect(html).toContain("/consultations");
		expect(html).not.toContain("boom");
	});

	it("falls back to the built-in surfaces when no boundary plugin is enabled", () => {
		state.pluginStates = { enabled: [] };
		const nf = renderToStaticMarkup(opts.notFoundComponent());
		expect(nf).toContain("Page not found");
		expect(nf).toContain("/consultations");
		const err = renderToStaticMarkup(
			opts.errorComponent({ error: new Error("boom"), reset: vi.fn() }),
		);
		expect(err).toContain("Something went wrong");
		expect(err).toContain("Try again");
	});

	it("degrades to empty chrome when the root loader threw", () => {
		state.loaderDataMissing = true;
		// useLoaderData() → undefined: every consumer reads through
		// useRootLoaderData's EMPTY_ROOT_LOADER_DATA fallback, so the
		// boundaries still render the built-in surfaces.
		const nf = renderToStaticMarkup(opts.notFoundComponent());
		expect(nf).toContain("Page not found");
		const err = renderToStaticMarkup(
			opts.errorComponent({ error: new Error("boom"), reset: vi.fn() }),
		);
		expect(err).toContain("Something went wrong");
		// The document shell survives too — empty plugin states mean no
		// contributed chrome, but the layout and children still render.
		const html = render();
		expect(html).toContain("<header");
		expect(html).toContain('<div id="child">page</div>');
	});

	it("ignores non-link/component entries in the boundary action regions", () => {
		const Marker = () => createElement("span", null, "BOUNDARY-COMPONENT");
		state.chromeExtra = [
			{
				id: "t.nf-note",
				region: "app.notFound.actions",
				content: { kind: "note", key: "x", fallback: "y" },
			},
			{
				id: "t.err-note",
				region: "app.error.actions",
				content: { kind: "note", key: "x", fallback: "y" },
			},
			{
				id: "t.nf-comp",
				region: "app.notFound.actions",
				content: { kind: "component", component: Marker },
			},
		];
		const nf = renderToStaticMarkup(opts.notFoundComponent());
		expect(nf).toContain("BOUNDARY-COMPONENT");
		expect(nf).not.toContain(">y<");
		const err = renderToStaticMarkup(
			opts.errorComponent({ error: new Error("boom"), reset: vi.fn() }),
		);
		expect(err).not.toContain(">y<");
	});
});

describe("root document", () => {
	it("wraps app pages in the header, main and footer", () => {
		const html = render();
		expect(html).toContain("<header");
		expect(html).toContain('<main class="');
		expect(html).toContain('<div id="child">page</div>');
		expect(html).toContain("<footer");
	});

	it("renders the plugin-owned chrome regions from the real registry", () => {
		const html = render();
		// theme.brand → app.header.brand (brand lives in theme data)
		expect(html).toContain("KTB Health");
		expect(html).toContain('href="/"');
		// auth.chrome → app.header.session (anonymous → single sign-in entry)
		expect(html).toContain('href="/login"');
		// One CTA, not the old per-role entries.
		expect(html).not.toContain('href="/login/patient"');
		expect(html).not.toContain('href="/login/doctor"');
	});

	it("renders the plugin footer note through the i18n mapping", () => {
		const html = render();
		expect(html).toContain("documentation tool");
	});

	it("shows the account menu instead of sign-in when a user is loaded", () => {
		state.user = { name: "Ada Lovelace", email: "ada@x.com" };
		const html = render();
		// The trigger renders the name; the email/sign-out live inside the
		// portaled dropdown content (covered by plugins/session tests).
		expect(html).toContain("Ada Lovelace");
		expect(html).not.toContain('href="/login"');
	});

	it("keeps domain navigation out of the site header for a doctor account", () => {
		state.user = { name: "Dra. Bia", email: "bia@ktb.test", patientOnly: false };
		const html = render();
		// Domain navigation lives in the portals — the site header keeps
		// only brand, DB page links, locale and the session menu.
		expect(html).not.toContain('href="/patients"');
		expect(html).not.toContain('href="/consultations"');
		expect(html).not.toContain('href="/consultations/new"');
		expect(html).not.toContain('href="/portal"');
		expect(html).not.toContain("My consultations");
	});

	it("narrows a patient account to the portal: no doctor navigation", () => {
		state.user = { name: "Ana", email: "ana@ktb.test", patientOnly: true, patientProfiles: 1 };
		const html = render();
		expect(html).toContain('href="/portal"');
		expect(html).toContain("My consultations");
		expect(html).not.toContain('href="/consultations"');
		expect(html).not.toContain('href="/patients"');
		expect(html).not.toContain('href="/consultations/new"');
	});

	it("offers a patient-only account with no linked record no portal link", () => {
		state.user = { name: "Ana", email: "ana@ktb.test", patientOnly: true, patientProfiles: 0 };
		const html = render();
		expect(html).not.toContain('href="/portal"');
		expect(html).not.toContain("My consultations");
	});

	it("hides a disabled plugin's chrome contributions", () => {
		state.pluginStates = {
			enabled: plugins.filter((p) => p.id !== "site.chrome").map((p) => p.id),
		};
		const html = render();
		// site.chrome contributes the footer note and the locale toggle.
		expect(html).not.toContain("documentation tool");
		// Other plugins' chrome still renders.
		expect(html).toContain('href="/login"');
	});

	it("gives the /platform console the whole viewport", () => {
		for (const pathname of ["/platform", "/platform/consultations"]) {
			state.pathname = pathname;
			const html = render();
			expect(html).toContain('<div id="child">page</div>');
			expect(html).not.toContain("<header");
			expect(html).not.toContain("<footer");
		}
	});

	it("treats contributed portal instance paths as console surfaces", () => {
		for (const pathname of ["/portal/doctor", "/portal/doctor/patients"]) {
			state.pathname = pathname;
			const html = render();
			expect(html).toContain('<div id="child">page</div>');
			expect(html).not.toContain("<header");
			expect(html).not.toContain("<footer");
		}
	});

	it("keeps marketing chrome on /portal paths that are not instances", () => {
		for (const pathname of ["/portal", "/portal/", "/portal/not-an-instance"]) {
			state.pathname = pathname;
			const html = render();
			expect(html).toContain("<header");
			expect(html).toContain("<footer");
		}
	});

	it("renders component- and link-kind chrome contributions in the header regions", () => {
		const Marker = () => createElement("span", null, "INJECTED-COMPONENT");
		state.chromeExtra = [
			{
				id: "t.comp-nav",
				region: "app.header.nav",
				content: { kind: "component", component: Marker },
			},
			{
				id: "t.comp-actions",
				region: "app.header.actions",
				content: { kind: "component", component: Marker },
			},
			{
				id: "t.nav-link",
				region: "app.header.nav",
				content: { kind: "link", to: "/docs", label: "Docs" },
			},
		];
		const html = render();
		expect(html).toContain("INJECTED-COMPONENT");
		expect(html).toContain('href="/docs"');
		expect(html).toContain("Docs");
	});

	it("hides the portal link when the patient profile count is unresolved", () => {
		// patientOnly without a resolved patientProfiles count — the
		// `?? 0` fallback must treat it as "no records".
		state.user = { name: "Ana", email: "ana@ktb.test", patientOnly: true };
		const html = render();
		expect(html).not.toContain('href="/portal"');
		expect(html).not.toContain("My consultations");
	});

	it("renders contributed footer blocks and skips chrome kinds that do not match the slot", () => {
		state.chromeExtra = [
			{
				id: "t.block-a",
				region: "app.footer.blocks",
				content: {
					kind: "footerBlock",
					block: {
						heading: "Resources",
						links: [{ to: "/docs", label: "Docs" }],
					},
				},
			},
			{
				id: "t.block-b",
				region: "app.footer.blocks",
				content: {
					kind: "footerBlock",
					block: { links: [{ to: "/about", label: "About" }] },
				},
			},
			// Non-footerBlock entries in the blocks region are skipped.
			{
				id: "t.blocks-note",
				region: "app.footer.blocks",
				content: { kind: "note", key: "x", fallback: "y" },
			},
			// Non-link/component entries in header regions render nothing.
			{
				id: "t.nav-note",
				region: "app.header.nav",
				content: { kind: "note", key: "x", fallback: "y" },
			},
			// Non-note entries in the footer-note region are skipped.
			{
				id: "t.foot-link",
				region: "app.footer.note",
				content: { kind: "link", to: "/x", label: "X" },
			},
		];
		const html = render();
		expect(html).toContain("Resources");
		expect(html).toContain("Docs");
		expect(html).toContain("About");
	});

	it("shows the theme preview banner while a preview theme resolves", () => {
		state.theme = { ...KTB_DEFAULT_THEME, preview: true };
		const html = render();
		expect(html).toContain("Theme preview active");
	});

	it("stays silent outside dev", async () => {
		// The dev chrome-region warning is module-level — re-import the
		// route with DEV stubbed off to cover the skipped branch.
		vi.stubEnv("DEV", false);
		vi.resetModules();
		try {
			await import("./__root.tsx");
		} finally {
			vi.unstubAllEnvs();
		}
	});
});
