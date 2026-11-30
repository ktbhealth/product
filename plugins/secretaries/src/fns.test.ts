import { beforeEach, describe, expect, it, vi } from "vitest";

import { reactStartMock } from "@physal/framework/server-fns/testing";

import * as Effect from "effect/Effect";

import { Forbidden } from "@physal/framework/authz";
import { Email } from "@physal/framework/email";
import { Invites } from "@physal/framework/invites";
import { Outbox } from "@physal/framework/outbox";

const mocks = vi.hoisted(() => ({
	getDoctorContext: vi.fn(),
	getLocale: vi.fn(() => "en"),
	getSessionUser: vi.fn(),
	run: vi.fn(),
	runAs: vi.fn(),
	list: vi.fn(),
	invite: vi.fn(),
	revoke: vi.fn(),
	send: vi.fn(),
	enqueue: vi.fn(),
	emailService: { current: "sender" as "sender" | "disabled" | "absent" },
	/** Whether the outbox service is bound (app-host always binds it). */
	outboxService: { current: true },
	issue: vi.fn(),
	/** Whether the invites plugin is deployed (its service resolvable). */
	inviteLinks: { current: false },
}));

// Same fake as the host's route tests: the handler runs as a plain async fn.
vi.mock("@tanstack/react-start", () => reactStartMock());
vi.mock("@tanstack/react-start/server", () => ({
	getRequestUrl: () => new URL("https://app.ktb.test/secretaries"),
}));
vi.mock("@physal/framework/server-fns", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@physal/framework/server-fns")>();
	return {
		...actual,
		getDoctorContext: mocks.getDoctorContext,
		getLocale: mocks.getLocale,
		getSessionUser: mocks.getSessionUser,
		run: mocks.run,
		runAs: mocks.runAs,
		forbiddenTo: actual.forbiddenTo,
		...actual.serverFnHandlerMocks(),
	};
});

import { InviteRejected, Secretaries } from "./index.ts";
import {
	emailEnabledFn,
	inviteSecretaryFn,
	listSecretariesFn,
	localeFn,
	revokeSecretaryFn,
	sessionUserFn,
} from "./fns.ts";

const user = { id: "doc", email: "doc@ktb.test", name: "Ana" };
const row = {
	id: 3,
	doctorId: 1,
	userId: null,
	email: "sec@ktb.test",
	role: "secretary",
	status: "invited",
};
const context = {
	user,
	profiles: [
		{
			doctorId: 1,
			userId: "doc",
			email: "doc@ktb.test",
			displayName: "Dra. Ana",
			role: "owner",
		},
	],
	active: null,
};

beforeEach(() => {
	vi.clearAllMocks();
	mocks.getLocale.mockReturnValue("en");
	mocks.emailService.current = "sender";
	mocks.outboxService.current = true;
	mocks.inviteLinks.current = false;
	mocks.send.mockResolvedValue(undefined);
	// Default: the outbox path "delivers" through the send spy so the
	// message-content assertions read the same as the old inline send.
	mocks.enqueue.mockImplementation(async (write: { payload: unknown }) => {
		await mocks.send(write.payload);
		return { id: "ob1" };
	});
	const service = {
		list: mocks.list,
		invite: mocks.invite,
		revoke: mocks.revoke,
	};
	mocks.runAs.mockImplementation(
		(_user: unknown, effect: Effect.Effect<unknown, never, Secretaries>) =>
			Effect.runPromise(effect.pipe(Effect.provideService(Secretaries, service))),
	);
	// `run` resolves the optional Email, Outbox and Invites services like
	// the app runtime would.
	mocks.run.mockImplementation((effect: Effect.Effect<unknown, never, Email | Invites>) => {
		const withEmail =
			mocks.emailService.current === "absent"
				? effect
				: effect.pipe(
						Effect.provideService(
							Email,
							mocks.emailService.current === "sender" ? { send: mocks.send } : null,
						),
					);
		const withOutbox = mocks.outboxService.current
			? withEmail.pipe(
					Effect.provideService(Outbox, {
						enqueue: mocks.enqueue,
						drain: vi.fn(),
					} as never),
				)
			: withEmail;
		return Effect.runPromise(
			(mocks.inviteLinks.current
				? withOutbox.pipe(
						Effect.provideService(Invites, {
							issue: mocks.issue,
							preview: vi.fn(),
							accept: vi.fn(),
						}),
					)
				: withOutbox) as Effect.Effect<unknown>,
		);
	});
});

describe("session and locale fns", () => {
	it("return the session user and the active locale", async () => {
		mocks.getSessionUser.mockResolvedValue(user);
		await expect(sessionUserFn()).resolves.toBe(user);
		mocks.getLocale.mockReturnValue("pt-BR");
		await expect(localeFn()).resolves.toBe("pt-BR");
	});
});

