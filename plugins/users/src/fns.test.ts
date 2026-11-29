import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
	installServerFnRuntime,
	reactStartMock,
	reactStartServerMock,
	resetServerFnRuntime,
	sessionUser,
} from "@physal/framework/server-fns/testing";

vi.mock("@tanstack/react-start/server", () => reactStartServerMock());
vi.mock("@tanstack/react-start", () => reactStartMock());

import { Accounts, Auth } from "@physal/framework/auth";
import { Db } from "@physal/framework/db";
import { makeDb } from "@ktb/app-db/db";
import { makeTestD1 } from "@ktb/app-db/testing";

import {
	makePlatformAdminGate,
	parsePlatformAdminEmails,
	PlatformAdmin,
} from "@physal/framework/platform";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";

import { usersServicesPlugin } from "./index.ts";
import { createUserFn, deleteUserFn, setUserSuspendedFn, updateUserFn } from "./fns.ts";

const DDL = `
INSERT INTO "user" (id, name, email, email_verified, image, banned, created_at, updated_at) VALUES
  ('u1', 'Admin', 'admin@x.com', 1, NULL, 0, 1000, 1000),
  ('u2', 'Doc', 'doc@x.com', 0, NULL, 0, 2000, 2000);
`;

describe("users admin fns", () => {
	let runtime: ManagedRuntime.ManagedRuntime<unknown, never>;
	let currentEmail: string | null = null;
	const setUserBanned = vi.fn(async (_userId: string, _banned: boolean) => {});
	const createVerified = vi.fn(async (_input: unknown) => ({
		ok: true as const,
		userId: "u9",
	}));
	const updateUser = vi.fn(
		async (
			_userId: string,
			_fields: unknown,
		): Promise<{ ok: true } | { ok: false; error: "exists" }> => ({ ok: true }),
	);
	const deleteUser = vi.fn(async (_userId: string) => {});
	const authShape = {
		getSession: async () => sessionUser(currentEmail),
		setUserBanned,
		updateUser,
		deleteUser,
	};

	beforeAll(async () => {
		const db = makeDb(makeTestD1(DDL));
		const env = Layer.mergeAll(
			Layer.succeed(Db, db),
			Layer.succeed(Auth, authShape),
			Layer.succeed(Accounts, { createVerified }),
			Layer.succeed(PlatformAdmin, makePlatformAdminGate(parsePlatformAdminEmails("admin@x.com"))),
		);
		const services = usersServicesPlugin.services as Layer.Layer<unknown, unknown, unknown>;
		runtime = ManagedRuntime.make(
			services.pipe(Layer.provide(env)) as unknown as Layer.Layer<unknown, never, never>,
		);
		installServerFnRuntime(runtime, authShape);
	});

	afterAll(() => {
		resetServerFnRuntime();
		return runtime.dispose();
	});

	it("rejects anonymous callers", async () => {
		currentEmail = null;
		await expect(setUserSuspendedFn({ data: { userId: "u2", suspended: true } })).rejects.toThrow(
			"unauthenticated",
		);
	});

	it("denies non-admin principals", async () => {
		currentEmail = "user@x.com";
		setUserBanned.mockClear();
		expect(await setUserSuspendedFn({ data: { userId: "u2", suspended: true } })).toEqual({
			ok: false,
		});
		expect(setUserBanned).not.toHaveBeenCalled();
	});

	it("creates a user for platform admins", async () => {
		currentEmail = "admin@x.com";
		createVerified.mockClear();
		expect(
			await createUserFn({
				data: { name: "New", email: "new@x.com", password: "s3cret-pass" },
			}),
		).toEqual({ ok: true, data: { userId: "u9" } });
		expect(createVerified).toHaveBeenCalledWith({
			name: "New",
			email: "new@x.com",
			password: "s3cret-pass",
		});
	});

	it("surfaces account rejections and denies non-admins on create", async () => {
		currentEmail = "admin@x.com";
		createVerified.mockResolvedValueOnce({ ok: false, error: "exists" } as never);
		expect(
			await createUserFn({
				data: { name: "New", email: "doc@x.com", password: "s3cret-pass" },
			}),
		).toEqual({ ok: false, error: "exists" });
		currentEmail = "user@x.com";
		createVerified.mockClear();
		expect(
			await createUserFn({
				data: { name: "New", email: "new@x.com", password: "s3cret-pass" },
			}),
		).toEqual({ ok: false });
		expect(createVerified).not.toHaveBeenCalled();
	});

	it("rejects anonymous create callers", async () => {
		currentEmail = null;
		await expect(
			createUserFn({ data: { name: "New", email: "new@x.com", password: "s3cret-pass" } }),
		).rejects.toThrow("unauthenticated");
	});

	it("suspends and reactivates a user for platform admins", async () => {
		currentEmail = "admin@x.com";
		setUserBanned.mockClear();
		expect(await setUserSuspendedFn({ data: { userId: "u2", suspended: true } })).toEqual({
			ok: true,
			data: null,
		});
		expect(setUserBanned).toHaveBeenCalledWith("u2", true);
		expect(await setUserSuspendedFn({ data: { userId: "u2", suspended: false } })).toEqual({
			ok: true,
			data: null,
		});
		expect(setUserBanned).toHaveBeenCalledWith("u2", false);
	});

	it("rejects anonymous callers on update/delete", async () => {
		currentEmail = null;
		await expect(
			updateUserFn({ data: { userId: "u2", name: "D", email: "d@x.com" } }),
		).rejects.toThrow("unauthenticated");
		await expect(deleteUserFn({ data: { userId: "u2" } })).rejects.toThrow("unauthenticated");
	});

	it("denies non-admin principals on update/delete", async () => {
		currentEmail = "user@x.com";
		updateUser.mockClear();
		deleteUser.mockClear();
		expect(await updateUserFn({ data: { userId: "u2", name: "D", email: "d@x.com" } })).toEqual({
			ok: false,
		});
		expect(await deleteUserFn({ data: { userId: "u2" } })).toEqual({ ok: false });
		expect(updateUser).not.toHaveBeenCalled();
		expect(deleteUser).not.toHaveBeenCalled();
	});

	it("updates a user for platform admins", async () => {
		currentEmail = "admin@x.com";
		updateUser.mockClear();
		expect(
			await updateUserFn({ data: { userId: "u2", name: "Doc Two", email: "doc2@x.com" } }),
		).toEqual({ ok: true, data: null });
		expect(updateUser).toHaveBeenCalledWith("u2", { name: "Doc Two", email: "doc2@x.com" });
	});

	it("maps the exists rejection on update", async () => {
		currentEmail = "admin@x.com";
		updateUser.mockResolvedValueOnce({ ok: false, error: "exists" });
		expect(
			await updateUserFn({ data: { userId: "u2", name: "Doc", email: "taken@x.com" } }),
		).toEqual({ ok: false, error: "exists" });
	});

	it("deletes a user for platform admins", async () => {
		currentEmail = "admin@x.com";
		deleteUser.mockClear();
		expect(await deleteUserFn({ data: { userId: "u2" } })).toEqual({ ok: true, data: null });
		expect(deleteUser).toHaveBeenCalledWith("u2");
	});

	it("maps the is_admin rejection on delete", async () => {
		currentEmail = "admin@x.com";
		// u1 is the admin account — the service refuses admin targets.
		expect(await deleteUserFn({ data: { userId: "u1" } })).toEqual({
			ok: false,
			error: "is_admin",
		});
	});
});
