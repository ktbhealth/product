import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { asc, desc, eq, inArray, type SQL } from "drizzle-orm";
import { physical } from "@tanstack/virtual-file-routes";
import { UsersIcon } from "lucide-react";

import { apiExposureContribution, defineApiExposure } from "@physal/framework/api";
import { audit, auditServicesPlugin } from "@physal/framework/audit";
import { Db, tx, type DbClient } from "@physal/framework/db";
import { patientDocuments, patients, user as users } from "@ktb/app-db/schema";
import {
	assertCollectionDef,
	DocumentStore,
	documentCollectionContribution,
} from "@physal/framework/document-store";
import { definePlugin, type Plugin } from "@physal/framework/kernel";
import {
	notificationIngestion,
	notificationIngestMessages,
} from "@physal/framework/notifications-port";
import { viewDefContribution, defineView } from "@physal/framework/views";
import { defineWizard, wizardDefContribution, WizardHooks } from "@physal/framework/wizards";
import { Command, EventBus, Query } from "@effect-server-utils/cqrs";
import {
	PatientCascadeCommands,
	PatientCreated,
	PatientDeleted,
	PatientRecordConsultationsQueries,
	PatientsCommands,
	PatientsQueries,
} from "./api.ts";
import {
	INTAKE_COLLECTION,
	INTAKE_SUBMIT_HOOK,
	INTAKE_WIZARD_ID,
	intakeCollection,
	intakeExposure,
	intakeSubmissionFromAnswers,
	intakeView,
	intakeWizard,
} from "./intake.ts";
import { PatientsPlatformPage } from "./platform-page.tsx";
import { PatientsDashboardStats } from "./views/PatientsDashboard.tsx";
import {
	PlatformAdmin,
	platformAdminPlugin,
	platformPanelPlugin,
	type PlatformAdminShape,
} from "@physal/framework/platform";
import { routeContribution } from "@physal/framework/platform/routes";
import { Forbidden, Principal, requirePrincipalUser } from "@physal/framework/authz";
import {
	deleteRelationTuples,
	Permissions,
	writeRelationTuple,
	type PermissionsShape,
} from "@physal/framework/rbac";
import { rbacServicesPlugin } from "@physal/framework/rbac-plugin";
import {
	tenantIdAccessible,
	tenantRowScope,
	Tenant,
	tenantScopeId,
} from "@physal/framework/tenant";
import { requireCipheredWhenZk, vaultServicesPlugin } from "@physal/framework/vault";
import {
	isPatientDocumentType,
	PATIENT_DOCUMENT_KEYS,
	PATIENT_DOCUMENT_TYPES,
	TEXT_FIELDS,
	type PatientDocumentType,
	type PatientFields,
	type PatientIdentifiers,
} from "./record.ts";

type PatientRow = typeof patients.$inferSelect;

/**
 * A patient as the app reads it: the `patients` row plus its documents
 * (`patient_documents`) flattened into one field per kind — `cpf`,
 * `cns`, `passport` — null where the record has none. Storage is one
 * row per document; this read model keeps every consumer (views, PDF,
 * interop exports) on plain fields.
 */
export type Patient = PatientRow & PatientIdentifiers;

const noIdentifiers = (): PatientIdentifiers =>
	Object.fromEntries(PATIENT_DOCUMENT_KEYS.map((type) => [type, null])) as PatientIdentifiers;

/**
 * Attach each row's documents. One query for the whole set, joined on
 * the same condition that selected the rows — never an id list, which
 * would run into D1's bound-parameter limit on a large register.
 */
async function withIdentifiers<R extends { readonly id: number }>(
	db: DbClient,
	rows: readonly R[],
	where?: SQL,
): Promise<(R & PatientIdentifiers)[]> {
	if (rows.length === 0) return [];
	const documents = await db
		.select({
			patientId: patientDocuments.patientId,
			type: patientDocuments.type,
			number: patientDocuments.number,
		})
		.from(patientDocuments)
		.innerJoin(patients, eq(patientDocuments.patientId, patients.id))
		.where(where);
	const byPatient = new Map<number, PatientIdentifiers>();
	for (const document of documents) {
		// A type this build does not know (written by a newer one) is not
		// part of the read model.
		if (!isPatientDocumentType(document.type)) continue;
		const identifiers = byPatient.get(document.patientId) ?? noIdentifiers();
		identifiers[document.type] = document.number;
		byPatient.set(document.patientId, identifiers);
	}
	return rows.map((row) => ({
		...row,
		...(byPatient.get(row.id) ?? noIdentifiers()),
	}));
}