describe("emailEnabledFn", () => {
	it.each([
		["sender", true],
		["disabled", false],
		["absent", false],
	] as const)("email %s resolves %s", async (mode, expected) => {
		mocks.emailService.current = mode;
		await expect(emailEnabledFn()).resolves.toBe(expected);
	});
});

describe("listSecretariesFn", () => {
	it("is null for anonymous visitors", async () => {
		mocks.getSessionUser.mockResolvedValue(null);
		await expect(listSecretariesFn()).resolves.toBeNull();
		expect(mocks.runAs).not.toHaveBeenCalled();
	});

	it("lists the session doctor's secretaries as plain items", async () => {
		mocks.getSessionUser.mockResolvedValue(user);
		mocks.list.mockReturnValue(Effect.succeed([row]));
		await expect(listSecretariesFn()).resolves.toEqual([
			{ id: 3, email: "sec@ktb.test", status: "invited" },
		]);
		expect(mocks.runAs.mock.calls[0]![0]).toBe(user);
	});

	it("is null for an account with no doctor profile of its own", async () => {
		mocks.getSessionUser.mockResolvedValue(user);
		mocks.list.mockReturnValue(Effect.fail(new Forbidden({ path: "secretary.read" })));
		await expect(listSecretariesFn()).resolves.toBeNull();
	});
});

