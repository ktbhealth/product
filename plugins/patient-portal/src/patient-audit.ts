import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import {
	and,
	count,
	desc,
	eq,
	gte,
	inArray,
	isNull,
	like,
	lte,
	or,
	sql,
	type SQL,
} from "drizzle-orm";

import {
	Audit,
	auditListFacets,
	type AuditFacets,
	type AuditListQuery,
	type AuditListResult,
} from "@physal/framework/audit";
import { Forbidden } from "@physal/framework/authz";
import { Db, type DbClient } from "@physal/framework/db";
import { adminAudit, consultations } from "@ktb/app-db/schema";
import { PatientAuditAccess } from "@ktb/patient-access";

/* ------------------------------------------------------------------ */
/* Patient-facing audit feed — product-side port of the surface       */
/* physal's audit package dropped (`Audit.patientList`/`patientFacets` */
/* and the `PatientAuditAccess` port). The query helpers below mirror  */
/* the upstream implementations in @physal/framework/audit (private    */
/* there): same clamps, same WHERE semantics.                          */
/* ------------------------------------------------------------------ */

const MAX_LIMIT = 500;
const DEFAULT_LIMIT = 200;

const pageLimit = (limit: number | undefined): number =>
	Math.min(Math.max(limit ?? DEFAULT_LIMIT, 1), MAX_LIMIT);

const pageOffset = (offset: number | undefined): number => {
	if (offset === undefined || !Number.isFinite(offset)) return 0;
	return Math.max(0, Math.trunc(offset));
};

/** LIKE metacharacters are stripped from caller-supplied filter text. */
const likeTerm = (value: string): string => value.replace(/[%_\\]/g, "");

/** WHERE clause shared by the patient listing — same fields and
 * NULL-bucket semantics as the upstream `auditListWhere`. */
const auditListWhere = (query: AuditListQuery) => {
	const conditions = [];
	if (query.actionGroup != null && query.actionGroup !== "") {
		const group = likeTerm(query.actionGroup);
		if (group !== "") {
			conditions.push(or(eq(adminAudit.action, group), like(adminAudit.action, `${group}.%`)));
		}
	}
	if (query.actor !== undefined) {
		conditions.push(
			query.actor === null
				? and(isNull(adminAudit.actorEmail), isNull(adminAudit.actorUserId))
				: or(
						eq(adminAudit.actorEmail, query.actor),
						and(isNull(adminAudit.actorEmail), eq(adminAudit.actorUserId, query.actor)),
					),
		);
	}
	if (query.targetType !== undefined) {
		conditions.push(
			query.targetType === null
				? isNull(adminAudit.targetType)
				: eq(adminAudit.targetType, query.targetType),
		);
	}
	if (query.q != null && query.q.trim() !== "") {
		const term = `%${likeTerm(query.q.trim())}%`;
		conditions.push(
			or(
				like(adminAudit.actorEmail, term),
				like(adminAudit.actorUserId, term),
				like(adminAudit.action, term),
				like(adminAudit.targetId, term),
				like(adminAudit.detail, term),
			),
		);
	}
	if (query.since != null && Number.isFinite(query.since)) {
		conditions.push(gte(adminAudit.createdAt, new Date(query.since)));
	}
	if (query.until != null && Number.isFinite(query.until)) {
		conditions.push(lte(adminAudit.createdAt, new Date(query.until)));
	}
	return conditions.length === 0 ? undefined : and(...conditions);
};

/** Patient-record scope shared by the listing and the facet query:
 * a row matches when it names the patient directly
 * (`target_type='patient'` + `target_id=<id>`), or names one of the
 * patient's consultations — live ones join through
 * `consultations.patient_id`, deleted ones through the `patientId`
 * stamped into `detail` at delete time (`json_extract` on the TEXT
 * column behind a `json_valid` guard). `target_id` is TEXT while
 * `consultations.id`/`detail.patientId` are integers — CAST keeps the
 * comparison type-exact. */