/** Split validated record fields into the `patients` columns and the
 * document rows — one per identifier the record actually has. */
const splitFields = (fields: PatientFields) => {
	const row: Partial<PatientFields> = { ...fields };
	const identifiers = noIdentifiers();
	const documents: {
		type: PatientDocumentType;
		country: string | null;
		number: string;
	}[] = [];
	for (const type of PATIENT_DOCUMENT_KEYS) {
		const number = fields[type];
		delete row[type];
		identifiers[type] = number;
		if (number !== null) {
			documents.push({
				type,
				country: PATIENT_DOCUMENT_TYPES[type].country,
				number,
			});
		}
	}
	return {
		row: row as Omit<PatientFields, PatientDocumentType>,
		identifiers,
		documents,
	};
};

/** Admin-console row: patient plus the owning user's display fields. */
export interface AdminPatientRow extends Patient {
	readonly ownerEmail: string | null;
	readonly ownerName: string | null;
}

/**
 * Tenant visibility fence. A patient row is visible to the
 * caller when the `tenantScopeCondition` fence admits it (its
 * `tenant_id` is NULL or in the caller's accessible tenant set —
 * `Tenant`/`TenantAccess`) AND it is either a personal row they own
 * (`owner_id` = caller, `tenant_id` NULL) or a tenant-owned row
 * (`tenant_id` NOT NULL — membership already proved by the fence).
 * In personal scope the accessible set is empty, so this degrades to
 * "own personal rows only".
 */
export const patientScope = (ownerId: string) =>
	tenantRowScope(patients, patients.ownerId, ownerId);

export async function listPatients(db: DbClient, ownerId: string, where?: SQL) {
	const scope = where ?? eq(patients.ownerId, ownerId);
	const rows = await db.select().from(patients).where(scope).orderBy(asc(patients.name));
	return withIdentifiers(db, rows, scope);
}

/** Fetches by id regardless of caller — authz happens in the service. */
export async function getPatient(db: DbClient, id: number) {
	const scope = eq(patients.id, id);
	const rows = await db.select().from(patients).where(scope).limit(1);
	const [patient] = await withIdentifiers(db, rows, scope);
	return patient ?? null;
}

/**
 * Cross-owner listing for the /platform console. Callers MUST have
 * passed the `PlatformAdmin` gate first — this repo function itself is
 * unauthenticated, like the other `*Patients` helpers.
 *
 * Identifiers are fetched per chunk of patient ids (`inArray` scope)
 * rather than unscoped: an unfiltered read transfers every
 * patient_documents row joined to patients on each console load. The
 * chunk stays under D1's 100-bound-parameter cap.
 */
const ADMIN_IDENTIFIER_CHUNK = 90;

export async function listAllPatients(db: DbClient): Promise<AdminPatientRow[]> {
	const rows = await db
		.select({
			patient: patients,
			ownerEmail: users.email,
			ownerName: users.name,
		})
		.from(patients)
		.leftJoin(users, eq(patients.ownerId, users.id))
		.orderBy(desc(patients.id));
	const mapped = rows.map(({ patient, ownerEmail, ownerName }) => ({
		...patient,
		ownerEmail,
		ownerName,
	}));
	const out: AdminPatientRow[] = [];
	for (let i = 0; i < mapped.length; i += ADMIN_IDENTIFIER_CHUNK) {
		const chunk = mapped.slice(i, i + ADMIN_IDENTIFIER_CHUNK);
		out.push(
			...(await withIdentifiers(
				db,
				chunk,
				inArray(
					patientDocuments.patientId,
					chunk.map((row) => row.id),
				),
			)),
		);
	}
	return out;
}

/** Owner-picker options for admin create forms — id + display label. */
export interface OwnerOption {
	readonly id: string;
	readonly label: string;
}

/**
 * User accounts eligible as patient owners. Unauthenticated repo
 * helper — callers MUST pass the `PlatformAdmin` gate first (the
 * `Patients.adminOwners` service method does).
 */
export async function listOwnerOptions(db: DbClient): Promise<OwnerOption[]> {
	const rows = await db
		.select({ id: users.id, email: users.email, name: users.name })
		.from(users)
		.orderBy(asc(users.name));
	return rows.map((r) => ({ id: r.id, label: r.name || r.email || r.id }));
}

/** Owner lookup exposed to other plugins via the `patients.ownerOf`
 * query. `tenantId` lets callers apply tenant visibility. */
export async function getPatientOwnerId(db: DbClient, id: number) {
	const rows = await db
		.select({ ownerId: patients.ownerId, tenantId: patients.tenantId })
		.from(patients)
		.where(eq(patients.id, id))
		.limit(1);
	return rows[0] ?? null;
}

