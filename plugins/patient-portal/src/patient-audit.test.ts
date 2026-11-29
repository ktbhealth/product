import { describe, expect, it } from "vitest";

import { Audit } from "@physal/framework/audit";
import { Db } from "@physal/framework/db";
import { PatientAuditAccess } from "@ktb/patient-access";
import { makeTestDb } from "@ktb/app-db/testing";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";

import { PatientAudit, PatientAuditLive } from "./patient-audit.ts";

// admin_audit + consultations fixtures. created_at is epoch-ms
// (timestamp_ms); consultations.created_at is epoch-seconds.
const FIXTURE_SQL = `
INSERT INTO consultations (id, patient_id, transcript, created_at) VALUES
	(10, 1, 'live consult', 0),
	(11, 2, 'other patient', 0);
INSERT INTO admin_audit (actor_user_id, actor_email, action, target_type, target_id, detail, created_at) VALUES
	('doc1', 'doc@x.com', 'patients.view', 'patient', '1', NULL, 1000),
	('doc1', 'doc@x.com', 'consultations.view', 'consultation', '10', NULL, 2000),
	('doc2', NULL, 'consultations.delete', 'consultation', '999', '{"patientId":1}', 3000),
	('sys', NULL, 'patients.view', 'patient', '999', 'not-json{', 4000),
	(NULL, NULL, 'system.ping', NULL, NULL, NULL, 5000);
`;

type AuditService = PatientAudit["Service"];

const makeRuntime = (
	db: ReturnType<typeof makeTestDb>["db"],
	opts: { audit?: boolean; canView?: (patientId: number) => boolean } = {},
) => {
	const { audit = true, canView = () => true } = opts;
	const access = Layer.succeed(PatientAuditAccess, {
		canView: (patientId: number) => Effect.succeed(canView(patientId)),
	});
	const auditLayer = audit ? Layer.succeed(Audit, {} as never) : Layer.empty;
	// serviceOption resolves against the CALLER's context, so the dep
	// services must be in the runtime — not only inside the layer build.
	return ManagedRuntime.make(
		Layer.mergeAll(
			PatientAuditLive.pipe(
				Layer.provide(Layer.mergeAll(Layer.succeed(Db, db), access, auditLayer)),
			),
			access,
			auditLayer,
		),
	);
};

const call = (
	runtime: ManagedRuntime.ManagedRuntime<PatientAudit, never>,
	f: (audit: AuditService) => Effect.Effect<unknown, unknown>,
) => runtime.runPromise(Effect.flatMap(PatientAudit, f));

