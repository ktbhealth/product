import { describe, expect, it } from "vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";

import { Auth } from "@ktb/auth";
import { Principal } from "@ktb/authz";

import { getServerRuntime, run, runAs } from "./runtime.ts";
import {
	installServerFnRuntime,
	multipartRequest,
	reactStartMock,
	reactStartServerMock,
	resetServerFnRuntime,
	serverFnRequestHeaders,
	sessionUser,
	stubAuth,
} from "./testing.ts";

describe("multipartRequest", () => {
	it("serializes fields and a file with the declared MIME and bytes", async () => {
		const request = await multipartRequest(
			"http://x/upload",
			{ themeId: "1", kind: "favicon" },
			new File([new Uint8Array([1, 2, 3])], "x.png", { type: "text/html" }),
		);

		expect(request.headers.get("content-type")).toBe(
			"multipart/form-data; boundary=ktb-test-boundary",
		);
		const form = await request.formData();
		expect(form.get("themeId")).toBe("1");
		expect(form.get("kind")).toBe("favicon");
		const file = form.get("file") as File;
		expect(file).toBeInstanceOf(File);
		expect(file.name).toBe("x.png");
		expect(file.type).toBe("text/html");
		expect(Array.from(new Uint8Array(await file.arrayBuffer()))).toEqual([1, 2, 3]);
	});

	it("supports a custom file field and forms without a file", async () => {
		const withAudio = await multipartRequest(
			"http://x/audio",
			{},
			new File([new Uint8Array([4])], "rec.webm", { type: "audio/webm" }),
			"audio",
		);
		const audioForm = await withAudio.formData();
		expect(audioForm.get("file")).toBeNull();
		expect((audioForm.get("audio") as File).type).toBe("audio/webm");

		const fieldsOnly = await multipartRequest("http://x/fields", { a: "b" });
		const fieldsForm = await fieldsOnly.formData();
		expect(fieldsForm.get("a")).toBe("b");
		expect(fieldsForm.get("file")).toBeNull();
	});
});

describe("reactStartMock", () => {
	it("stubs the createServerFn validator/handler chain", async () => {
		const { createServerFn } = reactStartMock();

		const seen: unknown[] = [];
		const fn = createServerFn({ method: "POST" })
			.validator((input: unknown) => ({ wrapped: input }))
			.handler(async (arg) => {
				seen.push(arg?.data);
				return "ok";
			});

		await expect(fn({ data: 42 })).resolves.toBe("ok");
		expect(seen).toEqual([{ wrapped: 42 }]);
		// createServerFn options ride on the callable, like production.
		expect((fn as unknown as { method: string }).method).toBe("POST");
	});

	it("passes a bare {} arg and skips validation when no validator ran", async () => {
		const { createServerFn } = reactStartMock();

		const seen: unknown[] = [];
		const fn = createServerFn({ method: "GET" }).handler(async (arg) => {
			seen.push(arg);
			return "ok";
		});

		await expect(fn()).resolves.toBe("ok");
		expect(seen).toEqual([{}]);
		await expect(fn({ data: "raw" })).resolves.toBe("ok");
		expect(seen[1]).toEqual({ data: "raw" });
	});

	it("tolerates createServerFn called without options", async () => {
		const { createServerFn } = reactStartMock();

		const fn = createServerFn().handler(async () => "ok");
		await expect(fn()).resolves.toBe("ok");
		// No options object → nothing rides on the callable.
		expect((fn as unknown as Record<string, unknown>).method).toBeUndefined();
	});

	it("preserves sibling arg fields alongside the validated data", async () => {
		const { createServerFn } = reactStartMock();

		const seen: unknown[] = [];
		const fn = createServerFn({ method: "POST" })
			.validator((input: unknown) => ({ wrapped: input }))
			.handler(async (arg) => {
				seen.push(arg);
				return "ok";
			});

		await fn({ data: 1, context: "ctx" } as { data?: unknown });
		expect(seen).toEqual([{ data: { wrapped: 1 }, context: "ctx" }]);
	});

	it("runs the validator on undefined input when invoked without an arg", async () => {
		const { createServerFn } = reactStartMock();

		const seen: unknown[] = [];
		const fn = createServerFn({ method: "POST" })
			.validator((input: unknown) => input ?? "fallback")
			.handler(async (arg) => {
				seen.push(arg?.data);
				return "ok";
			});

		await expect(fn()).resolves.toBe("ok");
		expect(seen).toEqual(["fallback"]);
	});
});