/** Row delete behind the `patients.delete` command — authz happens in
 * the command handler, not here. The documents go in the same batch
 * rather than relying on the foreign key's cascade alone. */
export async function deletePatientRow(db: DbClient, id: number) {
	await tx(db, [
		db.delete(patientDocuments).where(eq(patientDocuments.patientId, id)),
		db.delete(patients).where(eq(patients.id, id)),
	]);
	// the owner tuple mirrors `patients.owner_id` — it has no FK,
	// so the row delete must drop it explicitly.
	await deleteRelationTuples(db, {
		objectType: "patient",
		objectId: String(id),
		relation: "owner",
	});
}

export async function createPatient(
	db: DbClient,
	ownerId: string,
	fields: PatientFields,
	tenantId: number | null = null,
	grantedBy: string | null = null,
) {
	const { row, identifiers, documents } = splitFields(fields);
	const [created] = await db
		.insert(patients)
		.values({ ...row, ownerId, tenantId, createdAt: new Date() })
		.returning();
	if (created === undefined) return null;
	try {
		if (documents.length > 0) {
			await db.insert(patientDocuments).values(
				documents.map((document) => ({
					...document,
					patientId: created.id,
					createdAt: new Date(),
				})),
			);
		}
		// Mirror the patient ownership rule
		// (`patient.*` → `owner_id === principal.userId`) into
		// relation_tuples so the ReBAC layer can answer record-level
		// checks. The tuple is global (tenant_id NULL) — the subject pin
		// to the owner user id is the fence; row tenant visibility stays
		// a separate concern. `grantedBy` is the acting principal when the
		// caller has one (null for system/test writes).
		await writeRelationTuple(db, {
			objectType: "patient",
			objectId: String(created.id),
			relation: "owner",
			subjectKind: "user",
			subjectId: ownerId,
			grantedBy,
		});
	} catch (error) {
		// Compensating rollback: the d1 driver has no interactive
		// transaction, so a mid-write failure would otherwise leave a
		// patient row missing its LGPD identity documents. Each insert
		// is a single atomic statement, so deleting the row (+docs+tuple)
		// restores the pre-call state.
		await deletePatientRow(db, created.id).catch(() => {});
		throw error;
	}
	return { ...created, ...identifiers };
}

/**
 * Replace the record's fields and documents in one tx() (atomic on
 * every dialect), so a failed write never leaves the row and its
 * documents out of step. Callers resolve and authorize the row first —
 * `id` is an existing patient.
 */
export async function updatePatient(db: DbClient, id: number, fields: PatientFields) {
	const { row, identifiers, documents } = splitFields(fields);
	const clear = db.delete(patientDocuments).where(eq(patientDocuments.patientId, id));
	const update = db
		.update(patients)
		.set({ ...row, updatedAt: new Date() })
		.where(eq(patients.id, id))
		.returning();
	const [, [updated]] =
		documents.length === 0
			? await tx(db, [clear, update])
			: await tx(db, [
					clear,
					update,
					db.insert(patientDocuments).values(
						documents.map((document) => ({
							...document,
							patientId: id,
							createdAt: new Date(),
						})),
					),
				]);
	return updated === undefined ? null : { ...updated, ...identifiers };
}

/**
 * Owner-scoped authz that a platform admin may override: regular
 * principals must own the row, allowlisted admins pass either way.
 * Used on read/update/delete so the /platform console can manage
 * cross-owner records through the same code paths as owners.
 */
const orPlatformAdmin = (
	platformAdmin: PlatformAdminShape,
	check: Effect.Effect<void, Forbidden>,
) =>
	check.pipe(
		Effect.catchTag("Forbidden", (err) =>
			// Admin override passes silently; when it also fails, re-raise
			// the original owner-violation error (path stays accurate).
			platformAdmin.requireAdmin().pipe(Effect.catchTag("Forbidden", () => Effect.fail(err))),
		),
	);

/**
 * Row-level authz. Tenant-owned rows (`tenant_id` set) are
 * governed by tenant membership: any member of the row's tenant may
 * read/operate it — `ownerId` stays creator attribution and is NOT an
 * access grant outside the tenant (the creator reaches the row by
 * acting inside the tenant, not from personal scope). Everyone else
 * needs the platform-admin override, which works cross-tenant.
 * Personal rows (`tenant_id` NULL) keep the owner-scoped check as a
 * relation-tuple lookup — `patient:<id>#owner@user:<caller>` — the
 * owner fence, also admitting group/role/wildcard `owner` grants.
 * A missing `Permissions` port (rbac plugin not composed) fails
 * closed with the same `rbac.<type>.<id>.<relation>` path
 * `requireObject` reports.
 */
