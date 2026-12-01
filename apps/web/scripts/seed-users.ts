// Local dev seed: creates one dev account per profile kind through
// better-auth so passwords are hashed properly. Emails are marked
// verified (no inbox in dev). Profiles are derived from links, so each
// account gets the link that makes it what it is:
//
//   admin@ktb.test     doctor (own profile) — platform admin when listed
//                      in PLATFORM_ADMIN_EMAILS (apps/web/.env.local)
//   user@ktb.test      doctor (own profile) — never platform admin
//   secretary@ktb.test secretary acting for user@ktb.test
//   patient@ktb.test   patient portal, "self" on a record of user@ktb.test
//   guardian@ktb.test  patient portal, "guardian" of a child record of
//                      user@ktb.test
//
// Idempotent — existing emails are skipped, missing links are filled in.
//
//   bun run db:seed                 # uses defaults below (workerd local D1)
//   SEED_PASSWORD=… bun run db:seed # override the shared password
//   bun run db:seed -- --demo       # also seed the walkthrough caseload
//                                   # for admin@ktb.test: 10 synthetic
//                                   # patients and 11 authored pt-BR
//                                   # consultations (seed-demo-data.ts)
//   bun run db:seed -- --sqlite     # dev:node target instead: the SQLite
//                                   # file at DATABASE_URL (default
//                                   # ./data/app.db), migrations applied
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { getPlatformProxy } from "wrangler";

import { and, eq } from "drizzle-orm";

import { type DbClient } from "@physal/framework/db";
import { makeDb } from "@ktb/app-db/db";
import { makeSqliteDatabase } from "@physal/framework/db-sqlite";
import { consultations, patientAccess, patients, user } from "@ktb/app-db/schema";
import { HeuristicExtractor } from "@ktb/anamnesis";
import { PTBR_CONSULTATIONS } from "@ktb/eval-consultation/ptbr";
import { makeAuth } from "@physal/framework/auth-better";
import { ensureDoctorProfile } from "@ktb/doctors";
import { assignSubject, createRole, setRolePermission } from "@physal/framework/rbac-plugin";
import { roles } from "@physal/framework/rbac-plugin/schema";
import { writeRelationTuple } from "@physal/framework/rbac";
import { inviteSecretary } from "@ktb/secretaries";
import type { PatientAccessRelation } from "@ktb/patient-access/schema";

import { DEMO_CONSULTATIONS, DEMO_PATIENTS } from "./seed-demo-data.ts";

const PASSWORD = process.env.SEED_PASSWORD ?? "dev-password-123";
const USERS = [
	{ email: "admin@ktb.test", name: "Admin" },
	{ email: "user@ktb.test", name: "User" },
	{ email: "secretary@ktb.test", name: "Secretary" },
	{ email: "patient@ktb.test", name: "Patient" },
	{ email: "guardian@ktb.test", name: "Guardian" },
	{ email: "validator@ktb.test", name: "Validator" },
] as const;
type SeedEmail = (typeof USERS)[number]["email"];

/** The patient record `name` owned by `ownerId`, created on first call. */
const ensurePatient = async (
	db: DbClient,
	ownerId: string,
	fields: { readonly name: string; readonly email: string | null; readonly birthDate: string },
): Promise<number> => {
	const [existing] = await db
		.select({ id: patients.id })
		.from(patients)
		.where(and(eq(patients.ownerId, ownerId), eq(patients.name, fields.name)));
	let id = existing?.id;
	if (id === undefined) {
		const [row] = await db
			.insert(patients)
			.values({ ownerId, ...fields, createdAt: new Date() })
			.returning({ id: patients.id });
		id = row!.id;
	}
	// record authz reads the `owner` relation tuple, not
	// patients.owner_id — upsert it for seeded rows too (rows created
	// before the tuple write shipped have none).
	await writeRelationTuple(db, {
		objectType: "patient",
		objectId: String(id),
		relation: "owner",
		subjectKind: "user",
		subjectId: ownerId,
	});
	return id;
};

const grantPatientAccess = (
	db: DbClient,
	input: {
		readonly patientId: number;
		readonly userId: string;
		readonly relation: PatientAccessRelation;
		readonly grantedBy: string;
	},
) =>
	db
		.insert(patientAccess)
		.values({
			...input,
			status: "active",
			source: "invite",
			createdAt: new Date(),
			updatedAt: new Date(),
		})
		.onConflictDoNothing();

