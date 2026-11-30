import { describe, expect, it, vi } from "vitest";
import * as Effect from "effect/Effect";
import * as Metric from "effect/Metric";

const hoisted = vi.hoisted(() => ({ failAls: false }));

vi.mock("#/lib/locale-context.ts", async (importOriginal) => {
	const actual = await importOriginal<typeof import("#/lib/locale-context.ts")>();
	return {
		...actual,
		localeStorage: () =>
			hoisted.failAls
				? Promise.reject(new Error("async_hooks unavailable"))
				: actual.localeStorage(),
	};
});

import { currentLocale } from "#/lib/locale-context.ts";
import { setAccessLogSink } from "@physal/framework/observability-edge";
import { serverFnRequestDuration, serverFnRequests, tagged } from "@physal/framework/observability";
import { startInstance } from "./start.ts";

type ServerFn = (options: {
	request: Request;
	pathname: string;
	context: Record<string, never>;
	next: () => unknown;
	handlerType: "router";
}) => Promise<{ response: Response }>;

async function runMiddleware(cookie?: string) {
	const options = await startInstance.getOptions();
	const server = options.requestMiddleware![0].options.server as unknown as ServerFn;
	expect(server).toBeTypeOf("function");
	let localeInsideNext: string | undefined;
	const request = new Request("http://localhost/consultations", {
		headers: cookie ? { cookie } : {},
	});
	const result = await server({
		request,
		pathname: "/consultations",
		context: {},
		handlerType: "router",
		next: () => {
			localeInsideNext = currentLocale();
			return {
				request,
				pathname: "/consultations",
				context: {},
				response: new Response("ok"),
			};
		},
	});
	return { localeInsideNext, response: result.response };
}

describe("locale request middleware", () => {
	it("resolves currentLocale() from the ktb-locale cookie during the request", async () => {
		const { localeInsideNext, response } = await runMiddleware("ktb-locale=pt-BR");
		expect(localeInsideNext).toBe("pt-BR");
		expect(response.status).toBe(200);
	});

	it("falls back to the base locale without a cookie", async () => {
		const { localeInsideNext } = await runMiddleware();
		expect(localeInsideNext).toBe("en");
	});

	it("serves the request without locale context when the ALS is unavailable", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		hoisted.failAls = true;
		try {
			const { localeInsideNext, response } = await runMiddleware("ktb-locale=pt-BR");
			expect(response.status).toBe(200);
			// Outside an ALS store currentLocale() degrades to base locale.
			expect(localeInsideNext).toBe("en");
			// A second degraded request must NOT warn again — the
			// warn-once flag keeps the log single-shot per isolate.
			const again = await runMiddleware("ktb-locale=pt-BR");
			expect(again.response.status).toBe(200);
			// The degradation is logged once (not silently) so a compat
			// regression is visible in worker logs.
			const alsWarnings = warn.mock.calls.filter((c) =>
				String(c[0]).includes("AsyncLocalStorage unavailable"),
			);
			expect(alsWarnings).toHaveLength(1);
		} finally {
			hoisted.failAls = false;
			warn.mockRestore();
		}
	});
});

