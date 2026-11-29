// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { createElement, type ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	loaderData: {
		current: undefined as
			| { locale: string; emailEnabled: boolean; secretaryLoginEnabled: boolean }
			| undefined,
	},
	pageProps: { current: undefined as Record<string, unknown> | undefined },
	pluginEnabledFn: vi.fn(async (_arg: { data: string }) => true),
}));

vi.mock("@physal/framework/server-fns", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@physal/framework/server-fns")>();
	return {
		...actual,
		// The plugin route gate is inert without a registered runtime; the
		// fake keeps the options object and a controllable useLoaderData.
		createPluginFileRoute: () => (path: string) => (opts: Record<string, unknown>) => ({
			path,
			options: opts,
			useLoaderData: () => mocks.loaderData.current,
		}),
		pluginEnabledFn: mocks.pluginEnabledFn,
	};
});
vi.mock("@tanstack/react-router", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@tanstack/react-router")>();
	return {
		...actual,
		getRouteApi: () => ({ useLoaderData: () => ({ i18n: undefined }) }),
	};
});
vi.mock("@physal/framework/auth-plugin/fns", () => ({
	localeFn: vi.fn(async () => "pt-BR"),
	emailEnabledFn: vi.fn(async () => true),
}));
vi.mock("../views/LoginPage.tsx", () => ({
	LoginPage: (props: Record<string, unknown>) => {
		mocks.pageProps.current = props;
		return createElement("div");
	},
}));

import { Route } from "./login.tsx";

type LoaderData = { locale: string; emailEnabled: boolean; secretaryLoginEnabled: boolean };
type Opts = {
	loader: () => Promise<LoaderData>;
	head: (ctx: { loaderData?: LoaderData }) => { meta: { title: string }[] };
	component: () => ReactElement;
};
const opts = (Route as unknown as { options: Opts }).options;

afterEach(() => {
	cleanup();
	vi.clearAllMocks();
	mocks.pluginEnabledFn.mockResolvedValue(true);
});

describe("/login route", () => {
	it("loads the active locale and email capability", async () => {
		await expect(opts.loader()).resolves.toEqual({
			locale: "pt-BR",
			emailEnabled: true,
			secretaryLoginEnabled: true,
		});
		expect(mocks.pluginEnabledFn).toHaveBeenCalledWith({
			data: "secretaries.routes",
		});
		expect(mocks.pluginEnabledFn).toHaveBeenCalledWith({ data: "doctors.routes" });
		expect(mocks.pluginEnabledFn).toHaveBeenCalledWith({ data: "clinician.portal" });
	});

	it("marks the secretary flow unavailable when any of its packages is off", async () => {
		mocks.pluginEnabledFn.mockImplementation(
			async ({ data }: { data: string }) => data !== "secretaries.routes",
		);
		await expect(opts.loader()).resolves.toEqual({
			locale: "pt-BR",
			emailEnabled: true,
			secretaryLoginEnabled: false,
		});
	});

	it("sets the localized document title from loader data", () => {
		expect(
			opts.head({
				loaderData: { locale: "pt-BR", emailEnabled: true, secretaryLoginEnabled: true },
			}).meta[0]!.title,
		).toBe("Entrar | KTB Health");
		expect(
			opts.head({
				loaderData: { locale: "es", emailEnabled: true, secretaryLoginEnabled: true },
			}).meta[0]!.title,
		).toBe("Iniciar sesión | KTB Health");
		// Missing loader data falls back to the base locale.
		expect(opts.head({}).meta[0]!.title).toBe("Sign in | KTB Health");
	});

	it("renders LoginPage with the loader data", () => {
		mocks.loaderData.current = { locale: "es", emailEnabled: false, secretaryLoginEnabled: false };
		render(createElement(opts.component));
		expect(mocks.pageProps.current).toEqual({
			locale: "es",
			emailEnabled: false,
			secretaryLoginEnabled: false,
		});
	});

	it("falls back to English without email when the loader data is missing", () => {
		mocks.loaderData.current = undefined;
		render(createElement(opts.component));
		expect(mocks.pageProps.current).toEqual({
			locale: "en",
			emailEnabled: false,
			secretaryLoginEnabled: true,
		});
	});
});