describe("reactStartServerMock", () => {
	it("starts from an empty Headers instance", () => {
		expect(serverFnRequestHeaders.current).toBeInstanceOf(Headers);
		expect(reactStartServerMock().getRequestHeaders().get("cookie")).toBeNull();
	});

	it("returns fresh Headers copies seeded from serverFnRequestHeaders", () => {
		const { getRequestHeaders } = reactStartServerMock();

		serverFnRequestHeaders.current = new Headers({ cookie: "session=abc" });
		const first = getRequestHeaders();
		const second = getRequestHeaders();

		expect(first).not.toBe(second);
		expect(first.get("cookie")).toBe("session=abc");
		expect(second.get("cookie")).toBe("session=abc");
	});
});

describe("session fixtures", () => {
	it("sessionUser returns null for anonymous and a Session otherwise", () => {
		expect(sessionUser(null)).toBeNull();
		const session = sessionUser("doc@x.com");
		expect(session?.user).toMatchObject({ id: "id-doc@x.com", email: "doc@x.com" });
		expect(session?.sessionId).toBe("s1");
		expect(session?.expiresAt.getTime()).toBeGreaterThan(Date.now());
	});

	it("stubAuth resolves through the reader and no-ops setUserBanned", async () => {
		const auth = stubAuth(() => sessionUser("a@b.c"));
		await expect(auth.getSession(new Headers())).resolves.toMatchObject({
			user: { email: "a@b.c" },
		});
		await auth.setUserBanned("u1", true);
	});

	it("stubAuth no-ops updateUser and deleteUser", async () => {
		const auth = stubAuth(() => sessionUser("a@b.c"));
		await expect(auth.updateUser("u1", { name: "N" })).resolves.toEqual({ ok: true });
		await expect(auth.deleteUser("u1")).resolves.toBeUndefined();
	});
});

describe("installServerFnRuntime", () => {
	it("wires run/runAs with Auth and Principal plus overrides", async () => {
		const runtime = ManagedRuntime.make(Layer.empty) as unknown as ManagedRuntime.ManagedRuntime<
			unknown,
			never
		>;
		const auth = stubAuth(() => sessionUser("admin@x.com"));
		installServerFnRuntime(runtime, auth, {
			pluginEnabled: async (id) => id === "pkg.on",
			getLocale: () => "pt-BR",
		});
		try {
			const session = await run(
				Effect.gen(function* () {
					const shape = yield* Auth;
					return shape.getSession(new Headers());
				}),
			);
			expect(session?.user.email).toBe("admin@x.com");

			const principal = await runAs(
				{ id: "u7", email: "u@x.com", actorId: "act-1" },
				Effect.gen(function* () {
					return yield* Principal;
				}),
			);
			expect(principal).toEqual({ userId: "u7", email: "u@x.com", actorId: "act-1" });

			expect(getServerRuntime().getLocale()).toBe("pt-BR");
			await expect(getServerRuntime().pluginEnabled?.("pkg.on")).resolves.toBe(true);
			await expect(getServerRuntime().pluginEnabled?.("pkg.off")).resolves.toBe(false);
		} finally {
			resetServerFnRuntime();
			await runtime.dispose();
		}
	});

	it("keeps accessor overrides lazy — getters re-read on every access", async () => {
		const runtime = ManagedRuntime.make(Layer.empty) as unknown as ManagedRuntime.ManagedRuntime<
			unknown,
			never
		>;
		let flag = false;
		installServerFnRuntime(
			runtime,
			stubAuth(() => null),
			{
				get jobs() {
					return flag ? { enqueue: async () => ({}) } : undefined;
				},
			},
		);
		try {
			expect(getServerRuntime().jobs).toBeUndefined();
			flag = true;
			expect(getServerRuntime().jobs).toBeDefined();
		} finally {
			resetServerFnRuntime();
			await runtime.dispose();
		}
	});

	it("defaults getLocale to en and exposes the test transcribe model", async () => {
		const runtime = ManagedRuntime.make(Layer.empty) as unknown as ManagedRuntime.ManagedRuntime<
			unknown,
			never
		>;
		installServerFnRuntime(
			runtime,
			stubAuth(() => null),
		);
		try {
			expect(getServerRuntime().getLocale()).toBe("en");
			expect(getServerRuntime().audioTranscribeModel).toBe("test-model");
		} finally {
			resetServerFnRuntime();
			await runtime.dispose();
		}
	});

	it("resetServerFnRuntime drops the registered runtime", async () => {
		const runtime = ManagedRuntime.make(Layer.empty) as unknown as ManagedRuntime.ManagedRuntime<
			unknown,
			never
		>;
		installServerFnRuntime(
			runtime,
			stubAuth(() => null),
		);
		resetServerFnRuntime();
		expect(() => getServerRuntime()).toThrow("runtime not initialized");
		await runtime.dispose();
	});
});
