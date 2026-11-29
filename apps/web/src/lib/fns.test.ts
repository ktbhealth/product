import { beforeAll, describe, expect, it, vi } from "vitest";

import {
	reactStartMock,
	reactStartServerMock,
	serverFnRequestHeaders,
} from "@physal/framework/server-fns/testing";

vi.mock("@tanstack/react-start/server", () => reactStartServerMock());
vi.mock("@tanstack/react-start", () => reactStartMock());

import { env } from "cloudflare:workers";
import * as Effect from "effect/Effect";
import type { Page, PanelPage } from "@physal/framework/kernel";
import { appPages, portalPages } from "./registry.ts";
import { plugins } from "#/plugins.ts";
import { pluginEnabledFn } from "@physal/framework/server-fns";
import { SAMPLE_TRANSCRIPT, type Anamnesis, type AnamnesisSection } from "@ktb/anamnesis";
import { auth, db } from "./platform.ts";
import { signUpDoctor } from "#/test/doctor.ts";
import { consultations, groupMembers, groups, pluginState } from "@ktb/app-db/schema";
import { eq } from "drizzle-orm";
import { audioBucketStore } from "#/test/cloudflare-workers.ts";
import {
	adminCreateConsultationFn,
	adminDeleteConsultationFn,
	adminListAudioJobsFn,
	attachAnamnesisFn,
	extractAnamnesisFn,
	getConsultationFn,
	getLiveConsultationFn,
	listConsultationsFn,
	patientHistoryFn,
	recordConsentFn,
	saveConsultationFn,
	verifyConsultationIntegrityFn,
} from "@ktb/consultations/fns";
import {
	adminCreatePatientFn,
	createPatientFn,
	deletePatientFn,
	getPatientFn,
	listPatientsFn,
	patientConsultationsFn,
	patientDeletionImpactFn,
	updatePatientFn,
} from "@ktb/patients/fns";
import {
	boundTenantFn,
	emailEnabledFn,
	getSessionUserFn,
	platformAdminFn,
	consoleDeniedFn,
	portalPageDataFn,
	appPageDataFn,
	sessionFn,
} from "./fns.ts";
import {
	countMyUnreadNotificationsFn,
	listMyNotificationsFn,
	markAllMyNotificationsReadFn,
	markMyNotificationsReadFn,
} from "@physal/framework/notifications/fns";

/** Registers a patient through the server fn, failing the test on validation errors. */
async function newPatient(name: string, extra: Record<string, string> = {}) {
	const res = await createPatientFn({ data: { name, birthDate: "1984-03-05", ...extra } });
	if (!res.ok) throw new Error(`patient not created: ${JSON.stringify(res.errors)}`);
	return res.patient;
}

const section = (content: string): AnamnesisSection => ({
	content,
	confidence: "alta",
	evidence: ["frase"],
});

const makeAnamnesis = (chiefComplaint: string): Anamnesis => ({
	queixa_principal: section(chiefComplaint),
	hda: section("hda"),
	antecedentes: section("ant"),
	alergias: section("alg"),
	medicamentos_em_uso: section("med"),
	exame_fisico: section("exame"),
	hipoteses: section("hip"),
	conduta: section("cond"),
});

let cookie = "";

async function signIn(email: string) {
	// Repeat sign-ins (e.g. the platform-admin user across tests) skip
	// the signup — the account and its doctor profile already exist.
	await signUpDoctor({ email, password: "senha-forte-123", name: "Dra" }).catch(() => {});
	const res = await auth.handler(
		new Request("http://localhost:3000/api/auth/sign-in/email", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ email, password: "senha-forte-123" }),
		}),
	);
	return (res.headers.get("set-cookie") ?? "").split(";")[0];
}

