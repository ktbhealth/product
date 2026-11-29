import type { EntityZkApi } from "@ktb/crypto/zk";

import { vaultDekEnvelopesFn, vaultDevicesFn, vaultGrantAccessFn } from "./fns.ts";

/**
 * Shared view-facing ZK binding: device listing, own DEK envelopes and
 * grant writes — all bound-tenant scoped inside the vault fns. Every
 * entity plugin (patients, consultations, patient-access) binds the
 * same surface; only ever receives pubkeys/`w1.` envelopes.
 */
export const vaultZkApi: EntityZkApi = {
	devices: () => vaultDevicesFn(),
	dekEnvelopes: (input) => vaultDekEnvelopesFn({ data: input }),
	grant: async (input) => vaultGrantAccessFn({ data: input }),
};