const authorizePatientRow = (
	platformAdmin: PlatformAdminShape,
	permissions: PermissionsShape | null,
	row: { readonly id: number; readonly tenantId: number | null },
	action: "patient.read" | "patient.update" | "patient.delete",
) =>
	Effect.gen(function* () {
		if (row.tenantId !== null) {
			if (yield* tenantIdAccessible(row.tenantId)) return;
			yield* platformAdmin
				.requireAdmin()
				.pipe(Effect.catchTag("Forbidden", () => Effect.fail(new Forbidden({ path: action }))));
			return;
		}
		const check =
			permissions === null
				? Effect.fail(new Forbidden({ path: `rbac.patient.${row.id}.owner` }))
				: permissions.requireObject("patient", String(row.id), "owner");
		yield* orPlatformAdmin(platformAdmin, check);
	});

/**
 * ZK write gate — delegates to the shared
 * `@physal/vault` check over the record's text fields: under a ZK tenant
 * every populated PII field must already be a `v1.` AEAD envelope (the
 * server never stores plaintext PII there); outside ZK an envelope
 * write is unreadable forever and denied the same way. `name`/
 * `birthDate` stay required upstream (`validatePatient`), `active` is
 * declared plaintext BY DESIGN. Reads need no gate: rows come back
 * exactly as stored (envelopes for ZK, plaintext otherwise) and
 * clients decrypt.
 */
const requireCipheredFields = (
	db: DbClient,
	tenantId: number | null,
	fields: PatientFields,
	action: "patient.create" | "patient.update",
) =>
	requireCipheredWhenZk(
		db,
		tenantId,
		TEXT_FIELDS.map((key) => fields[key]),
		action,
	);

/**
 * Patients domain port — Effect service, swappable in tests.
 *
 * Every method enforces authorization against the request `Principal`
 * (@physal/authz): `ownerId` must be the bound principal's userId and the
 * permission check for the action must pass against the row's real owner. With
 * no principal (system context) all methods fail `Forbidden` — there is
 * no unauthenticated patient access. `adminList` is the exception: it
 * requires the `PlatformAdmin` env-allowlist gate instead of ownership.
 * `fields` arrive already validated (`validatePatient` in ./record.ts).
 */
export class Patients extends Context.Service<
	Patients,
	{
		readonly list: (ownerId: string) => Effect.Effect<Patient[], Forbidden>;
		readonly get: (ownerId: string, id: number) => Effect.Effect<Patient | null, Forbidden>;
		readonly create: (
			ownerId: string,
			fields: PatientFields,
		) => Effect.Effect<Patient | null, Forbidden>;
		readonly update: (
			ownerId: string,
			id: number,
			fields: PatientFields,
		) => Effect.Effect<Patient | null, Forbidden>;
		/** Cross-owner listing for the /platform console — platform admins only. */
		readonly adminList: () => Effect.Effect<AdminPatientRow[], Forbidden>;
		/**
		 * Create a patient on behalf of `ownerId` — platform admins only.
		 * Owner picker options come from `adminOwners`.
		 */
		readonly adminCreate: (
			ownerId: string,
			fields: PatientFields,
		) => Effect.Effect<Patient | null, Forbidden>;
		/** User accounts for the admin create-form owner picker — platform admins only. */
		readonly adminOwners: () => Effect.Effect<OwnerOption[], Forbidden>;
		/**
		 * Cross-plugin owner lookup — `ownerId` + `tenantId` of a record
		 * regardless of caller (the same data the `patients.ownerOf`
		 * query exposes). Portal/link resolution only: ownership
		 * metadata, no record fields, so no authz — null when missing.
		 */
		readonly ownerOf: (
			id: number,
		) => Effect.Effect<{ ownerId: string; tenantId: number | null } | null>;
	}
>()("@ktb/patients/Patients") {}