const patientAuditScope = (db: DbClient, patientId: number) =>
	or(
		and(eq(adminAudit.targetType, "patient"), eq(adminAudit.targetId, String(patientId))),
		and(
			eq(adminAudit.targetType, "consultation"),
			inArray(
				adminAudit.targetId,
				db
					.select({ id: sql<string>`CAST(${consultations.id} AS TEXT)` })
					.from(consultations)
					.where(eq(consultations.patientId, patientId)),
			),
		),
		and(
			eq(adminAudit.targetType, "consultation"),
			sql`CASE WHEN json_valid(${adminAudit.detail}) THEN json_extract(${adminAudit.detail}, '$.patientId') END = ${patientId}`,
		),
	);

/**
 * Newest-first audit listing scoped to ONE patient record — the
 * patient portal's access log. NOT tenant-scoped: a patient may have
 * records in several clinics, so the fence is the record itself.
 * Callers MUST have passed the `PatientAuditAccess` check first — the
 * repo function itself is unauthenticated.
 */
async function listPatientAuditEntries(
	db: DbClient,
	patientId: number,
	options: AuditListQuery = {},
): Promise<AuditListResult> {
	const limit = pageLimit(options.limit);
	const offset = pageOffset(options.offset);
	const where = and(patientAuditScope(db, patientId), auditListWhere(options));
	const [entries, totals] = await Promise.all([
		db
			.select()
			.from(adminAudit)
			.where(where)
			.orderBy(desc(adminAudit.createdAt), desc(adminAudit.id))
			.limit(limit)
			.offset(offset),
		db.select({ n: count() }).from(adminAudit).where(where),
	]);
	/* v8 ignore next -- count() always yields one row; the fallback is defensive */
	return { entries, total: totals[0]?.n ?? 0, limit, offset };
}

/** Patient-scoped feed port — the product-side replacement for the
 * `patientList`/`patientFacets` members physal's `Audit` service no
 * longer carries. `patientList` is NOT tenant-scoped — a patient may
 * have records across clinics — so authorization is the OPTIONAL
 * `PatientAuditAccess` port's per-record `canView`, resolved via
 * `serviceOption` per call (the patient-access plugin provides it).
 * Absent port, absent audit plugin or a denied check all fail closed
 * with `Forbidden({ path: "audit.patient" })`. */
export class PatientAudit extends Context.Service<
	PatientAudit,
	{
		readonly patientList: (
			options: { readonly patientId: number } & AuditListQuery,
		) => Effect.Effect<AuditListResult, Forbidden>;
		readonly patientFacets: (options: {
			readonly patientId: number;
		}) => Effect.Effect<AuditFacets, Forbidden>;
	}
>()("@ktb/patient-portal/PatientAudit") {}

export const PatientAuditLive = Layer.effect(
	PatientAudit,
	Effect.gen(function* () {
		const db = yield* Db;
		/** The audit plugin owns the `admin_audit` table — when it is
		 * absent the feed fails closed exactly like the old
		 * `serviceOption(Audit)` gate did. */
		const auditPresent = Effect.map(Effect.serviceOption(Audit), (option) => Option.isSome(option));
		const canView = (patientId: number) =>
			Effect.gen(function* () {
				if (!(yield* auditPresent)) return false;
				const access = yield* Effect.serviceOption(PatientAuditAccess);
				if (Option.isNone(access)) return false;
				return yield* access.value.canView(patientId);
			});
		return PatientAudit.of({
			patientList: Effect.fn("PatientAudit.patientList")(function* (options) {
				const { patientId, ...query } = options;
				if (!(yield* canView(patientId))) {
					return yield* Effect.fail(new Forbidden({ path: "audit.patient" }));
				}
				return yield* Effect.promise(() => listPatientAuditEntries(db, patientId, query));
			}),
			patientFacets: Effect.fn("PatientAudit.patientFacets")(function* (options) {
				if (!(yield* canView(options.patientId))) {
					return yield* Effect.fail(new Forbidden({ path: "audit.patient" }));
				}
				// Same patient scope as listPatientAuditEntries — the facet
				// dropdowns must never offer values outside the feed.
				const scope = patientAuditScope(db, options.patientId);
				return yield* Effect.promise(() => auditListFacets(db, scope));
			}),
		});
	}),
);
