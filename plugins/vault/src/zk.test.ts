import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	vaultDevicesFn: vi.fn(async () => [{ wrapPublicKey: "pub", status: "approved" }]),
	vaultDekEnvelopesFn: vi.fn(async (arg: unknown) => ({ tag: "envelopes", arg })),
	vaultGrantAccessFn: vi.fn(async (arg: unknown) => ({ ok: true, tag: "grant", arg })),
}));

vi.mock("./fns.ts", () => ({
	vaultDevicesFn: mocks.vaultDevicesFn,
	vaultDekEnvelopesFn: mocks.vaultDekEnvelopesFn,
	vaultGrantAccessFn: mocks.vaultGrantAccessFn,
}));

import { vaultZkApi } from "./zk.ts";

describe("vaultZkApi", () => {
	it("lists vault devices", async () => {
		await expect(vaultZkApi.devices()).resolves.toEqual([
			{ wrapPublicKey: "pub", status: "approved" },
		]);
		expect(mocks.vaultDevicesFn).toHaveBeenCalledWith();
	});

	it("forwards the envelope batch to vaultDekEnvelopesFn", async () => {
		const input = { entityType: "patient", entityIds: [1, 2], wrapPublicKey: "pub" };
		await expect(vaultZkApi.dekEnvelopes(input)).resolves.toEqual({
			tag: "envelopes",
			arg: { data: input },
		});
	});

	it("forwards grants to vaultGrantAccessFn", async () => {
		const input = {
			entityType: "patient",
			entityId: 1,
			grants: [{ readerKind: "device" as const, readerPubkey: "p", wrappedDek: "w1.x" }],
		};
		await expect(vaultZkApi.grant(input)).resolves.toMatchObject({ ok: true });
		expect(mocks.vaultGrantAccessFn).toHaveBeenCalledWith({ data: input });
	});
});