export const PatientsLive = Layer.effect(
	Patients,
	Effect.gen(function* () {
		const db = yield* Db;
		const platformAdmin = yield* PlatformAdmin;
		const events = yield* EventBus;
		// Record authz resolves relation tuples through the rbac plugin's
		// Permissions port — the optionalDeps edge orders rbac.services
		// first; absent → record checks fail closed (Forbidden), the same
		// deny shape as an unbound principal.
		const permissionsOption = yield* Effect.serviceOption(Permissions);
		const permissions = Option.isSome(permissionsOption) ? permissionsOption.value : null;
		return Patients.of({
			list: Effect.fn("Patients.list")(function* (ownerId: string) {
				yield* requirePrincipalUser(ownerId, "patient.read");
				const where = yield* patientScope(ownerId);
				return yield* Effect.promise(() => listPatients(db, ownerId, where));
			}),
			get: Effect.fn("Patients.get")(function* (ownerId: string, id: number) {
				yield* requirePrincipalUser(ownerId, "patient.read");
				const row = yield* Effect.promise(() => getPatient(db, id));
				if (row === null) return null;
				// Tenant members read tenant-owned rows; personal rows stay
				// owner-scoped and platform admins read cross-owner either
				// way (admin detail/edit pages).
				yield* authorizePatientRow(platformAdmin, permissions, row, "patient.read");
				// Sensitive-read audit (feed): the ROW's tenant_id is
				// authoritative — a cross-owner admin read must scope to the
				// record's tenant, not the ambient one. ids only, never fields.
				yield* audit({
					action: "patients.read",
					targetType: "patient",
					targetId: row.id,
					tenantId: row.tenantId,
				});
				return row;
			}),
			create: Effect.fn("Patients.create")(function* (ownerId: string, fields: PatientFields) {
				yield* requirePrincipalUser(ownerId, "patient.create");
				// No separate create check — create requires only a
				// bound principal, which requirePrincipalUser already
				// guarantees.
				const tenant = yield* Tenant;
				yield* requireCipheredFields(db, tenantScopeId(tenant), fields, "patient.create");
				yield* Effect.annotateCurrentSpan({ ownerId });
				yield* Effect.logInfo("patient create", { ownerId });
				// grantedBy = the acting principal (actorId when a delegate
				// signs in on the doctor's behalf); ownerId is already
				// pinned to principal.userId by requirePrincipalUser.
				const principal = yield* Principal;
				const row = yield* Effect.promise(() =>
					createPatient(
						db,
						ownerId,
						fields,
						tenantScopeId(tenant),
						principal === null
							? /* v8 ignore next -- unreachable: requirePrincipalUser fails Forbidden on a null principal upstream */ null
							: (principal.actorId ?? principal.userId),
					),
				);
				if (row !== null) {
					yield* events.dispatch([
						PatientCreated.make({
							id: row.id,
							ownerId,
							name: row.name,
							tenantId: tenantScopeId(tenant),
						}),
					]);
					// ids only — patient fields are PHI and stay out of the
					// audit log (same rule as adminCreate).
					yield* audit({
						action: "patients.create",
						targetType: "patient",
						targetId: row.id,
						tenantId: tenantScopeId(tenant),
						detail: { ownerId },
					});
				}
				return row;
			}),
			update: Effect.fn("Patients.update")(function* (
				ownerId: string,
				id: number,
				fields: PatientFields,
			) {
				yield* requirePrincipalUser(ownerId, "patient.update");
				const row = yield* Effect.promise(() => getPatient(db, id));
				if (row === null) return null;
				yield* authorizePatientRow(platformAdmin, permissions, row, "patient.update");
				yield* requireCipheredFields(db, row.tenantId, fields, "patient.update");
				yield* Effect.annotateCurrentSpan({ ownerId, patientId: id });
				yield* Effect.logInfo("patient update", { ownerId, patientId: id });
				const updated = yield* Effect.promise(() => updatePatient(db, id, fields));
				if (updated !== null) {
					// ids only — the row's tenant_id and owner_id are
					// authoritative (the caller may be a cross-owner admin).
					yield* audit({
						action: "patients.update",
						targetType: "patient",
						targetId: id,
						tenantId: row.tenantId,
						detail: { ownerId: row.ownerId },
					});
				}
				return updated;
			}),
			adminList: Effect.fn("Patients.adminList")(function* () {
				// Platform gate first — fails Forbidden for non-admins and
				// for system contexts (null principal) alike.
				yield* platformAdmin.requireAdmin();
				yield* Effect.annotateCurrentSpan({ adminList: true });
				yield* Effect.logInfo("patients admin list");
				return yield* Effect.promise(() => listAllPatients(db));
			}),
			adminCreate: Effect.fn("Patients.adminCreate")(function* (
				ownerId: string,
				fields: PatientFields,
			) {
				yield* platformAdmin.requireAdmin();
				const tenant = yield* Tenant;
				yield* requireCipheredFields(db, tenantScopeId(tenant), fields, "patient.create");
				yield* Effect.annotateCurrentSpan({ ownerId });
				yield* Effect.logInfo("patient admin create", { ownerId });
				// The tuple subject stays the TARGET owner (ownerId); the
				// bound principal is the admin actor → grantedBy.
				const principal = yield* Principal;
				const row = yield* Effect.promise(() =>
					createPatient(
						db,
						ownerId,
						fields,
						tenantScopeId(tenant),
						principal === null
							? /* v8 ignore next -- unreachable: requireAdmin fails Forbidden on a null principal upstream */ null
							: (principal.actorId ?? principal.userId),
					),
				);
				if (row !== null) {
					yield* events.dispatch([
						PatientCreated.make({
							id: row.id,
							ownerId,
							name: row.name,
							tenantId: tenantScopeId(tenant),
						}),
					]);
					// admin-created patient — ids only, never the
					// record fields (PHI stays out of the audit log).
					yield* audit({
						action: "patients.create",
						targetType: "patient",
						targetId: row.id,
						tenantId: tenantScopeId(tenant),
						detail: { ownerId },
					});
				}
				return row;
			}),
			adminOwners: Effect.fn("Patients.adminOwners")(function* () {
				yield* platformAdmin.requireAdmin();
				return yield* Effect.promise(() => listOwnerOptions(db));
			}),
			ownerOf: Effect.fn("Patients.ownerOf")((id: number) =>
				Effect.promise(() => getPatientOwnerId(db, id)),
			),
		});
	}),
);

