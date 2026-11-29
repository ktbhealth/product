// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fns = vi.hoisted(() => ({
	getThemeFn: vi.fn(),
	listThemeAssetsFn: vi.fn(),
	listThemeFontSourcesFn: vi.fn(),
	publishThemeFn: vi.fn(),
	setThemePreviewFn: vi.fn(),
	deleteThemeFn: vi.fn(),
	invalidate: vi.fn(),
	fetchMock: vi.fn(),
	search: { current: { id: "7" } as Record<string, unknown> },
}));

vi.mock("../fns.ts", () => ({
	getThemeFn: fns.getThemeFn,
	listThemeAssetsFn: fns.listThemeAssetsFn,
	listThemeFontSourcesFn: fns.listThemeFontSourcesFn,
	publishThemeFn: fns.publishThemeFn,
	setThemePreviewFn: fns.setThemePreviewFn,
	deleteThemeFn: fns.deleteThemeFn,
}));

vi.mock("@tanstack/react-router", () => ({
	useRouter: () => ({ invalidate: fns.invalidate }),
	useSearch: () => fns.search.current,
}));

import type { PanelPageContext } from "@ktb/kernel";

import type {
	ResolvedTheme,
	ThemeAssetSummary,
	ThemeFontConfig,
	ThemeFontSourceOption,
	ThemeSummary,
} from "../types.ts";
import { ThemeEditorPage } from "./ThemeEditorPage.tsx";

const ctx = {
	plugins: [],
	locale: "en",
} as unknown as PanelPageContext;

const theme = (over: Partial<ResolvedTheme> = {}): ResolvedTheme => ({
	id: 7,
	scope: "tenant",
	scopeId: "acme",
	appName: "Acme Health",
	seeds: {},
	tokens: { light: {}, dark: {} },
	styleCss: "",
	fonts: null,
	fontLinks: [],
	fontFaceCss: "",
	brand: null,
	...over,
});

const summary = (over: Partial<ThemeSummary> = {}): ThemeSummary => ({
	id: 7,
	scope: "tenant",
	scopeId: "acme",
	appName: "Acme Health",
	enabled: true,
	isMain: false,
	version: 3,
	...over,
});

const ASSETS: ThemeAssetSummary[] = [
	{
		id: 1,
		themeId: 7,
		kind: "logo-light",
		status: "ready",
		r2Key: "k/logo.png",
		variants: { dominantColor: "#aabbcc" },
		createdAt: "2025-01-01T00:00:00Z",
	},
	{
		id: 2,
		themeId: 7,
		kind: "favicon",
		status: "failed",
		r2Key: null,
		variants: { error: "boom", dominantColor: 5 },
		createdAt: "2025-01-01T00:00:00Z",
	},
	{
		id: 3,
		themeId: 7,
		kind: "font",
		status: "pending",
		r2Key: null,
		variants: null,
		createdAt: "2025-01-01T00:00:00Z",
	},
	{
		id: 4,
		themeId: 7,
		kind: "wordmark",
		status: "processing",
		r2Key: null,
		variants: "nope",
		createdAt: "2025-01-01T00:00:00Z",
	},
];