// Two targets: the default is the workerd local D1 (what `bun run dev`
// reads); --sqlite / SEED_SQLITE=1 seeds the dev:node SQLite file
// instead, so `bun run dev:node` gets the same accounts.
const useSqlite = process.env.SEED_SQLITE === "1" || process.argv.includes("--sqlite");
const MIGRATIONS_DIR = resolve(
	dirname(fileURLToPath(import.meta.url)),
	"../../../packages/app-db/drizzle",
);

let db: DbClient;
let dispose: () => Promise<void> = async () => {};
let authEnv: Record<string, unknown> = {};
if (useSqlite) {
	db = makeDb(
		makeSqliteDatabase({
			filename: process.env.DATABASE_URL ?? "./data/app.db",
			migrate: MIGRATIONS_DIR,
		}),
	);
	authEnv = process.env;
} else {
	const proxy = await getPlatformProxy({
		configPath: "wrangler.jsonc",
		remoteBindings: false,
	});
	db = makeDb(proxy.env.DB as D1Database);
	dispose = proxy.dispose;
	authEnv = proxy.env as Record<string, unknown>;
}
try {
	const auth = makeAuth(db, {
		secret: authEnv.BETTER_AUTH_SECRET as string | undefined,
		baseURL: authEnv.BETTER_AUTH_URL as string | undefined,
	});
	const ids = {} as Record<SeedEmail, string>;
	for (const u of USERS) {
		try {
			await auth.api.signUpEmail({ body: { ...u, password: PASSWORD } });
			console.log(`[seed] created ${u.email}`);
		} catch (e) {
			const msg = e instanceof Error ? e.message : String(e);
			if (/already exists|already taken|duplicate/i.test(msg)) {
				console.log(`[seed] ${u.email} already exists — skipped`);
			} else {
				throw e;
			}
		}
		const [account] = await db
			.update(user)
			.set({ emailVerified: true })
			.where(eq(user.email, u.email))
			.returning({ id: user.id });
		ids[u.email] = account!.id;
	}

	await ensureDoctorProfile(db, ids["admin@ktb.test"], "Admin");
	const doctorId = ids["user@ktb.test"];
	const doctor = await ensureDoctorProfile(db, doctorId, "User");

	await inviteSecretary(db, {
		doctorId: doctor.id,
		email: "secretary@ktb.test",
		invitedBy: doctorId,
	});

	const patientRecord = await ensurePatient(db, doctorId, {
		name: "Patient",
		email: "patient@ktb.test",
		birthDate: "1990-01-01",
	});
	await grantPatientAccess(db, {
		patientId: patientRecord,
		userId: ids["patient@ktb.test"],
		relation: "self",
		grantedBy: doctorId,
	});
	const childRecord = await ensurePatient(db, doctorId, {
		name: "Child of Guardian",
		email: null,
		birthDate: "2018-01-01",
	});
	await grantPatientAccess(db, {
		patientId: childRecord,
		userId: ids["guardian@ktb.test"],
		relation: "guardian",
		grantedBy: doctorId,
	});

	// one demo-ready consultation for the judge walkthrough —
	// authored pt-BR synthetic dialogue lifted verbatim from the
	// eval cohort (@ktb/eval-consultation/ptbr), never generated prose.
	// The anamnesis comes from the app's own deterministic fallback
	// extractor so the stored shape matches a real save, and the row
	// carries synthetic=true like every other corpus-generated consult.
	// Idempotent: the transcript is content-stable, so a row already
	// holding it is left untouched.
	const DEMO_CONSULT_SLUG = "gp-lombalgia-03";
	const demoConsult = PTBR_CONSULTATIONS.find((c) => c.slug === DEMO_CONSULT_SLUG)!;
	const SPEAKER_LABEL = { doctor: "Médico", patient: "Paciente" } as const;
	const demoTranscript = demoConsult.turns
		.map((t) => `${SPEAKER_LABEL[t.speaker]}: ${t.text}`)
		.join("\n");
	const [existingConsult] = await db
		.select({ id: consultations.id })
		.from(consultations)
		.where(and(eq(consultations.userId, doctorId), eq(consultations.transcript, demoTranscript)));
	if (existingConsult === undefined) {
		const extractor = new HeuristicExtractor();
		const now = new Date();
		const [row] = await db
			.insert(consultations)
			.values({
				userId: doctorId,
				patientId: patientRecord,
				transcript: demoTranscript,
				anamnesis: JSON.stringify(await extractor.extract(demoTranscript)),
				engine: extractor.name,
				source: "browser",
				status: "done",
				consentAt: now,
				synthetic: true,
				createdAt: now,
			})
			.returning({ id: consultations.id });
		// Same owner-tuple write the service layer performs on create —
		// record authz reads relation_tuples, not consultations.user_id.
		await writeRelationTuple(db, {
			objectType: "consultation",
			objectId: String(row!.id),
			relation: "owner",
			subjectKind: "user",
			subjectId: doctorId,
		});
		console.log(`[seed] consultation #${row!.id} (${DEMO_CONSULT_SLUG}) for user@ktb.test`);
	} else {
		console.log(`[seed] demo consultation #${existingConsult.id} already exists — skipped`);
	}

	// Eval validator: the validator login is a regular user
	// carrying the eval-validator role → the eval.validator grant. No
	// bypass — the same RBAC path the admin UI uses.
	const [existingRole] = await db
		.select({ id: roles.id })
		.from(roles)
		.where(eq(roles.name, "eval-validator"));
	const roleId =
		existingRole?.id ??
		(await createRole(db, {
			name: "eval-validator",
			description: "Reviews persona cohorts and runs evals",
		}))!.id;
	// The login router sends 0-profile accounts to the patient portal —
	// the validator needs a doctor profile to reach the console.
	await ensureDoctorProfile(db, ids["validator@ktb.test"], "Validator");
	await setRolePermission(db, {
		roleId,
		resource: "eval",
		action: "validator",
		effect: "allow",
	});
	await assignSubject(db, {
		subjectKind: "user",
		subjectId: ids["validator@ktb.test"],
		roleId,
		grantedBy: ids["admin@ktb.test"],
	});
	console.log("[seed] validator@ktb.test has the eval-validator role");

	// Walkthrough caseload (--demo / SEED_DEMO=1): populated patient and
	// consultation lists for the admin doctor. Same raw-row + owner-tuple
	// writes as the single demo consultation above, same deterministic
	// extractor, synthetic=true throughout. Idempotent by patient name
	// and by transcript content.
	if (process.env.SEED_DEMO === "1" || process.argv.includes("--demo")) {
		const adminId = ids["admin@ktb.test"];
		const extractor = new HeuristicExtractor();
		const patientIds = new Map<string, number>();
		for (const p of DEMO_PATIENTS) {
			const id = await ensurePatient(db, adminId, {
				name: p.name,
				email: p.email,
				birthDate: p.birthDate,
			});
			await db
				.update(patients)
				.set({
					gender: p.gender,
					phone: p.phone,
					preferredLanguage: "pt-BR",
					addressLine: p.addressLine,
					addressNumber: p.addressNumber,
					district: p.district,
					city: p.city,
					state: p.state,
					postalCode: p.postalCode.replace(/\D/g, ""),
					country: "BR",
					nationality: "BR",
					motherName: p.motherName,
					maritalStatus: p.maritalStatus,
					emergencyContactName: p.emergencyContactName,
					emergencyContactRelationship: p.emergencyContactRelationship,
					emergencyContactPhone: p.emergencyContactPhone,
					synthetic: true,
				})
				.where(eq(patients.id, id));
			patientIds.set(p.key, id);
		}
		let created = 0;
		for (const c of DEMO_CONSULTATIONS) {
			const consult = PTBR_CONSULTATIONS.find((x) => x.slug === c.slug)!;
			const transcript = consult.turns
				.map((t) => `${SPEAKER_LABEL[t.speaker]}: ${t.text}`)
				.join("\n");
			const [existing] = await db
				.select({ id: consultations.id })
				.from(consultations)
				.where(and(eq(consultations.userId, adminId), eq(consultations.transcript, transcript)));
			if (existing !== undefined) continue;
			const at = new Date();
			at.setDate(at.getDate() - c.daysAgo);
			at.setHours(c.hour, c.minute, 0, 0);
			const [row] = await db
				.insert(consultations)
				.values({
					userId: adminId,
					patientId: patientIds.get(c.patient)!,
					transcript,
					anamnesis: JSON.stringify(await extractor.extract(transcript)),
					engine: extractor.name,
					source: "browser",
					status: "done",
					consentAt: at,
					synthetic: true,
					...(c.transcriptReviewed
						? {
								transcriptReviewedAt: new Date(at.getTime() + 20 * 60_000),
								transcriptReviewedBy: adminId,
							}
						: {}),
					createdAt: at,
				})
				.returning({ id: consultations.id });
			await writeRelationTuple(db, {
				objectType: "consultation",
				objectId: String(row!.id),
				relation: "owner",
				subjectKind: "user",
				subjectId: adminId,
			});
			created++;
		}
		console.log(
			`[seed] demo caseload for admin@ktb.test: ${DEMO_PATIENTS.length} patients, ${created} new consultation(s)`,
		);
	}

	console.log(`[seed] password for all: ${PASSWORD}`);
} finally {
	await dispose();
}