export const patientsTablesPlugin = definePlugin({
	id: "patients.tables",
	meta: { keywords: ["patients", "tables"] },
	tables: { patients },
});

/** Cross-plugin query surface — registered on the app query bus so other
 * plugins can `Query.dispatcher(PatientsQueries)` against it. */
export const PatientsQueriesLive = Query.handlersOf(PatientsQueries, {
	"patients.ownerOf": ({ id }) =>
		Effect.gen(function* () {
			const db = yield* Db;
			return yield* Effect.promise(() => getPatientOwnerId(db, id));
		}),
});

/** `patients.delete` command — authz + row delete + `patient.deleted`
 * event. Consumers (e.g. consultations cascade) execute it through
 * `Command.dispatcher(PatientsCommands)` instead of touching the
 * patients table directly. */
export const PatientsCommandsLive = Command.handlersOf(PatientsCommands, {
	"patients.delete": ({ id }) =>
		Effect.gen(function* () {
			const db = yield* Db;
			const events = yield* EventBus;
			const platformAdmin = yield* PlatformAdmin;
			const permissionsOption = yield* Effect.serviceOption(Permissions);
			const permissions = Option.isSome(permissionsOption) ? permissionsOption.value : null;
			const row = yield* Effect.promise(() => getPatient(db, id));
			if (row === null) return;
			yield* authorizePatientRow(platformAdmin, permissions, row, "patient.delete");
			yield* Effect.promise(() => deletePatientRow(db, id));
			yield* events.dispatch([
				// The row's tenant_id is authoritative — ambient Tenant may
				// differ from the deleted row's owner scope.
				PatientDeleted.make({
					id,
					ownerId: row.ownerId,
					tenantId: row.tenantId,
				}),
			]);
			// every patient delete is audited here — owner and
			// platform-admin paths alike (the consultations cascade no
			// longer writes its own row). ids only, never record fields.
			yield* audit({
				action: "patients.delete",
				targetType: "patient",
				targetId: id,
				tenantId: row.tenantId,
				detail: { ownerId: row.ownerId },
			});
		}),
});

export const patientsServicesPlugin = definePlugin({
	id: "patients.services",
	meta: { keywords: ["patients", "services"] },
	// adminList consumes the PlatformAdmin gate — the dep edge keeps the
	// platform module ordered (and discovered) before this plugin's layer.
	requiredDeps: [platformAdminPlugin.id],
	// Audit writes resolve the Audit service via serviceOption — the dep
	// edge is an ordering hint only; absence is legal. Vault is the same
	// shape: the ZK write gate reads clinic_keys (tenantIsZk) and create
	// resolves Vault via serviceOption for grantAccess — both degrade
	// gracefully when the vault plugin is absent. rbac.services orders
	// first so the Permissions port record authz consumes is composed
	// (still optional — absent fails record checks closed).
	optionalDeps: [auditServicesPlugin.id, vaultServicesPlugin.id, rbacServicesPlugin.id],
	// Notification ingestion (@physal/notifications-port): patient lifecycle
	// events project into console-notification drafts. The app host
	// collects these into `NotificationIngestions` at composition — the
	// notifications consumer needs no dep edge back to this plugin.
	notificationIngestions: [
		notificationIngestion(PatientCreated, (e, { zk, locale }) => {
			const t = notificationIngestMessages(locale);
			return {
				userId: e.ownerId,
				kind: "patient.created",
				title: t.titles.patientCreated,
				// Under ZK `e.name` is ciphertext the server cannot read —
				// drop the body entirely rather than persist it.
				body: zk ? undefined : e.name,
			};
		}),
		notificationIngestion(PatientDeleted, (e, { locale }) => {
			const t = notificationIngestMessages(locale);
			return {
				userId: e.ownerId,
				kind: "patient.deleted",
				title: t.titles.patientDeleted,
			};
		}),
	],
	services: Layer.mergeAll(PatientsLive, PatientsQueriesLive, PatientsCommandsLive),
});