describe("server fns", () => {
	beforeAll(async () => {
		cookie = await signIn("fns@x.com");
	});

	it("reports whether the deployment can send email", async () => {
		// Mirrors the bound Email driver: the test worker env decides.
		const { env } = await import("cloudflare:workers");
		const bound = env as { EMAIL_STUB?: unknown; EMAIL?: unknown; EMAIL_FROM?: unknown };
		expect(await emailEnabledFn()).toBe(
			Boolean(bound.EMAIL_STUB) || (Boolean(bound.EMAIL) && Boolean(bound.EMAIL_FROM)),
		);
	});

	it("anonymous users get empty/null results", async () => {
		serverFnRequestHeaders.current = new Headers();
		expect(await getSessionUserFn()).toBeNull();
		expect(await sessionFn()).toBeNull();
		expect(await listPatientsFn()).toEqual([]);
		expect(await listConsultationsFn()).toEqual([]);
		expect(await getConsultationFn({ data: 1 })).toBeNull();
		expect(await getLiveConsultationFn({ data: 1 })).toBeNull();
		expect(await verifyConsultationIntegrityFn({ data: 1 })).toBeNull();
		expect(await patientHistoryFn({ data: { patientId: 1 } })).toBeNull();
		expect(
			await attachAnamnesisFn({
				data: { consultationId: 1, anamnesis: makeAnamnesis("x"), engine: "e" },
			}),
		).toEqual({ ok: false });
		expect(await recordConsentFn({ data: 1 })).toEqual({ ok: false });
		await expect(createPatientFn({ data: { name: "X", birthDate: "1984" } })).rejects.toThrow(
			"unauthenticated",
		);
		await expect(
			updatePatientFn({ data: { id: 1, name: "X", birthDate: "1984" } }),
		).rejects.toThrow("unauthenticated");
		expect(await getPatientFn({ data: 1 })).toBeNull();
		expect(await patientConsultationsFn({ data: 1 })).toEqual([]);
		await expect(
			saveConsultationFn({
				data: { transcript: "t", anamnesis: makeAnamnesis("q"), engine: "e" },
			}),
		).rejects.toThrow("unauthenticated");
		// LLM helpers are paid endpoints — anonymous calls must not proxy them.
		await expect(extractAnamnesisFn({ data: { transcript: "t" } })).rejects.toThrow(
			"unauthenticated",
		);
	});

	it("full patient + consultation lifecycle", async () => {
		serverFnRequestHeaders.current = new Headers({ cookie });
		const patient = await newPatient("Maria Silva");
		expect(patient!.id).toBeGreaterThan(0);
		expect((await listPatientsFn())[0]?.name).toBe("Maria Silva");

		const saved = await saveConsultationFn({
			data: {
				transcript: SAMPLE_TRANSCRIPT,
				anamnesis: makeAnamnesis("Dor de cabeça"),
				engine: "heuristic",
				patientId: patient!.id,
			},
		});
		expect(saved!.id).toBeGreaterThan(0);

		const list = await listConsultationsFn();
		expect(list).toHaveLength(1);
		expect(list[0]?.hasAnamnesis).toBe(true);
		expect(list[0]?.chiefComplaint).toBe("Dor de cabeça");
		expect(list[0]?.patientName).toBe("Maria Silva");

		const detail = await getConsultationFn({ data: saved!.id });
		expect(detail?.anamnesis?.queixa_principal.content).toBe("Dor de cabeça");
		expect(detail?.patientName).toBe("Maria Silva");

		expect(await getLiveConsultationFn({ data: saved!.id })).toMatchObject({
			transcript: SAMPLE_TRANSCRIPT,
		});
		expect(await getLiveConsultationFn({ data: 999 })).toBeNull();

		expect(await recordConsentFn({ data: saved!.id })).toEqual({ ok: true });

		// verifyIntegrity: same read authz as getConsultationFn — the owner
		// gets a chain report, a foreign user degrades to null.
		const report = await verifyConsultationIntegrityFn({ data: saved!.id });
		expect(report?.status).toBe("verified");
		expect(report?.versions).toBeGreaterThan(0);
		serverFnRequestHeaders.current = new Headers({ cookie: await signIn("fns-intruder@x.com") });
		expect(await verifyConsultationIntegrityFn({ data: saved!.id })).toBeNull();
		serverFnRequestHeaders.current = new Headers({ cookie });

		expect(
			await attachAnamnesisFn({
				data: {
					consultationId: saved!.id,
					anamnesis: makeAnamnesis("Nova queixa"),
					engine: "openai",
				},
			}),
		).toEqual({ ok: true });

		const after = await getConsultationFn({ data: saved!.id });
		expect(after?.anamnesis?.queixa_principal.content).toBe("Nova queixa");
		expect(after?.engine).toBe("openai");
	});

	it("save without patientId and read null fields", async () => {
		serverFnRequestHeaders.current = new Headers({ cookie });
		const saved = await saveConsultationFn({
			data: { transcript: "t2", anamnesis: makeAnamnesis("Q2"), engine: "heuristic" },
		});
		const detail = await getConsultationFn({ data: saved!.id });
		expect(detail?.anamnesis).not.toBeNull();
		expect(detail?.patientName).toBeNull();

		// bare consultation: null anamnesis parse branch
		const user = await getSessionUserFn();
		const { createConsultation } = await import("@ktb/consultations");
		const bare = await createConsultation(db, { userId: user!.id, source: "mic" });
		const bareDetail = await getConsultationFn({ data: bare });
		expect(bareDetail?.anamnesis).toBeNull();
	});

	it("attachAnamnesis with patientId set covers ?? left side", async () => {
		serverFnRequestHeaders.current = new Headers({ cookie });
		const patient = await newPatient("João");
		const saved = await saveConsultationFn({
			data: { transcript: "t3", anamnesis: makeAnamnesis("Q3"), engine: "e" },
		});
		await attachAnamnesisFn({
			data: {
				consultationId: saved!.id,
				anamnesis: makeAnamnesis("Q3b"),
				engine: "e2",
				patientId: patient!.id,
			},
		});
		const detail = await getConsultationFn({ data: saved!.id });
		expect(detail?.patientName).toBe("João");
	});

	it("attachAnamnesis with patientId null clears the link (tri-state wire)", async () => {
		serverFnRequestHeaders.current = new Headers({ cookie });
		const patient = await newPatient("Desvincular");
		const saved = await saveConsultationFn({
			data: { transcript: "t4", anamnesis: makeAnamnesis("Q4"), engine: "e" },
		});
		await attachAnamnesisFn({
			data: {
				consultationId: saved!.id,
				anamnesis: makeAnamnesis("Q4"),
				engine: "e",
				patientId: patient!.id,
			},
		});
		// An explicit null on the wire must reach the service as "clear",
		// not be dropped as "absent" by the normalizer.
		const res = await attachAnamnesisFn({
			data: {
				consultationId: saved!.id,
				anamnesis: makeAnamnesis("Q4b"),
				engine: "e",
				patientId: null,
			},
		});
		expect(res).toEqual({ ok: true });
		const detail = await getConsultationFn({ data: saved!.id });
		expect(detail?.patientName).toBeNull();
	});

	it("listConsultations chiefComplaint null via ?? on missing queixa_principal", async () => {
		serverFnRequestHeaders.current = new Headers({ cookie });
		const user = await getSessionUserFn();
		await db.insert(consultations).values({
			userId: user!.id,
			transcript: "t",
			anamnesis: "{}",
			engine: "e",
			createdAt: new Date(),
		});
		const list = await listConsultationsFn();
		expect(list.some((c) => c.chiefComplaint === null && c.hasAnamnesis)).toBe(true);
	});

	it("listConsultations tolerates invalid anamnesis JSON", async () => {
		serverFnRequestHeaders.current = new Headers({ cookie });
		const user = await getSessionUserFn();
		await db.insert(consultations).values({
			userId: user!.id,
			transcript: "t",
			anamnesis: "{invalid",
			engine: "e",
			createdAt: new Date(),
		});
		const list = await listConsultationsFn();
		expect(list.some((c) => c.chiefComplaint === null && c.hasAnamnesis)).toBe(true);
	});

	it("extract fn returns a structured result", async () => {
		serverFnRequestHeaders.current = new Headers({ cookie });
		const extracted = await extractAnamnesisFn({ data: { transcript: SAMPLE_TRANSCRIPT } });
		expect(extracted!.anamnesis.queixa_principal.content).toBeTruthy();
		expect(extracted!.engine).toBeTruthy();
		expect(extracted!.anamnesis.historico).toBeUndefined();
	});

	it("patientHistoryFn summarizes prior consultations and feeds extraction", async () => {
		serverFnRequestHeaders.current = new Headers({ cookie });
		const patient = await newPatient("Histórico");
		await saveConsultationFn({
			data: {
				transcript: "t",
				anamnesis: makeAnamnesis("Primeira queixa"),
				engine: "heuristic",
				patientId: patient!.id,
			},
		});
		const second = await saveConsultationFn({
			data: {
				transcript: "t2",
				anamnesis: makeAnamnesis("Segunda queixa"),
				engine: "heuristic",
				patientId: patient!.id,
			},
		});
		// viewing the second consultation → history holds only the first
		const history = await patientHistoryFn({
			data: { patientId: patient!.id, excludeId: second!.id },
		});
		expect(history?.count).toBe(1);
		expect(history?.visits[0]?.chiefComplaint).toBe("Primeira queixa");
		// excluding nothing counts both consultations
		const all = await patientHistoryFn({ data: { patientId: patient!.id } });
		expect(all?.count).toBe(2);
		// unknown patient → null (not owned / not visible)
		expect(await patientHistoryFn({ data: { patientId: 99999 } })).toBeNull();

		// extraction with a linked patient injects the historico block
		const extracted = await extractAnamnesisFn({
			data: { transcript: SAMPLE_TRANSCRIPT, patientId: patient!.id },
		});
		expect(extracted!.anamnesis.historico?.content).toContain("Consultas anteriores (2):");
		// patientId that resolves to no history → unchanged behavior
		const noHistory = await extractAnamnesisFn({
			data: { transcript: SAMPLE_TRANSCRIPT, patientId: 99999 },
		});
		expect(noHistory!.anamnesis.historico).toBeUndefined();
	});

	it("tolerates non-number patientId on the wire (undefined/null/string)", async () => {
		serverFnRequestHeaders.current = new Headers({ cookie });
		const patient = await newPatient("Wire");
		// key present with undefined / null must not fail schema decode
		for (const patientId of [undefined, null, ""] as const) {
			const res = await extractAnamnesisFn({
				data: { transcript: SAMPLE_TRANSCRIPT, patientId: patientId as never },
			});
			expect(res!.anamnesis).toBeTruthy();
		}
		// numeric string is coerced
		const res = await extractAnamnesisFn({
			data: { transcript: SAMPLE_TRANSCRIPT, patientId: String(patient!.id) as never },
		});
		expect(res!.engine).toBeTruthy();
	});

	it("deletes a patient with their consultations and recordings", async () => {
		serverFnRequestHeaders.current = new Headers({ cookie });
		const patient = await newPatient("Para Excluir");
		const { id: consultationId } = (await saveConsultationFn({
			data: {
				transcript: "t",
				anamnesis: makeAnamnesis("Excluir"),
				engine: "e",
				patientId: patient.id,
			},
		}))!;
		const audioKey = `audio/delete-${consultationId}.webm`;
		await env.AUDIO_BUCKET!.put(audioKey, new Uint8Array([1, 2, 3]));
		await db.update(consultations).set({ audioKey }).where(eq(consultations.id, consultationId));

		expect(await patientDeletionImpactFn({ data: patient.id })).toEqual({ consultations: 1 });
		expect(await patientDeletionImpactFn({ data: 999999 })).toBeNull();

		expect(await deletePatientFn({ data: patient.id })).toEqual({
			ok: true,
			consultations: 1,
			orphanedAudio: 0,
		});
		expect(await getPatientFn({ data: patient.id })).toBeNull();
		expect(await getConsultationFn({ data: consultationId })).toBeNull();
		expect(audioBucketStore.has(audioKey)).toBe(false);
		expect(await deletePatientFn({ data: patient.id })).toEqual({ ok: false });

		serverFnRequestHeaders.current = new Headers();
		expect(await patientDeletionImpactFn({ data: patient.id })).toBeNull();
	});

	it("never previews or deletes someone else's patient", async () => {
		serverFnRequestHeaders.current = new Headers({ cookie });
		const patient = await newPatient("Alheio");
		serverFnRequestHeaders.current = new Headers({ cookie: await signIn("fns-intruder@x.com") });
		expect(await patientDeletionImpactFn({ data: patient.id })).toBeNull();
		expect(await deletePatientFn({ data: patient.id })).toEqual({ ok: false });
		serverFnRequestHeaders.current = new Headers({ cookie });
		expect((await getPatientFn({ data: patient.id }))?.name).toBe("Alheio");
	});

	it("createPatientFn returns field errors instead of saving", async () => {
		serverFnRequestHeaders.current = new Headers({ cookie });
		const before = (await listPatientsFn()).length;
		const res = await createPatientFn({
			data: { name: " ", birthDate: "2999-01-01", cpf: "111.111.111-11", phone: null },
		});
		expect(res).toEqual({
			ok: false,
			errors: {
				name: "name_required",
				birthDate: "future_date",
				cpf: "invalid_cpf",
			},
		});
		expect((await listPatientsFn()).length).toBe(before);
	});

	it("gets, updates and lists consultations for a full FHIR record", async () => {
		serverFnRequestHeaders.current = new Headers({ cookie });
		const patient = await newPatient("Registro Completo", {
			gender: "female",
			cpf: "529.982.247-25",
			country: "BR",
			state: "pe",
			postalCode: "50050-000",
		});
		expect(patient).toMatchObject({ cpf: "52998224725", state: "PE", postalCode: "50050000" });
		expect((await getPatientFn({ data: patient.id }))?.name).toBe("Registro Completo");
		expect(await getPatientFn({ data: 999999 })).toBeNull();

		// wire tolerance: numeric-string id, nullable fields
		const updated = await updatePatientFn({
			data: {
				id: String(patient.id) as never,
				name: "Registro Editado",
				birthDate: "1984",
				city: null,
				active: false,
			},
		});
		expect(updated).toMatchObject({
			ok: true,
			patient: { name: "Registro Editado", active: false },
		});
		expect(
			await updatePatientFn({ data: { id: patient.id, name: "", birthDate: "1984" } }),
		).toEqual({ ok: false, errors: { name: "name_required" } });
		expect(
			await updatePatientFn({ data: { id: 999999, name: "Ghost", birthDate: "1984" } }),
		).toEqual({ ok: false, errors: {} });

		await saveConsultationFn({
			data: {
				transcript: "t",
				anamnesis: makeAnamnesis("Do paciente"),
				engine: "e",
				patientId: patient.id,
			},
		});
		await saveConsultationFn({
			data: { transcript: "t", anamnesis: makeAnamnesis("Sem paciente"), engine: "e" },
		});
		const own = await patientConsultationsFn({ data: patient.id });
		expect(own.map((c) => c.chiefComplaint)).toEqual(["Do paciente"]);
		expect(own[0]?.patientId).toBe(patient.id);
	});

	it("extraction receives the record's sex and age as context", async () => {
		serverFnRequestHeaders.current = new Headers({ cookie });
		const patient = await newPatient("Contexto", { gender: "male" });
		const run = vi.spyOn(env.AI, "run");
		try {
			await extractAnamnesisFn({ data: { transcript: SAMPLE_TRANSCRIPT, patientId: patient.id } });
			const input = run.mock.calls.at(-1)?.[1] as { messages: Array<{ content: string }> };
			expect(input.messages[0]!.content).toMatch(
				/PATIENT — from the patient record \(context only, NOT evidence\): male, \d+ years old\./,
			);
		} finally {
			run.mockRestore();
		}
	});

	it("services deny cross-user access via the bound principal", async () => {
		serverFnRequestHeaders.current = new Headers({ cookie });
		const saved = await saveConsultationFn({
			data: { transcript: "t", anamnesis: makeAnamnesis("Q"), engine: "e" },
		});
		const foreignPatient = await newPatient("Alheio");

		// Second user: lists are scoped empty; entity access is denied
		// (service fails Forbidden → handlers return the "not visible" shape).
		const cookie2 = await signIn("fns2@x.com");
		serverFnRequestHeaders.current = new Headers({ cookie: cookie2 });
		expect(await listConsultationsFn()).toEqual([]);
		expect(await listPatientsFn()).toEqual([]);
		expect(await getPatientFn({ data: foreignPatient.id })).toBeNull();
		expect(
			await updatePatientFn({ data: { id: foreignPatient.id, name: "Hijack", birthDate: "1984" } }),
		).toEqual({ ok: false, errors: {} });
		// someone else's patient is not used as extraction context
		const extracted = await extractAnamnesisFn({
			data: { transcript: SAMPLE_TRANSCRIPT, patientId: foreignPatient.id },
		});
		expect(extracted!.anamnesis).toBeTruthy();
		expect(await getConsultationFn({ data: saved!.id })).toBeNull();
		expect(await getLiveConsultationFn({ data: saved!.id })).toBeNull();
		expect(await recordConsentFn({ data: saved!.id })).toEqual({ ok: false });
		expect(
			await attachAnamnesisFn({
				data: { consultationId: saved!.id, anamnesis: makeAnamnesis("x"), engine: "e" },
			}),
		).toEqual({ ok: false });

		// Owner still reads fine afterwards.
		serverFnRequestHeaders.current = new Headers({ cookie });
		expect(await getConsultationFn({ data: saved!.id })).not.toBeNull();
	});

	it("platform admin gate: allowlist decides /platform access", async () => {
		// Anonymous → not admin, no loader data (the layout guard
		// redirects/404s before any page loader runs).
		serverFnRequestHeaders.current = new Headers();
		expect(await platformAdminFn()).toBe(false);
		expect(await portalPageDataFn({ data: "/platform/patients" })).toEqual({
			status: "notfound",
		});
		expect(await portalPageDataFn({ data: "/platform/consultations" })).toEqual({
			status: "notfound",
		});
		expect(await adminListAudioJobsFn()).toEqual([]);
		expect(await portalPageDataFn({ data: "/platform/users" })).toEqual({ status: "notfound" });
		expect(await portalPageDataFn({ data: "/platform/groups" })).toEqual({ status: "notfound" });
		// Unknown console paths have no descriptor → notfound.
		expect(await portalPageDataFn({ data: "/platform/nope" })).toEqual({ status: "notfound" });

		// Signed-in non-admin → still not admin. The audience gate
		// hides every /platform page behind the platform-admin rule, so
		// page data collapses to notfound before any loader runs.
		serverFnRequestHeaders.current = new Headers({ cookie });
		expect(await platformAdminFn()).toBe(false);
		expect((await sessionFn())?.platformAdmin).toBe(false);
		expect(await portalPageDataFn({ data: "/platform/patients" })).toEqual({
			status: "notfound",
		});
		expect(await portalPageDataFn({ data: "/platform/consultations" })).toEqual({
			status: "notfound",
		});
		expect(await adminListAudioJobsFn()).toEqual([]);
		expect(await portalPageDataFn({ data: "/platform/users" })).toEqual({ status: "notfound" });
		expect(await portalPageDataFn({ data: "/platform/groups" })).toEqual({ status: "notfound" });

		// Allowlisted admin (PLATFORM_ADMIN_EMAILS test double) → full
		// cross-owner listing.
		const adminCookie = await signIn("platform-admin@ktb.test");
		serverFnRequestHeaders.current = new Headers({ cookie: adminCookie });
		expect(await platformAdminFn()).toBe(true);
		expect((await sessionFn())?.platformAdmin).toBe(true);
		const pageData = async (path: string) => {
			const res = await portalPageDataFn({ data: path });
			if (res.status !== "ok") throw new Error(`expected ok, got ${res.status}`);
			return res.data;
		};
		const patientsData = (await pageData("/platform/patients")) as {
			patients: { ownerEmail: string | null }[];
		};
		expect(patientsData.patients.length).toBeGreaterThan(0);
		expect(patientsData.patients.some((r) => r.ownerEmail === "fns@x.com")).toBe(true);

		// Same gate covers the consultations and users console listings.
		const consultData = (await pageData("/platform/consultations")) as {
			consultations: { ownerEmail?: string }[];
		};
		expect(Array.isArray(consultData.consultations)).toBe(true);
		expect(consultData.consultations.every((r) => r.ownerEmail !== undefined)).toBe(true);
		const userRows = (await pageData("/platform/users")) as {
			isAdmin: boolean;
		}[];
		expect(Array.isArray(userRows)).toBe(true);
		expect(userRows.every((r) => typeof r.isAdmin === "boolean")).toBe(true);
		const groupRows = (await pageData("/platform/groups")) as {
			memberCount: number;
		}[];
		expect(Array.isArray(groupRows)).toBe(true);
		expect(groupRows.every((r) => typeof r.memberCount === "number")).toBe(true);
		// The audioJobs CQRS query answers the same admin gate.
		const audioJobs = await adminListAudioJobsFn();
		expect(Array.isArray(audioJobs)).toBe(true);
		// domain listings live in the /platform layout's dashboard
		// slot contexts — page data carries only the plugin registry feed.
		const dashboard = (await pageData("/platform")) as {
			pluginStates?: { pluginId: string; enabled: boolean }[];
		};
		expect(Array.isArray(dashboard.pluginStates)).toBe(true);
	});

	it("platform admin CRUD fns mutate cross-owner records; non-admins get ok:false", async () => {
		const adminCookie = await signIn("platform-admin@ktb.test");
		serverFnRequestHeaders.current = new Headers({ cookie: adminCookie });
		const admin = await getSessionUserFn();
		expect(admin).not.toBeNull();

		const created = await adminCreatePatientFn({
			data: { ownerId: admin!.id, name: "Admin Pat", birthDate: "1990-01-01" },
		});
		expect(created.ok).toBe(true);
		if (!created.ok) return;

		const consult = await adminCreateConsultationFn({
			data: { userId: admin!.id, patientId: created.patient.id, transcript: "note" },
		});
		expect(consult).toEqual({ ok: true, id: expect.any(Number) });
		if (!consult.ok) return;
		expect(await adminDeleteConsultationFn({ data: consult.id })).toEqual({
			ok: true,
			orphanedAudio: 0,
		});
		// Missing row → ok:false.
		expect(await adminDeleteConsultationFn({ data: consult.id })).toEqual({ ok: false });

		// A stored recording is purged from R2 on delete.
		const withAudio = await adminCreateConsultationFn({
			data: { userId: admin!.id, transcript: "audio note" },
		});
		if (!withAudio.ok) throw new Error("expected ok");
		await db
			.update(consultations)
			.set({ audioKey: "audios/admin.webm" })
			.where(eq(consultations.id, withAudio.id));
		expect((await adminDeleteConsultationFn({ data: withAudio.id })).ok).toBe(true);

		serverFnRequestHeaders.current = new Headers({ cookie });
		expect(
			await adminCreatePatientFn({
				data: { ownerId: "u1", name: "Nope", birthDate: "1990-01-01" },
			}),
		).toEqual({ ok: false, errors: {} });
		expect(await adminCreateConsultationFn({ data: { userId: "u1" } })).toEqual({
			ok: false,
		});
		expect(await adminDeleteConsultationFn({ data: 1 })).toEqual({ ok: false });

		// Invalid drafts surface field errors, not a generic failure.
		expect(await adminCreatePatientFn({ data: { ownerId: admin!.id, name: "" } })).toMatchObject({
			ok: false,
			errors: expect.any(Object),
		});
	});

	it("platform page guard: false reports notfound and skips the loader", async () => {
		// The audience gate runs before page guards — the session must
		// satisfy the platform instance's platform-admin rule.
		const adminCookie = await signIn("platform-admin@ktb.test");
		serverFnRequestHeaders.current = new Headers({ cookie: adminCookie });
		let loaderRan = false;
		const base = {
			component: () => null,
			loader: () =>
				Effect.sync(() => {
					loaderRan = true;
					return "loaded";
				}),
		};
		const denied: PanelPage = {
			...base,
			id: "test.denied",
			path: "/platform/test-denied",
			guard: () => Effect.succeed(false),
		};
		const allowed: PanelPage = {
			...base,
			id: "test.allowed",
			path: "/platform/test-allowed",
			guard: () => Effect.succeed(true),
		};
		// No shipped plugin uses `guard` yet — register throwaway
		// descriptors directly on the (mutable) registry map. The owner
		// id must be a real enabled plugin for the gate.
		const pages = portalPages as unknown as Map<string, { page: PanelPage; pluginId: string }>;
		pages.set(denied.path, { page: denied, pluginId: "platform.routes" });
		pages.set(allowed.path, { page: allowed, pluginId: "platform.routes" });
		try {
			expect(await portalPageDataFn({ data: denied.path })).toEqual({ status: "notfound" });
			expect(loaderRan).toBe(false);
			expect(await portalPageDataFn({ data: allowed.path })).toEqual({
				status: "ok",
				data: "loaded",
			});
			expect(loaderRan).toBe(true);
		} finally {
			pages.delete(denied.path);
			pages.delete(allowed.path);
		}
	});

	it("consoleDeniedFn lists only paths whose guard denies the session", async () => {
		serverFnRequestHeaders.current = new Headers({ cookie });
		// Two slow guards track overlap: if consoleDeniedFn awaited guards
		// serially, `active` could never exceed 1.
		let active = 0;
		let maxActive = 0;
		const slowGuard = () =>
			Effect.gen(function* () {
				active += 1;
				maxActive = Math.max(maxActive, active);
				yield* Effect.sleep("10 millis");
				active -= 1;
				return true;
			});
		const denied: PanelPage = {
			id: "test.denied",
			path: "/platform/test-denied",
			component: () => null,
			guard: () => Effect.succeed(false),
		};
		const allowed: PanelPage = {
			id: "test.allowed",
			path: "/platform/test-allowed",
			component: () => null,
			guard: () => Effect.succeed(true),
		};
		const unguarded: PanelPage = {
			id: "test.unguarded",
			path: "/platform/test-unguarded",
			component: () => null,
		};
		// A guard that throws counts as denied — same contract as pageData.
		const exploding: PanelPage = {
			id: "test.exploding",
			path: "/platform/test-exploding",
			component: () => null,
			guard: () => Effect.fail("boom") as never,
		};
		const slowA: PanelPage = {
			id: "test.slow-a",
			path: "/platform/test-slow-a",
			component: () => null,
			guard: slowGuard,
		};
		const slowB: PanelPage = {
			id: "test.slow-b",
			path: "/platform/test-slow-b",
			component: () => null,
			guard: slowGuard,
		};
		const pages = portalPages as unknown as Map<string, { page: PanelPage; pluginId: string }>;
		pages.set(denied.path, { page: denied, pluginId: "platform.routes" });
		pages.set(allowed.path, { page: allowed, pluginId: "platform.routes" });
		pages.set(unguarded.path, { page: unguarded, pluginId: "platform.routes" });
		pages.set(exploding.path, { page: exploding, pluginId: "platform.routes" });
		pages.set(slowA.path, { page: slowA, pluginId: "platform.routes" });
		pages.set(slowB.path, { page: slowB, pluginId: "platform.routes" });
		try {
			const deniedPaths = await consoleDeniedFn();
			expect(deniedPaths).toContain(denied.path);
			expect(deniedPaths).toContain(exploding.path);
			expect(deniedPaths).not.toContain(allowed.path);
			expect(deniedPaths).not.toContain(unguarded.path);
			expect(deniedPaths).not.toContain(slowA.path);
			expect(deniedPaths).not.toContain(slowB.path);
			// Guards run concurrently and output stays in portalPages
			// iteration order even though the slow guards finish last.
			expect(maxActive).toBeGreaterThanOrEqual(2);
			expect(deniedPaths.indexOf(denied.path)).toBeLessThan(deniedPaths.indexOf(exploding.path));
		} finally {
			pages.delete(denied.path);
			pages.delete(allowed.path);
			pages.delete(unguarded.path);
			pages.delete(exploding.path);
			pages.delete(slowA.path);
			pages.delete(slowB.path);
		}
		// Anonymous → empty list (nothing to filter; the menu never
		// renders for them anyway).
		serverFnRequestHeaders.current = new Headers();
		expect(await consoleDeniedFn()).toEqual([]);
	});

	it("clinical portal pages serve doctor-scoped data", async () => {
		// Anonymous → the audience gate fails before any loader runs.
		serverFnRequestHeaders.current = new Headers();
		expect(await portalPageDataFn({ data: "/portal/doctor" })).toEqual({
			status: "notfound",
		});
		expect(await portalPageDataFn({ data: "/portal/doctor/patients" })).toEqual({
			status: "notfound",
		});

		// fns@x.com signed up as a doctor — the doctor audience admits
		// and `subject: "doctor"` binds the acting user, so the patients
		// loader returns the owner's rows.
		serverFnRequestHeaders.current = new Headers({ cookie });
		const home = await portalPageDataFn({ data: "/portal/doctor" });
		expect(home).toEqual({ status: "ok", data: null });
		const patients = await portalPageDataFn({ data: "/portal/doctor/patients" });
		expect(patients.status).toBe("ok");
		if (patients.status === "ok") expect(Array.isArray(patients.data)).toBe(true);
		const consults = await portalPageDataFn({ data: "/portal/doctor/consultations" });
		expect(consults.status).toBe("ok");
		if (consults.status === "ok") expect(Array.isArray(consults.data)).toBe(true);
		// Wildcard record pages: the `new` subpaths resolve to form views,
		// malformed/unknown ids fail the guard → notfound.
		const patientNew = await portalPageDataFn({ data: "/portal/doctor/patients/new" });
		expect(patientNew).toEqual({ status: "ok", data: { view: "new" } });
		const consultNew = await portalPageDataFn({
			data: "/portal/doctor/consultations/new",
		});
		expect(consultNew.status).toBe("ok");
		if (consultNew.status === "ok") {
			expect((consultNew.data as { view: string }).view).toBe("new");
		}
		expect(await portalPageDataFn({ data: "/portal/doctor/patients/abc" })).toEqual({
			status: "notfound",
		});
		expect(await portalPageDataFn({ data: "/portal/doctor/patients/999999" })).toEqual({
			status: "notfound",
		});
		expect(await portalPageDataFn({ data: "/portal/doctor/consultations/999999" })).toEqual({
			status: "notfound",
		});
		// The account pages mount inside the portals too: the chooser
		// lists the account's profiles under the acting doctor, and the
		// doctor's own secretaries list comes back under the session
		// principal (empty here — the fixture doctor has none).
		const chooser = await portalPageDataFn({ data: "/portal/doctor/switch-doctor" });
		expect(chooser.status).toBe("ok");
		if (chooser.status === "ok") {
			const d = chooser.data as {
				profiles: readonly { doctorId: number; role: string }[];
				activeDoctorId: number | null;
			};
			expect(d.profiles.map((p) => p.role)).toEqual(["owner"]);
			expect(d.activeDoctorId).toBe(d.profiles[0]?.doctorId);
		}
		expect(await portalPageDataFn({ data: "/portal/doctor/secretaries" })).toEqual({
			status: "ok",
			data: [],
		});
		// A doctor-only account satisfies neither the secretary audience
		// nor the hybrid patient rule (it has a doctor profile and no
		// active patient link): the split holds on both sides.
		expect(await portalPageDataFn({ data: "/portal/secretary" })).toEqual({
			status: "notfound",
		});
		expect(await portalPageDataFn({ data: "/portal/patient" })).toEqual({
			status: "notfound",
		});
		// Unknown instance ids and paths under them still 404.
		expect(await portalPageDataFn({ data: "/portal/nope" })).toEqual({ status: "notfound" });
		expect(await portalPageDataFn({ data: "/portal/doctor/nope" })).toEqual({
			status: "notfound",
		});
	});

	it("platform page data reports notfound for a disabled plugin", async () => {
		serverFnRequestHeaders.current = new Headers({ cookie });
		const page: PanelPage = {
			id: "test.disabled",
			path: "/platform/test-disabled",
			component: () => null,
			loader: () => Effect.succeed("never"),
		};
		const pages = portalPages as unknown as Map<string, { page: PanelPage; pluginId: string }>;
		// platform.* plugins are system:true — isEnabled ignores
		// rows for them, so the disable probe needs a disableable owner.
		pages.set(page.path, { page, pluginId: "consultations.services" });
		// Direct row write: the dep invariant lives in PluginStates.setEnabled
		// and the gate only reads the row.
		await db
			.insert(pluginState)
			.values({ pluginId: "consultations.services", enabled: false, updatedAt: new Date() });
		try {
			expect(await portalPageDataFn({ data: page.path })).toEqual({ status: "notfound" });
		} finally {
			pages.delete(page.path);
			await db.delete(pluginState).where(eq(pluginState.pluginId, "consultations.services"));
		}
	});

	it("app page data fn serves public pages to anonymous callers", async () => {
		serverFnRequestHeaders.current = new Headers();
		const page: Page = {
			id: "test.app",
			path: "/test-app-page",
			component: () => null,
			loader: () => Effect.succeed("public"),
		};
		const pages = appPages as unknown as Map<
			string,
			{ page: Page; pluginId: string; context?: string }
		>;
		pages.set(page.path, { page, pluginId: "platform.routes", context: "app" });
		try {
			expect(await appPageDataFn({ data: page.path })).toEqual({
				status: "ok",
				data: "public",
			});
			// Shell isolation: the console fn never serves app paths and
			// the app fn never serves console paths.
			expect(await portalPageDataFn({ data: page.path })).toEqual({ status: "notfound" });
			expect(await appPageDataFn({ data: "/platform/patients" })).toEqual({
				status: "notfound",
			});
			// Signed-in callers get the same result — effects then run
			// under runAs (Principal bound) instead of run.
			serverFnRequestHeaders.current = new Headers({ cookie });
			expect(await appPageDataFn({ data: page.path })).toEqual({
				status: "ok",
				data: "public",
			});
			serverFnRequestHeaders.current = new Headers();
			// An entry whose context disagrees with the requested shell
			// is refused even when the path is registered.
			pages.set("/test-mismatch", {
				page: { ...page, path: "/test-mismatch" },
				pluginId: "platform.routes",
				context: "portal",
			});
			expect(await appPageDataFn({ data: "/test-mismatch" })).toEqual({ status: "notfound" });
			pages.delete("/test-mismatch");
		} finally {
			pages.delete(page.path);
		}
	});

	it("appPageDataFn forwards parsed search to the page loader", async () => {
		serverFnRequestHeaders.current = new Headers();
		const page: Page = {
			id: "test.app-search",
			path: "/test-app-search",
			component: () => null,
			loader: (path, search) => Effect.succeed({ path, search }),
		};
		const pages = appPages as unknown as Map<
			string,
			{ page: Page; pluginId: string; context?: string }
		>;
		pages.set(page.path, { page, pluginId: "platform.routes", context: "app" });
		try {
			// Struct input: the parsed search record reaches loader arg 2.
			expect(await appPageDataFn({ data: { path: page.path, search: { q: "x", n: 2 } } })).toEqual({
				status: "ok",
				data: { path: "/test-app-search", search: { q: "x", n: 2 } },
			});
			// Absent search → undefined second arg.
			expect(await appPageDataFn({ data: { path: page.path } })).toEqual({
				status: "ok",
				data: { path: "/test-app-search", search: undefined },
			});
			// Malformed search (non-record) degrades to undefined.
			expect(await appPageDataFn({ data: { path: page.path, search: "q=x" as never } })).toEqual({
				status: "ok",
				data: { path: "/test-app-search", search: undefined },
			});
			// Legacy bare-string input keeps working.
			expect(await appPageDataFn({ data: page.path })).toEqual({
				status: "ok",
				data: { path: "/test-app-search", search: undefined },
			});
		} finally {
			pages.delete(page.path);
		}
	});

	it("app page data fn reports notfound for a disabled plugin", async () => {
		serverFnRequestHeaders.current = new Headers();
		const page: Page = {
			id: "test.app-disabled",
			path: "/test-app-disabled",
			component: () => null,
			loader: () => Effect.succeed("never"),
		};
		const pages = appPages as unknown as Map<
			string,
			{ page: Page; pluginId: string; context?: string }
		>;
		// platform.* plugins are system:true — isEnabled ignores
		// rows for them, so the disable probe needs a disableable owner.
		pages.set(page.path, { page, pluginId: "consultations.services", context: "app" });
		await db
			.insert(pluginState)
			.values({ pluginId: "consultations.services", enabled: false, updatedAt: new Date() });
		try {
			expect(await appPageDataFn({ data: page.path })).toEqual({ status: "notfound" });
		} finally {
			pages.delete(page.path);
			await db.delete(pluginState).where(eq(pluginState.pluginId, "consultations.services"));
		}
	});

	it("page data gates at package granularity: one disabled id keeps the package live", async () => {
		const adminCookie = await signIn("platform-admin@ktb.test");
		serverFnRequestHeaders.current = new Headers({ cookie: adminCookie });
		// /platform is owned by dashboard.panel; the dashboard package's
		// other member is dashboard.chrome. Disabling ONLY the owning id
		// leaves the package live — the same contract the CQRS gate and
		// the route early gates apply.
		const dashboardIds = plugins.filter((p) => p.pkg === "dashboard").map((p) => p.id);
		expect(dashboardIds).toContain("dashboard.panel");
		const disable = (ids: readonly string[]) =>
			db
				.insert(pluginState)
				.values(ids.map((pluginId) => ({ pluginId, enabled: false, updatedAt: new Date() })));
		const restore = (ids: readonly string[]) =>
			Promise.all(
				ids.map((pluginId) => db.delete(pluginState).where(eq(pluginState.pluginId, pluginId))),
			);
		try {
			await disable(["dashboard.panel"]);
			expect((await portalPageDataFn({ data: "/platform" })).status).toBe("ok");
			// Every member id off → the package's pages 404 like
			// unregistered paths.
			await disable(dashboardIds.filter((id) => id !== "dashboard.panel"));
			expect(await portalPageDataFn({ data: "/platform" })).toEqual({ status: "notfound" });
		} finally {
			await restore(dashboardIds);
		}
		expect((await portalPageDataFn({ data: "/platform" })).status).toBe("ok");
	});

	it("pluginEnabledFn gates plugin file/api routes at package granularity", async () => {
		const patientIds = plugins.filter((p) => p.pkg === "patients").map((p) => p.id);
		expect(patientIds).toContain("patients.routes");
		const disable = (ids: readonly string[]) =>
			db
				.insert(pluginState)
				.values(ids.map((pluginId) => ({ pluginId, enabled: false, updatedAt: new Date() })));
		const restore = (ids: readonly string[]) =>
			Promise.all(
				ids.map((pluginId) => db.delete(pluginState).where(eq(pluginState.pluginId, pluginId))),
			);
		try {
			expect(await pluginEnabledFn({ data: "patients.routes" })).toBe(true);
			// Disabling the gate id itself keeps the route live while a
			// package sibling stays enabled.
			await disable(["patients.routes"]);
			expect(await pluginEnabledFn({ data: "patients.routes" })).toBe(true);
			await disable(patientIds.filter((id) => id !== "patients.routes"));
			expect(await pluginEnabledFn({ data: "patients.routes" })).toBe(false);
		} finally {
			await restore(patientIds);
		}
		// Unknown ids keep the per-id check — unknown counts as enabled.
		expect(await pluginEnabledFn({ data: "no.such.plugin" })).toBe(true);
	});

	it("notifications fns list, count and mark read for the session user", async () => {
		serverFnRequestHeaders.current = new Headers();
		expect(await listMyNotificationsFn()).toEqual([]);
		expect(await countMyUnreadNotificationsFn()).toBe(0);

		serverFnRequestHeaders.current = new Headers({ cookie });
		// PatientCreated → a persisted notification via the event bus.
		await newPatient("Notificada");
		const list = await listMyNotificationsFn();
		expect(list.some((n) => n.title === "Patient created")).toBe(true);
		const unread = await countMyUnreadNotificationsFn();
		expect(unread).toBeGreaterThan(0);

		const target = list.find((n) => n.title === "Patient created")!;
		expect(await markMyNotificationsReadFn({ data: [Number(target.id)] })).toBe(true);
		expect(await countMyUnreadNotificationsFn()).toBe(unread - 1);

		expect(await markAllMyNotificationsReadFn()).toBe(true);
		expect(await countMyUnreadNotificationsFn()).toBe(0);
		// Ids that aren't yours are ignored, not errors.
		expect(await markMyNotificationsReadFn({ data: [999999] })).toBe(true);
	});

	it("boundTenantFn reports the request's tenant for chrome role gates", async () => {
		serverFnRequestHeaders.current = new Headers();
		expect(await boundTenantFn()).toBeNull();

		// Dedicated user: a clinic membership must not leak into the
		// other tests' personal scope.
		const tenantCookie = await signIn("fns-tenant@x.com");
		serverFnRequestHeaders.current = new Headers({ cookie: tenantCookie });
		const me = await getSessionUserFn();
		expect(me?.id).toBeTruthy();
		// No membership → personal scope.
		expect(await boundTenantFn()).toBeNull();

		const [tenant] = await db
			.insert(groups)
			.values({
				name: "Bound Tenant",
				slug: "bound-tenant-fn",
				kind: "clinic",
				meta: null,
				createdAt: new Date(),
				updatedAt: new Date(),
			})
			.returning();
		await db.insert(groupMembers).values({
			groupId: tenant!.id,
			memberKind: "user",
			memberId: me!.id,
			role: "admin",
			createdAt: new Date(),
		});
		// Exactly one membership → the resolver's default pick binds it.
		expect(await boundTenantFn()).toEqual({ id: tenant!.id, role: "admin", roleRank: 2 });
	});
});