describe("telemetry request middleware", () => {
	type ServerOptions = {
		request: Request;
		pathname: string;
		context: Record<string, never>;
		next: () => unknown;
		handlerType: "router" | "serverFn";
	};
	type ServerFn = (options: ServerOptions) => Promise<{ response: Response }>;

	const middleware = async () => {
		const options = await startInstance.getOptions();
		return options.requestMiddleware![1].options.server as unknown as ServerFn;
	};

	const run = async (
		request: Request,
		respond: () => unknown = () => ({
			request,
			pathname: "/x",
			context: {},
			response: new Response("ok", { status: 201 }),
		}),
		overrides: { pathname?: string; handlerType?: "router" | "serverFn" } = {},
	) => {
		const server = await middleware();
		const pathname = overrides.pathname ?? "/x";
		return server({
			request,
			pathname,
			context: {},
			handlerType: overrides.handlerType ?? "router",
			next: respond,
		});
	};

	const metricCount = <A, S>(metric: Metric.Metric<A, S>) =>
		Effect.runPromise(Metric.value(metric)).then((state) => {
			const count = (state as { count?: number | bigint }).count;
			return typeof count === "number" ? count : 0;
		});

	it("echoes inbound correlation headers and records the request", async () => {
		const request = new Request("http://localhost/x", {
			headers: {
				"x-request-id": "rid-1",
				traceparent: "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01",
			},
		});
		const result = await run(request);
		expect(result.response.status).toBe(201);
		expect(result.response.headers.get("x-request-id")).toBe("rid-1");
		expect(result.response.headers.get("x-traceparent")).toBe(
			"00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01",
		);
	});

	it("generates a request id when none is inbound", async () => {
		const result = await run(new Request("http://localhost/x"));
		const id = result.response.headers.get("x-request-id");
		expect(id).toBeTruthy();
		expect(result.response.headers.get("x-traceparent")).toBeNull();
	});

	it("unwraps SSR-style response wrappers for headers", async () => {
		const inner = new Response("ssr", { status: 200 });
		const result = await run(new Request("http://localhost/x"), () => ({
			request: new Request("http://localhost/x"),
			pathname: "/x",
			context: {},
			response: { response: inner },
		}));
		expect(inner.headers.get("x-request-id")).toBeTruthy();
		expect(result.response).toBeDefined();
	});

	it("tolerates results without a Response", async () => {
		const result = await run(new Request("http://localhost/x"), () => ({
			request: new Request("http://localhost/x"),
			pathname: "/x",
			context: {},
			response: "not-a-response",
		}));
		expect(result.response).toBe("not-a-response");
	});

	it("skips the correlation echo on 101 upgrade responses (immutable headers)", async () => {
		// The ACP bridge hands back the DO's 101 — workerd owns its
		// headers; echoing x-request-id there would kill the socket.
		// Node's Response can't be constructed at 101, so the test
		// overrides the instance getter.
		const upgrade = new Response(null, { status: 200 });
		Object.defineProperty(upgrade, "status", { value: 101 });
		const result = await run(new Request("http://localhost/x"), () => ({
			request: new Request("http://localhost/x"),
			pathname: "/x",
			context: {},
			response: upgrade,
		}));
		expect(result.response.status).toBe(101);
		expect(result.response.headers.get("x-request-id")).toBeNull();
	});

	it("swallows immutable-header failures on runtime-owned responses", async () => {
		// A subrequest passthrough (fetch/DO stub response) carries
		// immutable headers in workerd — Node can't reproduce that, so
		// the test arms Headers.set to throw the same TypeError.
		const passthrough = new Response("proxied", { status: 200 });
		vi.spyOn(passthrough.headers, "set").mockImplementation(() => {
			throw new TypeError("Can't modify immutable headers.");
		});
		const result = await run(new Request("http://localhost/x"), () => ({
			request: new Request("http://localhost/x"),
			pathname: "/x",
			context: {},
			response: passthrough,
		}));
		expect(result.response.status).toBe(200);
	});

	it("replaces malformed correlation headers with fresh values", async () => {
		const request = new Request("http://localhost/x", {
			headers: {
				"x-request-id": "bad id with spaces",
				traceparent: "not-a-traceparent",
			},
		});
		const result = await run(request);
		const echoed = result.response.headers.get("x-request-id");
		expect(echoed).toBeTruthy();
		expect(echoed).not.toBe("bad id with spaces");
		expect(result.response.headers.get("x-traceparent")).toBeNull();
	});

	it("records metrics and an access log with status 500 when next() throws", async () => {
		const info = vi.spyOn(console, "info").mockImplementation(() => {});
		const request = new Request("http://localhost/x", {
			headers: { "x-request-id": "rid-throw" },
		});
		const failure = new Error("handler exploded");
		await expect(run(request, () => Promise.reject(failure))).rejects.toBe(failure);
		const line = info.mock.calls
			.map((c: unknown[]) => String(c[0]))
			.find((l: string) => l.includes("http.access"));
		expect(line).toBeDefined();
		expect(JSON.parse(line!)).toMatchObject({
			message: "http.access",
			status: 500,
			requestId: "rid-throw",
		});
		vi.restoreAllMocks();
	});

	it("emits an http.access record with request context", async () => {
		const info = vi.spyOn(console, "info").mockImplementation(() => {});
		const request = new Request("http://localhost/x", {
			headers: {
				"x-request-id": "rid-9",
				traceparent: "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01",
			},
		});
		await run(request);
		const line = info.mock.calls
			.map((c: unknown[]) => String(c[0]))
			.find((l: string) => l.includes("http.access"));
		expect(line).toBeDefined();
		expect(JSON.parse(line!)).toMatchObject({
			message: "http.access",
			method: "GET",
			path: "/x",
			status: 201,
			handlerType: "router",
			requestId: "rid-9",
			traceId: "0af7651916cd43dd8448eb211c80319c",
		});
		vi.restoreAllMocks();
	});

	it("records per-server-fn request count and duration", async () => {
		const request = new Request("http://localhost/_serverFn/fn-lat-1", { method: "POST" });
		const result = await run(request, undefined, {
			pathname: "/_serverFn/fn-lat-1",
			handlerType: "serverFn",
		});
		expect(result.response.status).toBe(201);
		await expect(
			metricCount(tagged(serverFnRequests, { fn: "fn-lat-1", status: "201" })),
		).resolves.toBe(1);
		await expect(metricCount(tagged(serverFnRequestDuration, { fn: "fn-lat-1" }))).resolves.toBe(1);
	});

	it("tags the server-fn counter with status 500 when next() throws", async () => {
		const request = new Request("http://localhost/_serverFn/fn-lat-2", { method: "POST" });
		await expect(
			run(request, () => Promise.reject(new Error("fn exploded")), {
				pathname: "/_serverFn/fn-lat-2",
				handlerType: "serverFn",
			}),
		).rejects.toThrow("fn exploded");
		await expect(
			metricCount(tagged(serverFnRequests, { fn: "fn-lat-2", status: "500" })),
		).resolves.toBe(1);
		await expect(metricCount(tagged(serverFnRequestDuration, { fn: "fn-lat-2" }))).resolves.toBe(1);
	});

	it("does not emit per-fn metrics for router requests or unparseable fn paths", async () => {
		// handlerType "router" wins even on a server-fn-looking path.
		await run(new Request("http://localhost/_serverFn/fn-lat-3"), undefined, {
			pathname: "/_serverFn/fn-lat-3",
			handlerType: "router",
		});
		// A serverFn request whose path carries no id still skips the fn series.
		await run(new Request("http://localhost/_serverFn/"), undefined, {
			pathname: "/_serverFn/",
			handlerType: "serverFn",
		});
		// A serverFn request resolving to no Response emits the fn series
		// without a status label (same convention as httpRequests).
		await run(
			new Request("http://localhost/_serverFn/fn-lat-4"),
			() => ({
				request: new Request("http://localhost/_serverFn/fn-lat-4"),
				pathname: "/_serverFn/fn-lat-4",
				context: {},
				response: "not-a-response",
			}),
			{ pathname: "/_serverFn/fn-lat-4", handlerType: "serverFn" },
		);
		await expect(
			metricCount(tagged(serverFnRequests, { fn: "fn-lat-3", status: "201" })),
		).resolves.toBe(0);
		await expect(metricCount(tagged(serverFnRequests, { fn: "fn-lat-4" }))).resolves.toBe(1);
	});

	it("routes the access record through the registered sink when present", async () => {
		const sink = vi.fn().mockResolvedValue(undefined);
		setAccessLogSink(sink);
		try {
			const info = vi.spyOn(console, "info").mockImplementation(() => {});
			const request = new Request("http://localhost/x", {
				headers: { "x-request-id": "rid-sink" },
			});
			await run(request);
			expect(sink).toHaveBeenCalledTimes(1);
			expect(sink.mock.calls[0]![0]).toMatchObject({
				method: "GET",
				path: "/x",
				status: 201,
				requestId: "rid-sink",
			});
			expect(
				info.mock.calls.map((c: unknown[]) => String(c[0])).some((l) => l.includes("http.access")),
			).toBe(false);
		} finally {
			setAccessLogSink(undefined);
			vi.restoreAllMocks();
		}
	});
});