describe("inviteSecretaryFn", () => {
	const invite = (email = "sec@ktb.test") => inviteSecretaryFn({ data: { email } });

	it("invites and emails the invitee in the doctor's name and locale", async () => {
		mocks.getDoctorContext.mockResolvedValue(context);
		mocks.getLocale.mockReturnValue("pt-BR");
		mocks.invite.mockReturnValue(Effect.succeed(row));
		await expect(invite()).resolves.toEqual({
			ok: true,
			secretary: { id: 3, email: "sec@ktb.test", status: "invited" },
		});
		expect(mocks.invite).toHaveBeenCalledWith("sec@ktb.test");
		const sent = mocks.send.mock.calls[0]![0] as {
			to: string;
			subject: string;
			text: string;
		};
		expect(sent.to).toBe("sec@ktb.test");
		expect(sent.subject).toBe("Dra. Ana convidou você para o KTB Health");
		expect(sent.text).toContain("https://app.ktb.test/login/secretary");
	});

	it("sends someone with no account a single-use accept link", async () => {
		mocks.inviteLinks.current = true;
		mocks.issue.mockReturnValue(Effect.succeed("tok-123"));
		mocks.getDoctorContext.mockResolvedValue(context);
		mocks.invite.mockReturnValue(Effect.succeed(row));
		await invite();
		expect(mocks.issue).toHaveBeenCalledWith({
			email: "sec@ktb.test",
			kind: "secretary",
			inviterName: "Dra. Ana",
		});
		const { text } = mocks.send.mock.calls[0]![0] as { text: string };
		expect(text.split("\n")).toContain("https://app.ktb.test/invite#tok-123");
		expect(text).toContain("choose your password");
		expect(text).not.toContain("/login/secretary");
	});

	it("points an address that already has an account at the staff sign-in", async () => {
		mocks.inviteLinks.current = true;
		mocks.issue.mockReturnValue(Effect.succeed(null));
		mocks.getDoctorContext.mockResolvedValue(context);
		mocks.invite.mockReturnValue(Effect.succeed(row));
		await invite();
		const { text } = mocks.send.mock.calls[0]![0] as { text: string };
		expect(text.split("\n")).toContain("https://app.ktb.test/login/secretary");
		expect(text).toContain("Sign in with this email address");
	});

	it("issues no accept link when no email can go out", async () => {
		mocks.inviteLinks.current = true;
		mocks.emailService.current = "disabled";
		mocks.getDoctorContext.mockResolvedValue(context);
		mocks.invite.mockReturnValue(Effect.succeed(row));
		await invite();
		expect(mocks.issue).not.toHaveBeenCalled();
	});

	it("names the doctor by email when they have no profile entry", async () => {
		mocks.getDoctorContext.mockResolvedValue({ ...context, profiles: [] });
		mocks.invite.mockReturnValue(Effect.succeed(row));
		await invite();
		expect((mocks.send.mock.calls[0]![0] as { subject: string }).subject).toBe(
			"doc@ktb.test invited you to KTB Health",
		);
	});

	it.each(["disabled", "absent"] as const)(
		"succeeds without sending when email is %s",
		async (mode) => {
			mocks.emailService.current = mode;
			mocks.getDoctorContext.mockResolvedValue(context);
			mocks.invite.mockReturnValue(Effect.succeed(row));
			await expect(invite()).resolves.toMatchObject({ ok: true });
			expect(mocks.send).not.toHaveBeenCalled();
		},
	);

	it("queues the invite email on the outbox when the service is bound", async () => {
		mocks.enqueue.mockResolvedValue({ id: "ob1" });
		mocks.getDoctorContext.mockResolvedValue(context);
		mocks.invite.mockReturnValue(Effect.succeed(row));
		await invite();
		expect(mocks.send).not.toHaveBeenCalled();
		expect(mocks.enqueue).toHaveBeenCalledWith({
			kind: "email",
			payload: expect.objectContaining({
				to: "sec@ktb.test",
				subject: expect.any(String),
				text: expect.any(String),
			}),
		});
	});

	it("sends inline when the Outbox service is unbound", async () => {
		// The invites-kit sender falls back to a direct Email send when no
		// Outbox service is bound — the delegation still reports ok.
		mocks.outboxService.current = false;
		mocks.getDoctorContext.mockResolvedValue(context);
		mocks.invite.mockReturnValue(Effect.succeed(row));
		await expect(invite()).resolves.toMatchObject({ ok: true });
		expect(mocks.enqueue).not.toHaveBeenCalled();
		expect(mocks.send).toHaveBeenCalledTimes(1);
		expect(mocks.send.mock.calls[0]![0]).toMatchObject({ to: "sec@ktb.test" });
	});

	it("sends nothing when no email sender is bound", async () => {
		// No Outbox service and no Email sender — there is nowhere the
		// message can go, but the invite itself still lands.
		mocks.outboxService.current = false;
		mocks.emailService.current = "disabled";
		mocks.getDoctorContext.mockResolvedValue(context);
		mocks.invite.mockReturnValue(Effect.succeed(row));
		await expect(invite()).resolves.toMatchObject({ ok: true });
		expect(mocks.send).not.toHaveBeenCalled();
		expect(mocks.enqueue).not.toHaveBeenCalled();
	});

	it("still succeeds when the outbox write fails", async () => {
		const errors = vi.spyOn(console, "error").mockImplementation(() => {});
		mocks.outboxService.current = true;
		mocks.enqueue.mockRejectedValue(new Error("db down"));
		mocks.getDoctorContext.mockResolvedValue(context);
		mocks.invite.mockReturnValue(Effect.succeed(row));
		await expect(invite()).resolves.toMatchObject({ ok: true });
		expect(errors).toHaveBeenCalledWith("secretary invite email failed", expect.any(Error));
		errors.mockRestore();
	});

	it("still succeeds when the email delivery fails", async () => {
		const errors = vi.spyOn(console, "error").mockImplementation(() => {});
		mocks.getDoctorContext.mockResolvedValue(context);
		mocks.invite.mockReturnValue(Effect.succeed(row));
		mocks.send.mockRejectedValue(new Error("bounced"));
		await expect(invite()).resolves.toMatchObject({ ok: true });
		expect(errors).toHaveBeenCalledWith("secretary invite email failed", expect.any(Error));
		errors.mockRestore();
	});

	it("returns the rejection code and sends nothing", async () => {
		mocks.getDoctorContext.mockResolvedValue(context);
		mocks.invite.mockReturnValue(Effect.fail(new InviteRejected({ code: "self" })));
		await expect(invite("doc@ktb.test")).resolves.toEqual({
			ok: false,
			error: "self",
		});
		expect(mocks.send).not.toHaveBeenCalled();
	});

	it("fails generically for non-doctors and anonymous callers", async () => {
		mocks.getDoctorContext.mockResolvedValue(context);
		mocks.invite.mockReturnValue(Effect.fail(new Forbidden({ path: "secretary.invite" })));
		await expect(invite()).resolves.toEqual({ ok: false, error: "failed" });
		mocks.getDoctorContext.mockResolvedValue(null);
		await expect(invite()).resolves.toEqual({ ok: false, error: "failed" });
	});

	it("rejects a malformed payload on the wire", async () => {
		await expect(inviteSecretaryFn({ data: { email: 1 } as never })).rejects.toThrow();
	});
});

describe("revokeSecretaryFn", () => {
	it("revokes the session doctor's delegation", async () => {
		mocks.getSessionUser.mockResolvedValue(user);
		mocks.revoke.mockReturnValue(Effect.succeed(true));
		await expect(revokeSecretaryFn({ data: 3 })).resolves.toEqual({ ok: true });
		expect(mocks.revoke).toHaveBeenCalledWith(3);
	});

	it("reports failure for foreign rows, non-doctors and anonymous callers", async () => {
		mocks.getSessionUser.mockResolvedValue(user);
		mocks.revoke.mockReturnValue(Effect.succeed(false));
		await expect(revokeSecretaryFn({ data: 3 })).resolves.toEqual({
			ok: false,
		});
		mocks.revoke.mockReturnValue(Effect.fail(new Forbidden({ path: "secretary.revoke" })));
		await expect(revokeSecretaryFn({ data: 3 })).resolves.toEqual({
			ok: false,
		});
		mocks.getSessionUser.mockResolvedValue(null);
		await expect(revokeSecretaryFn({ data: 3 })).resolves.toEqual({
			ok: false,
		});
	});
});