describe("PatientAuditLive", () => {
	it("lists only the patient's own audit rows, newest first", async () => {
		const t = makeTestDb(FIXTURE_SQL);
		const runtime = makeRuntime(t.db);
		try {
			const page = (await call(runtime, (audit) => audit.patientList({ patientId: 1 }))) as {
				total: number;
				entries: { action: string }[];
			};
			expect(page.total).toBe(3);
			expect(page.entries.map((e) => e.action)).toEqual([
				"consultations.delete",
				"consultations.view",
				"patients.view",
			]);
			const other = (await call(runtime, (audit) => audit.patientList({ patientId: 2 }))) as {
				total: number;
			};
			expect(other.total).toBe(0);
		} finally {
			await runtime.dispose();
			t.close();
		}
	});

	it("applies list filters: group, actor buckets, targetType, q, since/until, paging", async () => {
		const t = makeTestDb(FIXTURE_SQL);
		const runtime = makeRuntime(t.db);
		try {
			const list = (opts: Parameters<AuditService["patientList"]>[0]) =>
				call(runtime, (audit) => audit.patientList(opts)) as Promise<{
					total: number;
					limit: number;
					offset: number;
					entries: { action: string }[];
				}>;

			const byGroup = await list({ patientId: 1, actionGroup: "consultations" });
			expect(byGroup.entries.map((e) => e.action)).toEqual([
				"consultations.delete",
				"consultations.view",
			]);

			// actionGroup stripped to nothing by likeTerm → no group filter.
			const strippedGroup = await list({ patientId: 1, actionGroup: "%%" });
			expect(strippedGroup.total).toBe(3);

			const actorNull = await list({ patientId: 1, actor: null });
			expect(actorNull.total).toBe(0);

			const actorString = await list({ patientId: 1, actor: "doc@x.com" });
			expect(actorString.total).toBe(2);

			// actor_user_id fallback: doc2's row has NULL actor_email.
			const actorUid = await list({ patientId: 1, actor: "doc2" });
			expect(actorUid.entries.map((e) => e.action)).toEqual(["consultations.delete"]);

			const targetNull = await list({ patientId: 1, targetType: null });
			expect(targetNull.total).toBe(0);

			const targetPatient = await list({ patientId: 1, targetType: "patient" });
			expect(targetPatient.entries.map((e) => e.action)).toEqual(["patients.view"]);

			const byQ = await list({ patientId: 1, q: "patients.view" });
			expect(byQ.entries.map((e) => e.action)).toEqual(["patients.view"]);

			// LIKE metacharacters are stripped — "patients%view" probes the
			// literal "patientsview", matching nothing.
			const stripped = await list({ patientId: 1, q: "patients%view" });
			expect(stripped.total).toBe(0);

			const windowed = await list({ patientId: 1, since: 1500, until: 3500 });
			expect(windowed.entries.map((e) => e.action)).toEqual([
				"consultations.delete",
				"consultations.view",
			]);

			const paged = await list({ patientId: 1, limit: 1, offset: 1 });
			expect(paged.total).toBe(3);
			expect(paged.entries).toHaveLength(1);
			expect(paged.entries[0]?.action).toBe("consultations.view");

			const clamped = await list({ patientId: 1, limit: 0, offset: -5 });
			expect(clamped.limit).toBe(1);
			expect(clamped.offset).toBe(0);
			expect(clamped.entries).toHaveLength(1);
		} finally {
			await runtime.dispose();
			t.close();
		}
	});

	it("returns patient-scoped facets", async () => {
		const t = makeTestDb(FIXTURE_SQL);
		const runtime = makeRuntime(t.db);
		try {
			const facets = (await call(runtime, (audit) => audit.patientFacets({ patientId: 1 }))) as {
				actionGroups: string[];
				actors: (string | null)[];
				targetTypes: (string | null)[];
			};
			expect(facets.actionGroups).toEqual(["consultations", "patients"]);
			expect(facets.targetTypes).toEqual(["consultation", "patient"]);
			expect(facets.actors).toContain("doc@x.com");
		} finally {
			await runtime.dispose();
			t.close();
		}
	});

	it("fails closed with Forbidden when the audit plugin is absent", async () => {
		const t = makeTestDb(FIXTURE_SQL);
		const runtime = makeRuntime(t.db, { audit: false });
		try {
			await expect(
				call(runtime, (audit) => audit.patientList({ patientId: 1 })),
			).rejects.toMatchObject({ _tag: "Forbidden" });
		} finally {
			await runtime.dispose();
			t.close();
		}
	});

	it("fails closed when PatientAuditAccess is absent or denies", async () => {
		const t = makeTestDb(FIXTURE_SQL);
		const noAccess = ManagedRuntime.make(
			Layer.mergeAll(
				PatientAuditLive.pipe(
					Layer.provide(Layer.mergeAll(Layer.succeed(Db, t.db), Layer.succeed(Audit, {} as never))),
				),
				Layer.succeed(Audit, {} as never),
			),
		);
		try {
			await expect(
				call(noAccess, (audit) => audit.patientList({ patientId: 1 })),
			).rejects.toMatchObject({ _tag: "Forbidden" });
		} finally {
			await noAccess.dispose();
		}
		const denied = makeRuntime(t.db, { canView: () => false });
		try {
			await expect(
				call(denied, (audit) => audit.patientFacets({ patientId: 1 })),
			).rejects.toMatchObject({ _tag: "Forbidden" });
		} finally {
			await denied.dispose();
			t.close();
		}
	});
});