/** CQRS surface (E.20): the query/command groups declared in ./api.ts,
 * folded into the app-wide buses by the host. `PatientRecordConsultationsQueries`
 * and `PatientCascadeCommands` are declared here (patients owns the api
 * surface) even though the consultations plugin registers their
 * handlers — the package-granular enable gate keys off this package. */
export const patientsCqrsPlugin = definePlugin({
	id: "patients.cqrs",
	meta: { keywords: ["patients", "cqrs"] },
	cqrs: {
		queries: [PatientsQueries, PatientRecordConsultationsQueries],
		commands: [PatientsCommands, PatientCascadeCommands],
	},
});

// Route subtree composed into the host's virtualRouteConfig:
// the route modules live in THIS package (src/routes/**) and are
// discovered by a physical() directory scan. The directory path is
// resolved relative to the host's routes directory
// (apps/web/src/routes) — "../../../../" escapes to the repo root —
// and the modules reach the app runtime through @physal/server-fns, so
// the plugin owns routes end to end with zero host route files.
export const patientsRoutesPlugin = definePlugin({
	id: "patients.routes",
	meta: { keywords: ["patients", "routes"] },
	routes: [physical("/patients", "../../../../plugins/patients/src/routes")],
	// Route-registry defs for the file-route subtree above —
	// page descriptors (e.g. /platform/patients) self-register.
	contributions: [
		routeContribution("patients.list", { path: "/patients" }),
		routeContribution("patients.new", { path: "/patients/new" }),
		routeContribution("patients.detail", { path: "/patients/:id", params: ["id"] }),
		routeContribution("patients.edit", { path: "/patients/:id/edit", params: ["id"] }),
	],
});

// Chrome contributions: the console sidebar entry lives in a
// `chrome` region; the dep edge orders it after the platform shell.
export const patientsChromePlugin = definePlugin({
	i18nKeys: {
		labels: {
			"/patients": "nav_patients",
			"/platform/patients": "nav_patients",
		},
		groups: { "Domain data": "panel_group_domain_data" },
	},
	id: "patients.chrome",
	meta: { keywords: ["patients", "ui"] },
	requiredDeps: [platformPanelPlugin.id],
	chrome: [
		{
			id: "patients.sidebar",
			region: "portal.sidebar",
			content: {
				kind: "sidebarItem",
				item: {
					to: "/platform/patients",
					label: "Patients",
					icon: UsersIcon,
					group: "Domain data",
				},
			},
		},
		// /platform dashboard slot: the console landing page is a
		// generic shell — this plugin contributes its patients-count stat
		// cell through the portal.dashboard.stats region. Rows arrive via
		// PatientsDashboardContext, which the /platform layout provides
		// from adminListPatientsFn.
		{
			id: "patients.dashboard.stats",
			region: "portal.dashboard.stats",
			when: { paths: ["/platform"] },
			content: { kind: "component", component: PatientsDashboardStats },
		},
	],
});

// Panel (system console) contribution: /platform/patients is mounted by
// the platform plugin's physical route subtree; this plugin only declares
// the page descriptor. The dep edge orders it after the platform shell.
export const patientsPanelPlugin = definePlugin({
	id: "patients.panel",
	requiredDeps: [platformPanelPlugin.id],
	meta: {
		keywords: ["patients", "ui"],
		name: "Patients",
		description: "Patient records and demographics",
		icon: UsersIcon,
	},
	panel: {
		pages: [
			{
				id: "patients.admin",
				path: "/platform/patients",
				component: PatientsPlatformPage,
				// Cross-owner listing for the console — the service
				// re-checks the PlatformAdmin gate; Forbidden collapses
				// to the same empty table the old server fn returned.
				loader: () =>
					Effect.gen(function* () {
						const patients = yield* Patients;
						const [rows, owners] = yield* Effect.all([
							patients
								.adminList()
								.pipe(Effect.catchTag("Forbidden", () => Effect.succeed([] as AdminPatientRow[]))),
							patients
								.adminOwners()
								.pipe(Effect.catchTag("Forbidden", () => Effect.succeed([] as OwnerOption[]))),
						]);
						return { patients: rows, owners };
					}),
			},
		],
	},
});