const deferred = <T,>() => {
	let resolve!: (value: T) => void;
	let reject!: (error: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
};

const tick = () => new Promise<void>((resolve) => setTimeout(resolve));

const renderEditor = () => render(<ThemeEditorPage ctx={ctx} />);

const loaded = async () => {
	await screen.findByRole("heading", { name: /^Theme:/ });
};

beforeEach(() => {
	fns.getThemeFn.mockReset().mockResolvedValue(theme());
	fns.listThemeAssetsFn.mockReset().mockResolvedValue(ASSETS);
	fns.listThemeFontSourcesFn.mockReset().mockResolvedValue([]);
	fns.publishThemeFn.mockReset().mockResolvedValue(summary());
	fns.setThemePreviewFn.mockReset().mockResolvedValue({ ok: true });
	fns.deleteThemeFn.mockReset().mockResolvedValue({ ok: true });
	fns.invalidate.mockReset().mockResolvedValue(undefined);
	fns.fetchMock.mockReset().mockResolvedValue(new Response("", { status: 200 }));
	fns.search.current = { id: "7" };
	vi.stubGlobal("fetch", fns.fetchMock);
	sessionStorage.clear();
});

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

describe("ThemeEditorPage — load states", () => {
	it("renders the not-found state for a missing or invalid id", async () => {
		fns.search.current = {};
		renderEditor();
		expect(await screen.findByText(/Theme not found/)).toBeTruthy();
		expect(fns.getThemeFn).not.toHaveBeenCalled();

		cleanup();
		fns.search.current = { id: "abc" };
		renderEditor();
		expect(await screen.findByText(/Theme not found/)).toBeTruthy();
		expect(fns.getThemeFn).not.toHaveBeenCalled();
	});

	it("renders not-found when the theme does not resolve", async () => {
		fns.getThemeFn.mockResolvedValue(null);
		renderEditor();
		expect(await screen.findByText(/Theme not found/)).toBeTruthy();
	});

	it("renders not-found when the load fails", async () => {
		fns.getThemeFn.mockRejectedValue(new Error("boom"));
		renderEditor();
		expect(await screen.findByText(/Theme not found/)).toBeTruthy();
	});

	it("shows a loading state while the theme resolves", () => {
		fns.getThemeFn.mockReturnValue(new Promise(() => {}));
		renderEditor();
		expect(screen.getByText(/Theme/)).toBeTruthy();
	});

	it("loads the theme and its assets into the editor", async () => {
		renderEditor();
		await loaded();
		expect(fns.getThemeFn).toHaveBeenCalledWith({ data: { id: 7 } });
		expect(fns.listThemeAssetsFn).toHaveBeenCalledWith({ data: { themeId: 7 } });
		expect(screen.getByRole("heading", { name: "Theme: Acme Health" })).toBeTruthy();
		expect(screen.getByText(/Tenant · #7/)).toBeTruthy();
	});

	it("ignores a late load resolution after unmount", async () => {
		const d = deferred<ResolvedTheme | null>();
		fns.getThemeFn.mockReturnValue(d.promise);
		const { unmount } = renderEditor();
		unmount();
		d.resolve(theme());
		await tick();
	});

	it("ignores a late load failure after unmount", async () => {
		const d = deferred<ResolvedTheme | null>();
		fns.getThemeFn.mockReturnValue(d.promise);
		const { unmount } = renderEditor();
		unmount();
		d.reject(new Error("boom"));
		await tick();
	});
});

describe("ThemeEditorPage — header actions", () => {
	it("publishes the theme, flags dirty and invalidates", async () => {
		const user = userEvent.setup();
		renderEditor();
		await loaded();
		await user.click(screen.getByRole("button", { name: "Publish theme" }));
		await waitFor(() => expect(fns.publishThemeFn).toHaveBeenCalled());
		expect(fns.publishThemeFn).toHaveBeenCalledWith({
			data: expect.objectContaining({
				id: 7,
				scope: "tenant",
				scopeId: "acme",
				appName: "Acme Health",
				fonts: null,
			}),
		});
		expect(await screen.findByText("Theme published")).toBeTruthy();
		expect(fns.invalidate).toHaveBeenCalled();
		expect(screen.getByText("Unsaved changes")).toBeTruthy();
	});

	it("surfaces a notice when publish fails", async () => {
		fns.publishThemeFn.mockRejectedValue(new Error("nope"));
		const user = userEvent.setup();
		renderEditor();
		await loaded();
		await user.click(screen.getByRole("button", { name: "Publish theme" }));
		expect(await screen.findByText("Publish failed")).toBeTruthy();
	});

	it("ignores a second publish while saving", async () => {
		const d = deferred<ThemeSummary>();
		fns.publishThemeFn.mockReturnValue(d.promise);
		renderEditor();
		await loaded();
		const publishButton = screen.getByRole("button", { name: "Publish theme" });
		fireEvent.click(publishButton);
		expect(await screen.findByText("Publishing…")).toBeTruthy();
		// The button is disabled while saving; a raw dispatch still reaches
		// the handler, which must bail out on the saving guard.
		fireEvent.click(publishButton);
		expect(fns.publishThemeFn).toHaveBeenCalledTimes(1);
		d.resolve(summary());
		await screen.findByText("Theme published");
	});

	it("toggles the preview on and shows the busy state", async () => {
		const user = userEvent.setup();
		renderEditor();
		await loaded();
		await user.click(screen.getByRole("button", { name: "Preview" }));
		await waitFor(() =>
			expect(fns.setThemePreviewFn).toHaveBeenCalledWith({ data: { themeId: 7 } }),
		);
		expect(await screen.findByText("Previewing…")).toBeTruthy();
		expect(screen.getAllByText("Preview").length).toBeGreaterThan(0);
	});

	it("clears the preview when the theme is already previewing", async () => {
		fns.getThemeFn.mockResolvedValue(theme({ preview: true }));
		const user = userEvent.setup();
		renderEditor();
		await loaded();
		await user.click(screen.getByRole("button", { name: "Preview" }));
		await waitFor(() =>
			expect(fns.setThemePreviewFn).toHaveBeenCalledWith({ data: { themeId: null } }),
		);
	});

	it("surfaces a notice and resets busy when preview fails", async () => {
		fns.setThemePreviewFn.mockResolvedValue({ ok: false });
		const user = userEvent.setup();
		renderEditor();
		await loaded();
		await user.click(screen.getByRole("button", { name: "Preview" }));
		expect(await screen.findByText("Publish failed")).toBeTruthy();
		expect(screen.getByRole("button", { name: "Preview" })).toBeTruthy();
	});

	it("ignores a second preview while busy", async () => {
		const d = deferred<{ ok: boolean }>();
		fns.setThemePreviewFn.mockReturnValue(d.promise);
		renderEditor();
		await loaded();
		const previewButton = screen.getByRole("button", { name: "Preview" });
		fireEvent.click(previewButton);
		expect(await screen.findByText("Previewing…")).toBeTruthy();
		// Disabled while busy — the handler still bails on the busy guard.
		fireEvent.click(previewButton);
		expect(fns.setThemePreviewFn).toHaveBeenCalledTimes(1);
		d.resolve({ ok: true });
		await tick();
	});
});

describe("ThemeEditorPage — general settings", () => {
	it("edits scope, scope id and app name, then publishes", async () => {
		const user = userEvent.setup();
		renderEditor();
		await loaded();
		const scopeId = screen.getByLabelText("Scope id") as HTMLInputElement;
		await user.clear(scopeId);
		await user.type(scopeId, " acme-2 ");
		const appName = screen.getByLabelText("App name") as HTMLInputElement;
		await user.clear(appName);
		expect(screen.getByText("Unsaved changes")).toBeTruthy();
		await user.click(screen.getByRole("combobox", { name: "Scope" }));
		await user.click(await screen.findByRole("option", { name: "Platform default" }));
		expect(scopeId.disabled).toBe(true);
		await user.click(screen.getByRole("button", { name: "Publish theme" }));
		await waitFor(() =>
			expect(fns.publishThemeFn).toHaveBeenCalledWith({
				data: expect.objectContaining({ scope: "platform", scopeId: "", appName: null }),
			}),
		);
	});

	it("falls back to the scope id and theme id in the heading", async () => {
		fns.getThemeFn.mockResolvedValue(theme({ appName: null }));
		const { unmount } = renderEditor();
		expect(await screen.findByRole("heading", { name: "Theme: acme" })).toBeTruthy();
		unmount();

		fns.getThemeFn.mockResolvedValue(theme({ appName: null, scopeId: "" }));
		renderEditor();
		expect(await screen.findByRole("heading", { name: "Theme: #7" })).toBeTruthy();
	});

	it("falls back to the brand app name when appName is null", async () => {
		fns.getThemeFn.mockResolvedValue(theme({ appName: null, brand: { appName: "Brand App" } }));
		renderEditor();
		expect(await screen.findByRole("heading", { name: "Theme: Brand App" })).toBeTruthy();
	});
});

describe("ThemeEditorPage — colors section", () => {
	it("edits light and dark seeds plus the radius, then publishes them", async () => {
		const user = userEvent.setup();
		renderEditor();
		await loaded();
		await user.click(screen.getByRole("tab", { name: "Colors" }));

		const pickers = screen.getAllByRole("button", { name: "oklch(…) / #rrggbb" });
		expect(pickers).toHaveLength(12);
		await user.click(pickers[0]!);
		fireEvent.change(await screen.findByLabelText("Color value"), {
			target: { value: "#ff0000" },
		});
		await user.keyboard("{Escape}");

		const darkPickers = screen.getAllByRole("button", { name: "oklch(…) / #rrggbb" });
		await user.click(darkPickers[5]!);
		fireEvent.change(await screen.findByLabelText("Color value"), {
			target: { value: "#224466" },
		});
		await user.keyboard("{Escape}");

		const radiusInputs = screen.getAllByPlaceholderText("0.45rem");
		await user.type(radiusInputs[0]!, "0.9rem");
		await user.type(radiusInputs[1]!, "0.8rem");

		expect(screen.getByText("Unsaved changes")).toBeTruthy();

		await user.click(screen.getByRole("button", { name: "Publish theme" }));
		await waitFor(() =>
			expect(fns.publishThemeFn).toHaveBeenCalledWith({
				data: expect.objectContaining({
					seeds: expect.objectContaining({
						primary: "#ff0000",
						radius: "0.9rem",
						dark: expect.objectContaining({ primary: "#224466" }),
					}),
				}),
			}),
		);
	}, 15_000);

	it("derives dark seeds from the loaded theme", async () => {
		fns.getThemeFn.mockResolvedValue(
			theme({
				seeds: {
					primary: "#3355ff",
					secondary: "#eeeeee",
					accent: "#dddddd",
					background: "#ffffff",
					foreground: "#111111",
					destructive: "#cc0000",
					radius: "0.6rem",
					dark: { primary: "#aabbcc", background: "#101010" },
				},
			}),
		);
		renderEditor();
		await loaded();
		const user = userEvent.setup();
		await user.click(screen.getByRole("tab", { name: "Colors" }));
		expect(screen.getAllByRole("button", { name: "#3355ff" }).length).toBe(1);
		expect(screen.getAllByRole("button", { name: "#aabbcc" }).length).toBe(1);
		expect(screen.getByText("Radius — 0.6rem")).toBeTruthy();
	});
});

describe("ThemeEditorPage — typography section", () => {
	it("configures delivery, families and weights, then publishes fonts", async () => {
		fns.getThemeFn.mockResolvedValue(
			theme({
				fonts: {
					delivery: "self-host",
					families: { sans: "Inter" },
					weights: [400, 700],
				},
			}),
		);
		const user = userEvent.setup();
		renderEditor();
		await loaded();
		await user.click(screen.getByRole("tab", { name: "Typography" }));

		const weights = screen.getByLabelText(/Weights/) as HTMLInputElement;
		expect(weights.value).toBe("400, 700");

		await user.click(screen.getByRole("combobox"));
		await user.click(await screen.findByRole("option", { name: "Google Fonts link" }));
		expect(await screen.findByText(/Google Fonts sends visitor requests/)).toBeTruthy();
		await user.click(screen.getByRole("combobox"));
		await user.click(await screen.findByRole("option", { name: "Self-hosted (recommended)" }));

		const sans = screen.getByLabelText("Sans");
		await user.clear(sans);
		expect(screen.getByText("Unsaved changes")).toBeTruthy();
		await user.type(screen.getByLabelText("Mono"), "JetBrains Mono");
		fireEvent.change(weights, { target: { value: "400, abc, 50, 700" } });
		fireEvent.change(weights, { target: { value: "xyz" } });

		await user.click(screen.getByRole("button", { name: "Publish theme" }));
		await waitFor(() =>
			expect(fns.publishThemeFn).toHaveBeenCalledWith({
				data: expect.objectContaining({
					fonts: expect.objectContaining({
						delivery: "self-host",
						families: expect.objectContaining({ sans: null, mono: "JetBrains Mono" }),
					}),
				}),
			}),
		);
	}, 15_000);

	it("builds font families from scratch when the theme has none", async () => {
		// Typing a family while fonts is null exercises the `f ?? {}` /
		// `f?.x ?? default` arms of setFontDelivery and setFontFamilySlot.
		fns.getThemeFn.mockResolvedValue(theme({ fonts: null }));
		const user = userEvent.setup();
		renderEditor();
		await loaded();
		await user.click(screen.getByRole("tab", { name: "Typography" }));

		await user.type(screen.getByLabelText("Heading"), "Fraunces");
		await user.click(screen.getByRole("combobox"));
		await user.click(await screen.findByRole("option", { name: "Google Fonts link" }));
		expect(await screen.findByText(/Google Fonts sends visitor requests/)).toBeTruthy();

		await user.click(screen.getByRole("button", { name: "Publish theme" }));
		await waitFor(() =>
			expect(fns.publishThemeFn).toHaveBeenCalledWith({
				data: expect.objectContaining({
					fonts: expect.objectContaining({
						delivery: "google-fonts",
						families: expect.objectContaining({ heading: "Fraunces" }),
					}),
				}),
			}),
		);
	}, 15_000);

	it("sets the delivery while fonts is still null", async () => {
		// Changing delivery before any family exercises the `f ?? {}` arm
		// of setFontDelivery — later updates see a non-null draft.
		fns.getThemeFn.mockResolvedValue(theme({ fonts: null }));
		const user = userEvent.setup();
		renderEditor();
		await loaded();
		await user.click(screen.getByRole("tab", { name: "Typography" }));

		await user.click(screen.getByRole("combobox"));
		await user.click(await screen.findByRole("option", { name: "Google Fonts link" }));
		expect(await screen.findByText(/Google Fonts sends visitor requests/)).toBeTruthy();
	});

	it("pins stored fvar axis defaults on the font specimens", async () => {
		fns.getThemeFn.mockResolvedValue(
			theme({
				fonts: {
					delivery: "self-host",
					families: { sans: "Var Sans" },
					assets: {
						"Var Sans": {
							faces: [
								{
									url: "/v.woff2",
									axes: [{ tag: "slnt", min: -9, default: -2, max: 0 }],
								},
							],
						},
					},
				},
			}),
		);
		const user = userEvent.setup();
		renderEditor();
		await loaded();
		await user.click(screen.getByRole("tab", { name: "Typography" }));
		// One specimen per slot (sans, heading, mono); heading inherits
		// the sans family so it carries the same settings, mono has no
		// family and gets none.
		const specimens = (await screen.findAllByText("Aa Bb Cc 123")) as HTMLElement[];
		expect(specimens).toHaveLength(3);
		// jsdom serializes the custom property with double quotes.
		expect(specimens[0]!.style.fontVariationSettings).toBe('"slnt" -2');
		expect(specimens[1]!.style.fontVariationSettings).toBe('"slnt" -2');
		expect(specimens[2]!.style.fontVariationSettings).toBe("");
	});

	it("pins variable-font axes per slot and publishes axisSettings", async () => {
		fns.getThemeFn.mockResolvedValue(
			theme({
				fonts: {
					delivery: "self-host",
					families: { sans: "Var Sans" },
					assets: {
						"Var Sans": {
							faces: [
								{
									url: "/v.woff2",
									axes: [
										{ tag: "slnt", min: -9, default: -2, max: 0 },
										{ tag: "opsz", min: 6, default: 14, max: 72 },
									],
								},
							],
						},
					},
				},
			}),
		);
		const user = userEvent.setup();
		renderEditor();
		await loaded();
		await user.click(screen.getByRole("tab", { name: "Typography" }));

		// Per-slot pin inputs for the axes the resolved font declares
		// (heading inherits the sans family → its own inputs; mono has
		// no family → none).
		const slnt = screen.getByLabelText("Sans slnt") as HTMLInputElement;
		const opsz = screen.getByLabelText("Sans opsz") as HTMLInputElement;
		expect(slnt.placeholder).toBe("-2");
		expect(opsz.placeholder).toBe("14");
		expect(screen.getByLabelText("Heading slnt")).toBeTruthy();
		expect(screen.queryByLabelText("Mono slnt")).toBeNull();
		// Sans + heading (inherits the family) both show the caption.
		expect(screen.getAllByText("Variable axes")).toHaveLength(2);

		await user.type(slnt, "-5");
		// The live specimen picks the pin up immediately.
		const specimens = (await screen.findAllByText("Aa Bb Cc 123")) as HTMLElement[];
		expect(specimens[0]!.style.fontVariationSettings).toBe('"slnt" -5');

		// Clearing the only pin drops the slot map (and axisSettings).
		await user.clear(slnt);
		await user.type(opsz, "20");
		await user.click(screen.getByRole("button", { name: "Publish theme" }));
		await waitFor(() => expect(fns.publishThemeFn).toHaveBeenCalled());
		const fonts = fns.publishThemeFn.mock.calls[0]![0].data.fonts;
		expect(fonts.axisSettings).toEqual({ sans: { opsz: 20 } });
	});

	it("shows axis inputs for managed sources with catalog axes", async () => {
		fns.listThemeFontSourcesFn.mockResolvedValue([
			{
				providerId: 9,
				providerName: "Local",
				providerKind: "local",
				family: "Brand Sans",
				weights: [],
				axes: [{ tag: "slnt", min: -9, default: -2, max: 0 }],
			},
		]);
		fns.getThemeFn.mockResolvedValue(
			theme({
				fonts: {
					// No `delivery` — stored JSON may predate the field; the
					// pin setter must default it back to self-host.
					sources: { sans: { providerId: 9, family: "Brand Sans" } },
				} as ThemeFontConfig,
			}),
		);
		const user = userEvent.setup();
		renderEditor();
		await loaded();
		await user.click(screen.getByRole("tab", { name: "Typography" }));

		const slnt = screen.getByLabelText("Sans slnt") as HTMLInputElement;
		expect(slnt.placeholder).toBe("-2");
		await user.type(slnt, "-3");
		const specimens = (await screen.findAllByText("Aa Bb Cc 123")) as HTMLElement[];
		expect(specimens[0]!.style.fontVariationSettings).toBe('"slnt" -3');

		await user.click(screen.getByRole("button", { name: "Publish theme" }));
		await waitFor(() => expect(fns.publishThemeFn).toHaveBeenCalled());
		const fonts = fns.publishThemeFn.mock.calls[0]![0].data.fonts;
		expect(fonts.axisSettings).toEqual({ sans: { slnt: -3 } });
		expect(fonts.delivery).toBe("self-host");
	});

	it("builds font weights from scratch when the theme has none", async () => {
		// Typing weights while fonts is null exercises the `f ?? {}` /
		// `f?.x ?? default` arms of setFontWeights.
		fns.getThemeFn.mockResolvedValue(theme({ fonts: null }));
		const user = userEvent.setup();
		renderEditor();
		await loaded();
		await user.click(screen.getByRole("tab", { name: "Typography" }));
		fireEvent.change(screen.getByLabelText(/Weights/), {
			target: { value: "500 600" },
		});
		await user.click(screen.getByRole("button", { name: "Publish theme" }));
		await waitFor(() =>
			expect(fns.publishThemeFn).toHaveBeenCalledWith({
				data: expect.objectContaining({
					fonts: expect.objectContaining({
						delivery: "self-host",
						weights: [500, 600],
					}),
				}),
			}),
		);
	});
});

describe("ThemeEditorPage — managed font sources", () => {
	const SOURCES: ThemeFontSourceOption[] = [
		{
			providerId: 7,
			providerName: "Google",
			providerKind: "googlefonts",
			family: "Inter",
			weights: [400, 700],
		},
		{
			providerId: 9,
			providerName: "Local",
			providerKind: "local",
			family: "Brand Sans",
			weights: [],
		},
	];

	it("hides the picker when the catalog is empty or fails to load", async () => {
		const user = userEvent.setup();
		renderEditor();
		await loaded();
		await user.click(screen.getByRole("tab", { name: "Typography" }));
		expect(screen.queryByText("Managed sources")).toBeNull();
		// Only the delivery select remains.
		expect(screen.getAllByRole("combobox")).toHaveLength(1);

		cleanup();
		fns.listThemeFontSourcesFn.mockRejectedValue(new Error("catalog down"));
		renderEditor();
		await loaded();
		await user.click(screen.getByRole("tab", { name: "Typography" }));
		expect(screen.queryByText("Managed sources")).toBeNull();
	});

	it("binds a slot to a catalog family, keeps stale sources and clears back to custom", async () => {
		fns.listThemeFontSourcesFn.mockResolvedValue(SOURCES);
		fns.getThemeFn.mockResolvedValue(
			theme({
				fonts: {
					delivery: "self-host",
					families: { sans: "Inter" },
					// `heading`'s source lost its catalog row (provider
					// disabled/removed) — it must still render as an option;
					// `mono`'s source IS cataloged and shows the provider label.
					sources: {
						heading: { providerId: 1, family: "Gone" },
						mono: { providerId: 9, family: "Brand Sans" },
					},
				},
			}),
		);
		const user = userEvent.setup();
		renderEditor();
		await loaded();
		await user.click(screen.getByRole("tab", { name: "Typography" }));

		// The stale heading source renders as its own option; cataloged
		// entries are labeled "Provider — Family".
		await user.click(screen.getByRole("combobox", { name: "Heading — Managed source" }));
		expect(await screen.findByRole("option", { name: "Gone" })).toBeTruthy();
		await user.keyboard("{Escape}");

		await user.click(screen.getByRole("combobox", { name: "Sans — Managed source" }));
		expect(await screen.findByRole("option", { name: "Local — Brand Sans" })).toBeTruthy();
		await user.click(await screen.findByRole("option", { name: "Google — Inter (400, 700)" }));
		expect(screen.getByText("Unsaved changes")).toBeTruthy();

		// The free-form family input keeps working next to the binding.
		await user.type(screen.getByLabelText("Mono"), "JetBrains Mono");

		await user.click(screen.getByRole("button", { name: "Publish theme" }));
		await waitFor(() =>
			expect(fns.publishThemeFn).toHaveBeenCalledWith({
				data: expect.objectContaining({
					fonts: expect.objectContaining({
						sources: expect.objectContaining({
							sans: { providerId: 7, family: "Inter" },
							heading: { providerId: 1, family: "Gone" },
							mono: { providerId: 9, family: "Brand Sans" },
						}),
						families: expect.objectContaining({ mono: "JetBrains Mono" }),
					}),
				}),
			}),
		);

		// Switching back to custom clears the slot's binding.
		await user.click(screen.getByRole("combobox", { name: "Sans — Managed source" }));
		await user.click(await screen.findByRole("option", { name: "Custom (free-form)" }));
		await user.click(screen.getByRole("button", { name: "Publish theme" }));
		await waitFor(() =>
			expect(fns.publishThemeFn).toHaveBeenLastCalledWith({
				data: expect.objectContaining({
					fonts: expect.objectContaining({
						sources: expect.objectContaining({ sans: null }),
					}),
				}),
			}),
		);
	}, 15_000);

	it("filters catalog families by provider, family and weights", async () => {
		fns.listThemeFontSourcesFn.mockResolvedValue(SOURCES);
		const user = userEvent.setup();
		renderEditor();
		await loaded();
		await user.click(screen.getByRole("tab", { name: "Typography" }));

		const picker = screen.getByRole("combobox", { name: "Sans — Managed source" });
		await user.click(picker);
		expect(await screen.findByRole("option", { name: "Google — Inter (400, 700)" })).toBeTruthy();
		expect(screen.getByRole("option", { name: "Local — Brand Sans" })).toBeTruthy();

		// Provider name matches — clear the selected label first so the
		// typed query replaces it instead of appending.
		await user.clear(picker);
		await user.type(picker, "local");
		expect(screen.queryByRole("option", { name: /Google — Inter/ })).toBeNull();
		expect(screen.getByRole("option", { name: "Local — Brand Sans" })).toBeTruthy();

		// Weights match too — Inter is the only family carrying 700.
		await user.clear(picker);
		await user.type(picker, "700");
		expect(screen.getByRole("option", { name: "Google — Inter (400, 700)" })).toBeTruthy();
		expect(screen.queryByRole("option", { name: "Local — Brand Sans" })).toBeNull();

		// No match surfaces the empty state.
		await user.clear(picker);
		await user.type(picker, "zzz");
		expect(await screen.findByText("No fonts match your search.")).toBeTruthy();
	});

	it("groups catalog families under provider headings, sorted by provider and family", async () => {
		fns.listThemeFontSourcesFn.mockResolvedValue([
			{
				providerId: 9,
				providerName: "Local",
				providerKind: "local",
				family: "Beta Sans",
				weights: [],
			},
			{
				providerId: 7,
				providerName: "Google",
				providerKind: "googlefonts",
				family: "Zeta",
				weights: [400],
			},
			{
				providerId: 8,
				providerName: "Google",
				providerKind: "googlefonts",
				family: "Alpha",
				weights: [],
			},
			{
				providerId: 7,
				providerName: "Google",
				providerKind: "googlefonts",
				family: "Omega",
				weights: [],
			},
		]);
		const user = userEvent.setup();
		renderEditor();
		await loaded();
		await user.click(screen.getByRole("tab", { name: "Typography" }));

		await user.click(screen.getByRole("combobox", { name: "Sans — Managed source" }));
		await screen.findByRole("option", { name: "Local — Beta Sans" });

		// One heading per provider, alphabetical; the custom group stays
		// unlabeled on top.
		const headings = [...document.querySelectorAll('[data-slot="combobox-label"]')].map(
			(el) => el.textContent,
		);
		expect(headings).toEqual(["Google", "Local"]);

		// Options follow the grouped order: custom first, then Google
		// families sorted by provider id then family, then Local.
		const options = screen
			.getAllByRole("option")
			.map((el) => el.textContent?.replace(/\s+/g, " ").trim());
		expect(options).toEqual([
			"Custom (free-form)",
			"Google — Omega",
			"Google — Zeta (400)",
			"Google — Alpha",
			"Local — Beta Sans",
		]);
	});

	it("omits provider headings when the catalog has a single provider", async () => {
		fns.listThemeFontSourcesFn.mockResolvedValue([
			{
				providerId: 7,
				providerName: "Google",
				providerKind: "googlefonts",
				family: "Roboto",
				weights: [],
			},
			{
				providerId: 7,
				providerName: "Google",
				providerKind: "googlefonts",
				family: "Inter",
				weights: [400],
			},
		]);
		const user = userEvent.setup();
		renderEditor();
		await loaded();
		await user.click(screen.getByRole("tab", { name: "Typography" }));

		await user.click(screen.getByRole("combobox", { name: "Sans — Managed source" }));
		await screen.findByRole("option", { name: "Google — Inter (400)" });
		expect(document.querySelectorAll('[data-slot="combobox-label"]')).toHaveLength(0);
		const options = screen
			.getAllByRole("option")
			.map((el) => el.textContent?.replace(/\s+/g, " ").trim());
		expect(options).toEqual(["Custom (free-form)", "Google — Inter (400)", "Google — Roboto"]);
	});

	it("filters across provider groups and hides emptied headings", async () => {
		fns.listThemeFontSourcesFn.mockResolvedValue(SOURCES);
		const user = userEvent.setup();
		renderEditor();
		await loaded();
		await user.click(screen.getByRole("tab", { name: "Typography" }));

		const picker = screen.getByRole("combobox", { name: "Sans — Managed source" });
		await user.click(picker);
		await screen.findByRole("option", { name: "Google — Inter (400, 700)" });

		// A provider-name query keeps only that group's heading.
		await user.clear(picker);
		await user.type(picker, "google");
		await waitFor(() =>
			expect(
				[...document.querySelectorAll('[data-slot="combobox-label"]')].map((el) => el.textContent),
			).toEqual(["Google"]),
		);
		expect(screen.queryByRole("option", { name: "Local — Brand Sans" })).toBeNull();
	});

	it("binds a managed source while fonts is still null", async () => {
		// Picking a source before any font config exists exercises the
		// `f ?? {}` / `f?.sources ?? {}` arms of setFontSource.
		fns.listThemeFontSourcesFn.mockResolvedValue(SOURCES);
		fns.getThemeFn.mockResolvedValue(theme({ fonts: null }));
		const user = userEvent.setup();
		renderEditor();
		await loaded();
		await user.click(screen.getByRole("tab", { name: "Typography" }));

		await user.click(screen.getByRole("combobox", { name: "Sans — Managed source" }));
		await user.click(await screen.findByRole("option", { name: "Local — Brand Sans" }));

		await user.click(screen.getByRole("button", { name: "Publish theme" }));
		await waitFor(() =>
			expect(fns.publishThemeFn).toHaveBeenCalledWith({
				data: expect.objectContaining({
					fonts: expect.objectContaining({
						delivery: "self-host",
						sources: expect.objectContaining({
							sans: { providerId: 9, family: "Brand Sans" },
						}),
					}),
				}),
			}),
		);
	});
});

describe("ThemeEditorPage — font preview specimens", () => {
	const SOURCES: ThemeFontSourceOption[] = [
		{
			providerId: 7,
			providerName: "Google",
			providerKind: "googlefonts",
			family: "Inter",
			weights: [400, 700],
		},
		{
			providerId: 9,
			providerName: "Local",
			providerKind: "local",
			family: "Brand Sans",
			weights: [],
		},
	];

	it("renders per-slot specimens, stylesheet links and a weight switcher", async () => {
		fns.getThemeFn.mockResolvedValue(
			theme({
				fonts: {
					delivery: "google-fonts",
					families: { sans: "Inter" },
					weights: [400, 700],
				},
			}),
		);
		const user = userEvent.setup();
		renderEditor();
		await loaded();
		await user.click(screen.getByRole("tab", { name: "Typography" }));

		expect(screen.getByText("Font preview")).toBeTruthy();
		const specimens = screen.getAllByText("Aa Bb Cc 123") as HTMLElement[];
		expect(specimens).toHaveLength(3);
		expect(specimens[0]!.style.fontFamily).toContain("Inter");
		expect(specimens[0]!.style.fontWeight).toBe("400");
		// Heading inherits the sans family (fontCssVars fallback); mono
		// keeps its default monospace stack and still shows the sentence.
		expect(specimens[1]!.style.fontFamily).toContain("Inter");
		expect(specimens[2]!.style.fontFamily).toContain("monospace");
		expect(screen.getAllByText("The quick brown fox jumps over the lazy dog")).toHaveLength(3);
		// The effective family name is shown under each slot label —
		// sans and heading both resolve to Inter.
		expect(screen.getAllByText("Inter")).toHaveLength(2);

		const link = document.querySelector('link[rel="stylesheet"]');
		expect(link?.getAttribute("href")).toBe(
			"https://fonts.googleapis.com/css2?family=Inter:wght@400;700&display=swap",
		);

		// Weight switcher: picking 700 restyles only that slot's specimen.
		await user.click(screen.getByRole("button", { name: "Sans 700" }));
		expect(specimens[0]!.style.fontWeight).toBe("700");
		expect(specimens[1]!.style.fontWeight).toBe("400");
	});

	it("falls back to the first weight when the preferred one is unavailable", async () => {
		fns.getThemeFn.mockResolvedValue(
			theme({
				fonts: {
					delivery: "self-host",
					families: { sans: "Inter" },
					weights: [500, 700],
				},
			}),
		);
		const user = userEvent.setup();
		renderEditor();
		await loaded();
		await user.click(screen.getByRole("tab", { name: "Typography" }));

		const specimens = screen.getAllByText("Aa Bb Cc 123") as HTMLElement[];
		// No 400 in the list — the first configured weight is the default.
		expect(specimens[0]!.style.fontWeight).toBe("500");
		expect(screen.getByRole("button", { name: "Sans 500" })).toBeTruthy();
		expect(screen.queryByRole("button", { name: "Sans 400" })).toBeNull();

		// Selecting 700 then narrowing weights to [400] invalidates the
		// selection — the specimen falls back to the new preferred weight
		// and the single-weight slot hides the switcher.
		await user.click(screen.getByRole("button", { name: "Sans 700" }));
		expect(specimens[0]!.style.fontWeight).toBe("700");
		fireEvent.change(screen.getByLabelText(/Weights/), { target: { value: "400" } });
		expect(specimens[0]!.style.fontWeight).toBe("400");
		expect(screen.queryByRole("button", { name: "Sans 700" })).toBeNull();
	});

	it("renders specimens with inherit fonts when the theme has none", async () => {
		const user = userEvent.setup();
		renderEditor();
		await loaded();
		await user.click(screen.getByRole("tab", { name: "Typography" }));

		const specimens = screen.getAllByText("Aa Bb Cc 123") as HTMLElement[];
		expect(specimens).toHaveLength(3);
		for (const el of specimens) {
			expect(el.style.fontFamily).toBe("");
			expect(el.style.fontWeight).toBe("400");
		}
		// Default weight stack still offers the switcher.
		expect(screen.getByRole("button", { name: "Sans 500" })).toBeTruthy();
		expect(document.querySelector("style[data-font-preview]")).toBeNull();
		expect(document.querySelector('link[rel="stylesheet"]')).toBeNull();
	});

	it("previews managed sources: googlefonts links and local family names", async () => {
		fns.listThemeFontSourcesFn.mockResolvedValue(SOURCES);
		fns.getThemeFn.mockResolvedValue(
			theme({
				fonts: {
					delivery: "self-host",
					families: { sans: "Custom Sans" },
					sources: {
						sans: { providerId: 7, family: "Inter" },
						mono: { providerId: 9, family: "Brand Sans" },
					},
				},
				fontFaceCss: '@font-face{font-family:"Brand Sans";src:url("/local.woff2");}',
			}),
		);
		const user = userEvent.setup();
		renderEditor();
		await loaded();
		await user.click(screen.getByRole("tab", { name: "Typography" }));

		// Managed family names win over the free-form inputs — heading
		// inherits the managed sans family.
		expect(screen.getAllByText("Inter")).toHaveLength(2);
		expect(screen.getByText("Brand Sans")).toBeTruthy();
		const specimens = screen.getAllByText("Aa Bb Cc 123") as HTMLElement[];
		expect(specimens[0]!.style.fontFamily).toContain("Inter");
		expect(specimens[2]!.style.fontFamily).toContain("Brand Sans");
		expect(specimens[2]!.style.fontFamily).toContain("monospace");

		// googlefonts managed source emits its catalog-weight link even
		// under self-host delivery; the local source emits none.
		const links = [...document.querySelectorAll('link[rel="stylesheet"]')].map((l) =>
			l.getAttribute("href"),
		);
		expect(links).toEqual([
			"https://fonts.googleapis.com/css2?family=Inter:wght@400;700&display=swap",
		]);

		// The persisted row's resolved @font-face rules are injected.
		const style = document.querySelector("style[data-font-preview]");
		expect(style?.innerHTML).toContain("local.woff2");
	});
});

describe("ThemeEditorPage — assets section", () => {
	const fileInputs = () => document.querySelectorAll<HTMLInputElement>('input[type="file"]');

	it("lists brand references and uploaded assets", async () => {
		// appName null keeps the brand appName ref empty while the other
		// brand fields cover the set/null/undefined/"" skips.
		fns.getThemeFn.mockResolvedValue(
			theme({
				appName: null,
				brand: { logoLight: "/logo.svg", wordmark: null, favicon: "" },
			}),
		);
		const user = userEvent.setup();
		renderEditor();
		await loaded();
		await user.click(screen.getByRole("tab", { name: "Brand & assets" }));
		expect(screen.getByText("Current brand references")).toBeTruthy();
		// "/logo.svg" appears both as a brand ref and the kind's current URL.
		expect(screen.getAllByText("/logo.svg").length).toBeGreaterThan(0);
		// Asset status rows: ready / failed+error / pending / other.
		expect(screen.getByText("boom")).toBeTruthy();
		expect(screen.getAllByText("Pending").length).toBeGreaterThan(0);
		expect(screen.getByText("Failed")).toBeTruthy();
		expect(screen.getByText("Font file")).toBeTruthy();
	});

	it("shows the empty assets message and no brand refs", async () => {
		fns.getThemeFn.mockResolvedValue(theme({ appName: null, brand: null }));
		fns.listThemeAssetsFn.mockResolvedValue([]);
		const user = userEvent.setup();
		renderEditor();
		await loaded();
		await user.click(screen.getByRole("tab", { name: "Brand & assets" }));
		expect(screen.getByText("No assets uploaded yet.")).toBeTruthy();
		expect(screen.queryByText("Current brand references")).toBeNull();
	});

	it("uploads an image asset and refreshes the list", async () => {
		// The refresh reload resolves a theme without appName/brand so the
		// brand.appName fallbacks in refreshAssets are exercised.
		fns.getThemeFn
			.mockResolvedValueOnce(theme())
			.mockResolvedValue(theme({ appName: null, brand: null }));
		const user = userEvent.setup();
		renderEditor();
		await loaded();
		await user.click(screen.getByRole("tab", { name: "Brand & assets" }));
		fireEvent.change(fileInputs()[0]!, {
			target: { files: [new File(["x"], "logo.png", { type: "image/png" })] },
		});
		// Clearing the file selection falls back to null.
		fireEvent.change(fileInputs()[1]!, { target: { files: [] } });
		const uploadButtons = screen.getAllByRole("button", { name: "Upload" });
		// Disabled buttons are inert.
		fireEvent.click(uploadButtons[1]!);
		expect(fns.fetchMock).not.toHaveBeenCalled();
		await user.click(uploadButtons[0]!);
		await waitFor(() =>
			expect(fns.fetchMock).toHaveBeenCalledWith(
				"/api/theme/assets",
				expect.objectContaining({ method: "POST" }),
			),
		);
		const form = fns.fetchMock.mock.calls[0]![1].body as FormData;
		expect(form.get("kind")).toBe("logo-light");
		expect(form.get("themeId")).toBe("7");
		expect(
			await screen.findByText("Upload queued — variants are generated asynchronously."),
		).toBeTruthy();
		await waitFor(() => expect(fns.listThemeAssetsFn.mock.calls.length).toBeGreaterThanOrEqual(2));
	});

	it("surfaces a notice when an image upload fails", async () => {
		fns.fetchMock.mockResolvedValue(new Response("", { status: 500 }));
		const user = userEvent.setup();
		renderEditor();
		await loaded();
		await user.click(screen.getByRole("tab", { name: "Brand & assets" }));
		fireEvent.change(fileInputs()[0]!, {
			target: { files: [new File(["x"], "logo.png")] },
		});
		await user.click(screen.getAllByRole("button", { name: "Upload" })[0]!);
		expect(await screen.findByText("Upload failed")).toBeTruthy();
	});

	it("surfaces a notice when the post-upload refresh fails", async () => {
		fns.listThemeAssetsFn
			.mockResolvedValueOnce(ASSETS)
			.mockRejectedValue(new Error("refresh broke"));
		const user = userEvent.setup();
		renderEditor();
		await loaded();
		await user.click(screen.getByRole("tab", { name: "Brand & assets" }));
		fireEvent.change(fileInputs()[0]!, {
			target: { files: [new File(["x"], "logo.png")] },
		});
		await user.click(screen.getAllByRole("button", { name: "Upload" })[0]!);
		expect(await screen.findByText("Upload failed")).toBeTruthy();
	});

	it("tolerates the theme disappearing during refresh", async () => {
		fns.getThemeFn.mockResolvedValueOnce(theme()).mockResolvedValue(null);
		const user = userEvent.setup();
		renderEditor();
		await loaded();
		await user.click(screen.getByRole("tab", { name: "Brand & assets" }));
		fireEvent.change(fileInputs()[0]!, {
			target: { files: [new File(["x"], "logo.png")] },
		});
		await user.click(screen.getAllByRole("button", { name: "Upload" })[0]!);
		await waitFor(() => expect(fns.getThemeFn).toHaveBeenCalledTimes(2));
	});

	it("shows the upload spinner while an upload is in flight", async () => {
		const d = deferred<Response>();
		fns.fetchMock.mockReturnValue(d.promise);
		const user = userEvent.setup();
		renderEditor();
		await loaded();
		await user.click(screen.getByRole("tab", { name: "Brand & assets" }));
		fireEvent.change(fileInputs()[0]!, {
			target: { files: [new File(["x"], "logo.png")] },
		});
		fireEvent.click(screen.getAllByRole("button", { name: "Upload" })[0]!);
		await waitFor(() => expect(screen.getAllByRole("status").length).toBeGreaterThan(0));
		d.resolve(new Response("", { status: 200 }));
		await screen.findByText("Upload queued — variants are generated asynchronously.");
	});

	it("uploads a font file with family and slot metadata", async () => {
		const user = userEvent.setup();
		renderEditor();
		await loaded();
		await user.click(screen.getByRole("tab", { name: "Brand & assets" }));
		await user.type(screen.getByPlaceholderText("Font family"), "Inter");
		const combos = screen.getAllByRole("combobox");
		await user.click(combos[0]!);
		await user.click(await screen.findByRole("option", { name: "mono" }));
		fireEvent.change(fileInputs()[5]!, {
			target: { files: [new File(["x"], "Inter.woff2")] },
		});
		await user.click(screen.getByRole("button", { name: "Upload font" }));
		await waitFor(() => expect(fns.fetchMock).toHaveBeenCalled());
		const form = fns.fetchMock.mock.calls[0]![1].body as FormData;
		expect(form.get("kind")).toBe("font");
		expect(form.get("family")).toBe("Inter");
		expect(form.get("slot")).toBe("mono");
	});

	it("derives the font family from the file name when left blank", async () => {
		const user = userEvent.setup();
		renderEditor();
		await loaded();
		await user.click(screen.getByRole("tab", { name: "Brand & assets" }));
		// Disabled font upload button is inert.
		fireEvent.click(screen.getByRole("button", { name: "Upload font" }));
		expect(fns.fetchMock).not.toHaveBeenCalled();
		// Clearing the font selection falls back to null.
		fireEvent.change(fileInputs()[5]!, { target: { files: [] } });
		fireEvent.change(fileInputs()[5]!, {
			target: { files: [new File(["x"], "MyFont.woff2")] },
		});
		// A failed upload keeps the selected file.
		fns.fetchMock.mockResolvedValueOnce(new Response("", { status: 500 }));
		await user.click(screen.getByRole("button", { name: "Upload font" }));
		expect(await screen.findByText("Upload failed")).toBeTruthy();
		await user.click(screen.getByRole("button", { name: "Upload font" }));
		await waitFor(() => expect(fns.fetchMock).toHaveBeenCalledTimes(2));
		const form = fns.fetchMock.mock.calls[1]![1].body as FormData;
		expect(form.get("family")).toBe("MyFont");
		expect(form.get("slot")).toBe("sans");
	});

	it("fetches a Google font and surfaces failures", async () => {
		const user = userEvent.setup();
		renderEditor();
		await loaded();
		await user.click(screen.getByRole("tab", { name: "Brand & assets" }));
		// Disabled fetch button is inert while the family is empty.
		fireEvent.click(screen.getByRole("button", { name: "Fetch from Google Fonts" }));
		expect(fns.fetchMock).not.toHaveBeenCalled();
		await user.type(screen.getByPlaceholderText("Google Fonts family"), "Roboto");
		const combos = screen.getAllByRole("combobox");
		await user.click(combos[1]!);
		await user.click(await screen.findByRole("option", { name: "heading" }));
		await user.click(screen.getByRole("button", { name: "Fetch from Google Fonts" }));
		await waitFor(() =>
			expect(fns.fetchMock).toHaveBeenCalledWith(
				"/api/theme/fonts",
				expect.objectContaining({ method: "POST" }),
			),
		);
		const body = JSON.parse(String(fns.fetchMock.mock.calls[0]![1].body));
		expect(body).toEqual({ themeId: 7, family: "Roboto", slot: "heading" });
		expect(
			await screen.findByText("Upload queued — variants are generated asynchronously."),
		).toBeTruthy();

		fns.fetchMock.mockResolvedValueOnce(new Response("", { status: 500 }));
		await user.click(screen.getByRole("button", { name: "Fetch from Google Fonts" }));
		expect(await screen.findByText("Font fetch failed")).toBeTruthy();
	});
});

describe("ThemeEditorPage — preview tabs", () => {
	it("renders the tokens tab and toggles color schemes", async () => {
		fns.getThemeFn.mockResolvedValue(
			theme({
				fonts: {
					delivery: "self-host",
					families: { sans: "Inter", mono: "JetBrains Mono" },
				},
			}),
		);
		const user = userEvent.setup();
		renderEditor();
		await loaded();
		// Tokens tab is active by default.
		expect(screen.getByText("Contrast report")).toBeTruthy();
		expect(screen.getByText("Token reference")).toBeTruthy();
		expect(screen.getByText("Radius — 0.45rem")).toBeTruthy();
		expect(screen.getAllByText("AA pass").length).toBeGreaterThan(0);
		expect(screen.getAllByText("--background").length).toBeGreaterThan(0);
		expect(screen.getByText("Aa — Body text, buttons and inputs")).toBeTruthy();
		expect(screen.getByText("Aa — Display heading")).toBeTruthy();
		expect(screen.getByText("Aa — Code and identifiers")).toBeTruthy();

		await user.click(screen.getByRole("button", { name: "Dark" }));
		expect(screen.getByText("Dark — Colors")).toBeTruthy();
		expect(screen.getByText(/Dark custom properties/)).toBeTruthy();
		await user.click(screen.getByRole("button", { name: "Light" }));
		expect(screen.getByText("Light — Colors")).toBeTruthy();
	});

	it("renders the components gallery", async () => {
		const user = userEvent.setup();
		renderEditor();
		await loaded();
		await user.click(screen.getByRole("tab", { name: "Components" }));
		expect(screen.getByText("Buttons")).toBeTruthy();
		expect(screen.getByText("Form controls")).toBeTruthy();
		expect(screen.getByText("Feedback & data")).toBeTruthy();
		expect(screen.getByText("Surfaces")).toBeTruthy();
		expect(screen.getAllByRole("checkbox")).toHaveLength(2);
		expect(screen.getAllByRole("switch")).toHaveLength(2);
		await user.click(screen.getByRole("button", { name: "Dark" }));
		await user.click(screen.getByRole("button", { name: "Light" }));
	});

	it("renders the blocks demo", async () => {
		const user = userEvent.setup();
		renderEditor();
		await loaded();
		await user.click(screen.getByRole("tab", { name: "Blocks" }));
		expect(screen.getByText("Stats")).toBeTruthy();
		expect(screen.getByText("KTB default")).toBeTruthy();
		expect(screen.getByText("Acme brand")).toBeTruthy();
		expect((screen.getByLabelText("Display name") as HTMLInputElement).value).toBe("Acme Health");
		await user.click(screen.getByRole("button", { name: "Dark" }));
	});

	it("falls back to the stock name in the blocks demo", async () => {
		fns.getThemeFn.mockResolvedValue(theme({ appName: null }));
		const user = userEvent.setup();
		renderEditor();
		await loaded();
		await user.click(screen.getByRole("tab", { name: "Blocks" }));
		expect((screen.getByLabelText("Display name") as HTMLInputElement).value).toBe("KTB Health");
	});
});

describe("ThemeEditorPage — fresh draft discard", () => {
	it("deletes an untouched fresh draft on unmount and flags the toast", async () => {
		fns.search.current = { id: "7", fresh: "1" };
		const { unmount } = renderEditor();
		await loaded();
		unmount();
		await waitFor(() => expect(fns.deleteThemeFn).toHaveBeenCalledWith({ data: { id: 7 } }));
		await waitFor(() => expect(sessionStorage.getItem("ktb-theme-discarded")).toBe("1"));
	});

	it("swallows delete failures on unmount", async () => {
		fns.search.current = { id: "7", fresh: "1" };
		fns.deleteThemeFn.mockRejectedValue(new Error("cannot delete"));
		const { unmount } = renderEditor();
		await loaded();
		unmount();
		await waitFor(() => expect(fns.deleteThemeFn).toHaveBeenCalled());
		await tick();
		expect(sessionStorage.getItem("ktb-theme-discarded")).toBeNull();
	});

	it("keeps a touched fresh draft on unmount", async () => {
		fns.search.current = { id: "7", fresh: "1" };
		const user = userEvent.setup();
		const { unmount } = renderEditor();
		await loaded();
		await user.type(screen.getByLabelText("App name"), "x");
		unmount();
		await tick();
		expect(fns.deleteThemeFn).not.toHaveBeenCalled();
	});

	it("keeps a fresh draft whose theme never loaded", async () => {
		fns.search.current = { id: "7", fresh: "1" };
		fns.getThemeFn.mockResolvedValue(null);
		const { unmount } = renderEditor();
		await screen.findByText(/Theme not found/);
		unmount();
		await tick();
		expect(fns.deleteThemeFn).not.toHaveBeenCalled();
	});

	it("keeps a non-fresh draft on unmount", async () => {
		const { unmount } = renderEditor();
		await loaded();
		unmount();
		await tick();
		expect(fns.deleteThemeFn).not.toHaveBeenCalled();
	});

	it("keeps the draft when only the fresh flag changes", async () => {
		fns.search.current = { id: "7", fresh: "1" };
		const { unmount, rerender } = renderEditor();
		await loaded();
		fns.search.current = { id: "7", fresh: "0" };
		rerender(<ThemeEditorPage ctx={ctx} />);
		await tick();
		expect(fns.deleteThemeFn).not.toHaveBeenCalled();
		unmount();
		await tick();
	});
});