/**
 * Pre-consult intake defs — validated at module load (packaging bugs
 * surface here, not at first render) then contributed as JSON on the
 * generic `contributions` channel. `src/client.ts` mirrors the same
 * defs verbatim (kind/id/version literals) — the wizard runner, view
 * page and API surface all resolve defs from the enabled-filtered
 * CLIENT registry.
 */
const intakeDefs = {
	collection: assertCollectionDef(intakeCollection, `plugin "patients.intake"`),
	wizard: defineWizard(intakeWizard),
	view: defineView(intakeView),
	exposure: defineApiExposure(intakeExposure),
};

/**
 * Intake completion hook — registered on the shared `WizardHooks`
 * registry when the wizards plugin is enabled. Maps the run's answers
 * onto `patients.intake` fields and writes through `DocumentStore`
 * (which re-validates against the contributed collection def). Both
 * ports are OPTIONAL (`Effect.serviceOption`): the layer still builds
 * when either plugin is absent — the hook then fails loudly at invoke
 * time instead of silently dropping submissions.
 *
 * Ordering: `patients.intake` declares optionalDeps on
 * `wizards.services` + `document-store.services` so their layers
 * compose first and the services are visible at registration time.
 */
export const PatientsIntakeHooksLive = Layer.effectDiscard(
	Effect.gen(function* () {
		const hooks = yield* Effect.serviceOption(WizardHooks);
		if (Option.isNone(hooks)) return;
		const store = yield* Effect.serviceOption(DocumentStore);
		hooks.value.register(INTAKE_SUBMIT_HOOK, (run) =>
			Effect.gen(function* () {
				if (run.key !== INTAKE_WIZARD_ID) {
					return yield* Effect.fail(
						new Error(`intake hook invoked for unexpected wizard "${run.key}"`),
					);
				}
				if (Option.isNone(store)) {
					return yield* Effect.fail(
						new Error(
							`intake submission needs the DocumentStore service (collection "${INTAKE_COLLECTION}")`,
						),
					);
				}
				yield* store.value.insert(INTAKE_COLLECTION, intakeSubmissionFromAnswers(run.answers), {
					ownerId: run.ownerId,
				});
			}),
		);
	}),
);

/**
 * Dynamic-runtime defs citizen: the `patients.intake` document
 * collection, the `patient-intake` wizard, the `patients-intake`
 * browse view and the read-only API exposure — all JSON data on the
 * generic contributions channel. The services layer only
 * exists to register the completion hook; the defs themselves are
 * inert data collected statically at composition time.
 */
export const patientsIntakePlugin = definePlugin({
	id: "patients.intake",
	meta: { keywords: ["patients", "documents"] },
	// Ordering hints only: the hook layer consumes WizardHooks +
	// DocumentStore via serviceOption when those plugins are enabled;
	// absence is legal (registration is skipped / fails at invoke).
	optionalDeps: ["wizards.services", "document-store.services"],
	services: PatientsIntakeHooksLive,
	contributions: [
		documentCollectionContribution(intakeDefs.collection),
		wizardDefContribution(intakeDefs.wizard),
		viewDefContribution(intakeDefs.view),
		apiExposureContribution(intakeDefs.exposure),
	],
});

/** Single-concern plugins contributed by this module — the host
 * discovery contract (`discoverPlugins` reads this export). */
export const plugins: readonly Plugin[] = [
	patientsTablesPlugin,
	patientsServicesPlugin,
	patientsCqrsPlugin,
	patientsRoutesPlugin,
	patientsChromePlugin,
	patientsPanelPlugin,
	patientsIntakePlugin,
];

// Compile-time dep registry: ids declared here are referenceable in
// requiredDeps/optionalDeps of any plugin that imports this module.
declare module "@physal/framework/kernel" {
	interface PluginRegistry {
		"patients.tables": true;
		"patients.services": true;
		"patients.cqrs": true;
		"patients.routes": true;
		"patients.chrome": true;
		"patients.panel": true;
		"patients.intake": true;
	}
}

// Route-registry keys: the path literal must match the
// `routeContribution` meta above — `Routes.route()` types params off it.
declare module "@physal/framework/platform/routes" {
	interface RouteRegistry {
		"patients.list": "/patients";
		"patients.new": "/patients/new";
		"patients.detail": "/patients/:id";
		"patients.edit": "/patients/:id/edit";
	}
}
