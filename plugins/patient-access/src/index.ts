import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { and, asc, eq, ne, or } from "drizzle-orm";
import { physical } from "@tanstack/virtual-file-routes";

import { PatientProfiles, type PatientProfile } from "@physal/framework/server-fns";
import { Forbidden, Principal } from "@physal/framework/authz";
import { Db, type DbClient } from "@physal/framework/db";
import { patients, user } from "@ktb/app-db/schema";
import {
	EMAIL_SHAPE,
	inviteAccessTarget,
	invitesServicesPlugin,
	normalizeEmail,
	verifiedAccountEmail,
} from "@physal/framework/invites";
import { patientsServicesPlugin } from "@ktb/patients";
import { vaultServicesPlugin } from "@physal/framework/vault";
import { definePlugin, type Plugin } from "@physal/framework/kernel";
import { routeContribution } from "@physal/framework/platform/routes";

import { PatientAccessPortalPage } from "./views/PatientAccessPortalPage.tsx";

import {
	PATIENT_ACCESS_RELATIONS,
	patientAccess,
	type PatientAccess,
	type PatientAccessRelation,
} from "./schema.ts";

export type {
	PatientAccess,
	PatientAccessRelation,
	PatientAccessSource,
	PatientAccessStatus,
} from "./schema.ts";

// Canonical home is the invites kit — re-exported so existing imports
// (tests) keep working.
export { normalizeEmail } from "@physal/framework/invites";

/**
 * Every patient record `userId` may open in the portal: the ones they
 * hold an *active* `patient_access` row for. Invited, pending and
 * revoked rows grant nothing.
 */
export async function listPatientProfiles(db: DbClient, userId: string): Promise<PatientProfile[]> {
	const rows = await db
		.select({
			patientId: patients.id,
			name: patients.name,
			relation: patientAccess.relation,
		})
		.from(patientAccess)
		.innerJoin(patients, eq(patientAccess.patientId, patients.id))
		.where(and(eq(patientAccess.userId, userId), eq(patientAccess.status, "active")))
		.orderBy(patients.name, patients.id);
	return rows.map((row) => ({
		...row,
		relation: row.relation as PatientAccessRelation,
	}));
}

const accountOf = async (db: DbClient, userId: string) => {
	const [account] = await db
		.select({ email: user.email, emailVerified: user.emailVerified })
		.from(user)
		.where(eq(user.id, userId));
	return account;
};

/**
 * Activate every pending invite addressed to the user's email — only
 * when that email is verified, so nobody claims a patient record by
 * signing up with someone else's address. An invite for a record the
 * user already has a link to (e.g. one still awaiting approval)
 * upgrades that link instead of duplicating it. Returns how many were
 * claimed.
 */
export async function claimPatientInvites(db: DbClient, userId: string): Promise<number> {
	const email = await verifiedAccountEmail(db, userId);
	if (email === null) return 0;
	const invites = await db
		.select()
		.from(patientAccess)
		.where(and(eq(patientAccess.email, email), eq(patientAccess.status, "invited")));
	for (const invite of invites) {
		const [existing] = await db
			.select({ id: patientAccess.id })
			.from(patientAccess)
			.where(and(eq(patientAccess.patientId, invite.patientId), eq(patientAccess.userId, userId)));
		if (existing === undefined) {
			await db
				.update(patientAccess)
				.set({ userId, status: "active" })
				.where(eq(patientAccess.id, invite.id));
			continue;
		}
		await db
			.update(patientAccess)
			.set({
				status: "active",
				relation: invite.relation,
				source: "invite",
				grantedBy: invite.grantedBy,
			})
			.where(eq(patientAccess.id, existing.id));
		await db.delete(patientAccess).where(eq(patientAccess.id, invite.id));
	}
	return invites.length;
}

/**
 * The bound principal's *active* link to one record — relation and
 * display name — or null. This is the portal's per-record
 * authorization read: every patient-portal surface (profile,
 * consultations, DEK envelopes) gates on the same `patient_access`
 * grant, resolved here where the link semantics live.
 */
export async function portalLink(
	db: DbClient,
	userId: string,
	patientId: number,
): Promise<PatientProfile | null> {
	const [row] = await db
		.select({
			patientId: patients.id,
			name: patients.name,
			relation: patientAccess.relation,
		})
		.from(patientAccess)
		.innerJoin(patients, eq(patientAccess.patientId, patients.id))
		.where(
			and(
				eq(patientAccess.patientId, patientId),
				eq(patientAccess.userId, userId),
				eq(patientAccess.status, "active"),
			),
		)
		.limit(1);
	if (row === undefined) return null;
	return { ...row, relation: row.relation as PatientAccessRelation };
}

/**
 * Invites addressed to the user's account email still sitting unclaimed
 * because the address is not verified — how many records wait on the
 * verification step. Zero for a verified address (every matching invite
 * is claimed by `claimPatientInvites` on the next entry point) and for
 * an unknown account. The email comparison uses the same normalization
 * the invite write path applies.
 */
export async function awaitingPortalInvites(db: DbClient, userId: string): Promise<number> {
	const account = await accountOf(db, userId);
	if (account === undefined || account.emailVerified) return 0;
	const rows = await db
		.select({ id: patientAccess.id })
		.from(patientAccess)
		.where(
			and(
				eq(patientAccess.email, normalizeEmail(account.email)),
				eq(patientAccess.status, "invited"),
			),
		);
	return rows.length;
}

/** `PatientProfiles` directory backed by `patient_access` + `patients`. */
export const PatientProfilesLive = Layer.effect(
	PatientProfiles,
	Effect.gen(function* () {
		const db = yield* Db;
		return PatientProfiles.of({
			listFor: Effect.fn("PatientProfiles.listFor")(function* (userId: string) {
				return yield* Effect.promise(() => listPatientProfiles(db, userId));
			}),
			syncLinks: Effect.fn("PatientProfiles.syncLinks")(function* (userId: string) {
				return yield* Effect.promise(() => claimPatientInvites(db, userId));
			}),
		});
	}),
);

/** A link as the doctor sees it: who it is for and where it stands. */
export interface PatientLink {
	readonly id: number;
	/** Invite address, or the linked account's email once claimed. */
	readonly email: string;
	readonly relation: string;
	readonly status: string;
	readonly source: string;
}

/** A patient's links, without revoked ones (history). */
export async function listPatientLinks(db: DbClient, patientId: number): Promise<PatientLink[]> {
	const rows = await db
		.select({
			id: patientAccess.id,
			inviteEmail: patientAccess.email,
			accountEmail: user.email,
			relation: patientAccess.relation,
			status: patientAccess.status,
			source: patientAccess.source,
		})
		.from(patientAccess)
		.leftJoin(user, eq(patientAccess.userId, user.id))
		.where(and(eq(patientAccess.patientId, patientId), ne(patientAccess.status, "revoked")))
		.orderBy(asc(patientAccess.id));
	return rows.map(({ inviteEmail, accountEmail, ...row }) => ({
		...row,
		email: accountEmail ?? inviteEmail ?? "",
	}));
}

/**
 * Invite `email` to a patient record. When an account with that
 * *verified* email already exists the link is active at once; otherwise
 * it waits as "invited" until such an account opens the portal.
 * Re-inviting an address (or account) that already has a row reuses it.
 */
export async function invitePatientAccess(
	db: DbClient,
	input: {
		readonly patientId: number;
		readonly email: string;
		readonly relation: PatientAccessRelation;
		readonly grantedBy: string;
	},
): Promise<PatientAccess> {
	const target = await inviteAccessTarget(db, input.email);
	const link = {
		userId: target.userId,
		email: input.email,
		relation: input.relation,
		status: target.status,
		source: "invite",
		grantedBy: input.grantedBy,
	};
	const [existing] = await db
		.select({ id: patientAccess.id })
		.from(patientAccess)
		.where(
			and(
				eq(patientAccess.patientId, input.patientId),
				target.userId === null
					? eq(patientAccess.email, input.email)
					: or(eq(patientAccess.userId, target.userId), eq(patientAccess.email, input.email)),
			),
		);
	const [row] =
		existing === undefined
			? await db
					.insert(patientAccess)
					.values({
						patientId: input.patientId,
						...link,
						createdAt: new Date(),
						updatedAt: new Date(),
					})
					.returning()
			: await db
					.update(patientAccess)
					.set(link)
					.where(eq(patientAccess.id, existing.id))
					.returning();
	return row!;
}

/** Set a link's status when it belongs to a patient of `ownerId`;
 * `from` restricts which current status may change. */
async function setLinkStatus(
	db: DbClient,
	input: {
		readonly ownerId: string;
		readonly id: number;
		readonly status: "active" | "revoked";
		readonly from?: string;
		readonly grantedBy: string;
	},
): Promise<boolean> {
	const [link] = await db
		.select({ id: patientAccess.id, status: patientAccess.status })
		.from(patientAccess)
		.innerJoin(patients, eq(patientAccess.patientId, patients.id))
		.where(and(eq(patientAccess.id, input.id), eq(patients.ownerId, input.ownerId)));
	if (link === undefined || (input.from !== undefined && link.status !== input.from)) return false;
	await db
		.update(patientAccess)
		.set({ status: input.status, grantedBy: input.grantedBy })
		.where(eq(patientAccess.id, link.id));
	return true;
}

/** Why an invite was refused — codes on the wire, copy in the view. */
export type PatientInviteErrorCode = "invalid_email" | "invalid_relation";

export class PatientInviteRejected extends Data.TaggedError("PatientInviteRejected")<{
	readonly code: PatientInviteErrorCode;
}> {}

/**
 * Patient links domain port — the doctor side of portal access: who may
 * open a patient record. Every operation is scoped to patients owned by
 * the bound principal's doctor (`Principal.userId`), so a secretary
 * acting for the doctor manages them too; the acting person is recorded
 * as `granted_by`. Fails `Forbidden` without a principal or for a
 * patient the doctor does not own.
 */
export class PatientLinks extends Context.Service<
	PatientLinks,
	{
		readonly list: (patientId: number) => Effect.Effect<PatientLink[], Forbidden>;
		readonly invite: (input: {
			readonly patientId: number;
			readonly email: string;
			readonly relation: string;
		}) => Effect.Effect<PatientAccess, Forbidden | PatientInviteRejected>;
		/** Approve a link still awaiting it; false when there is none. */
		readonly approve: (id: number) => Effect.Effect<boolean, Forbidden>;
		readonly revoke: (id: number) => Effect.Effect<boolean, Forbidden>;
	}
>()("@ktb/patient-access/PatientLinks") {}

export const PatientLinksLive = Layer.effect(
	PatientLinks,
	Effect.gen(function* () {
		const db = yield* Db;
		const principalOr = (path: string) =>
			Effect.flatMap(Principal, (principal) =>
				principal === null ? Effect.fail(new Forbidden({ path })) : Effect.succeed(principal),
			);
		/** The principal, once `patientId` is confirmed to be their doctor's. */
		const ownerOf = (patientId: number, path: string) =>
			Effect.gen(function* () {
				const principal = yield* principalOr(path);
				const [owned] = yield* Effect.promise(() =>
					db
						.select({ id: patients.id })
						.from(patients)
						.where(and(eq(patients.id, patientId), eq(patients.ownerId, principal.userId))),
				);
				if (owned === undefined) return yield* Effect.fail(new Forbidden({ path }));
				return principal;
			});
		return PatientLinks.of({
			list: Effect.fn("PatientLinks.list")(function* (patientId: number) {
				yield* ownerOf(patientId, "patient-access.read");
				return yield* Effect.promise(() => listPatientLinks(db, patientId));
			}),
			invite: Effect.fn("PatientLinks.invite")(function* (input) {
				const principal = yield* ownerOf(input.patientId, "patient-access.invite");
				const email = normalizeEmail(input.email);
				if (!EMAIL_SHAPE.test(email)) {
					return yield* Effect.fail(new PatientInviteRejected({ code: "invalid_email" }));
				}
				const relation = PATIENT_ACCESS_RELATIONS.find((r) => r === input.relation);
				if (relation === undefined) {
					return yield* Effect.fail(new PatientInviteRejected({ code: "invalid_relation" }));
				}
				return yield* Effect.promise(() =>
					invitePatientAccess(db, {
						patientId: input.patientId,
						email,
						relation,
						grantedBy: principal.actorId ?? principal.userId,
					}),
				);
			}),
			approve: Effect.fn("PatientLinks.approve")(function* (id: number) {
				const principal = yield* principalOr("patient-access.approve");
				return yield* Effect.promise(() =>
					setLinkStatus(db, {
						ownerId: principal.userId,
						id,
						status: "active",
						from: "pending",
						grantedBy: principal.actorId ?? principal.userId,
					}),
				);
			}),
			revoke: Effect.fn("PatientLinks.revoke")(function* (id: number) {
				const principal = yield* principalOr("patient-access.revoke");
				return yield* Effect.promise(() =>
					setLinkStatus(db, {
						ownerId: principal.userId,
						id,
						status: "revoked",
						grantedBy: principal.actorId ?? principal.userId,
					}),
				);
			}),
		});
	}),
);

/**
 * Patient-portal port — the *patient* side of access. Every method is
 * scoped to the bound `Principal`'s own account: the portal shows a
 * person their own links, nothing else. Reads re-check the link per
 * call, so a revocation applies at once.
 */
export class PortalAccess extends Context.Service<
	PortalAccess,
	{
		/** The principal's *active* link to `patientId` — relation and
		 * record name — or null. The portal's per-record authorization
		 * read: profile, consultations and DEK envelopes all gate on it. */
		readonly link: (patientId: number) => Effect.Effect<PatientProfile | null>;
		/** Invites addressed to the principal's account email still
		 * waiting on email verification — zero for a verified address. */
		readonly awaitingInvites: () => Effect.Effect<number>;
	}
>()("@ktb/patient-access/PortalAccess") {}

export const PortalAccessLive = Layer.effect(
	PortalAccess,
	Effect.gen(function* () {
		const db = yield* Db;
		return PortalAccess.of({
			link: Effect.fn("PortalAccess.link")(function* (patientId: number) {
				const principal = yield* Principal;
				if (principal === null) return null;
				return yield* Effect.promise(() => portalLink(db, principal.userId, patientId));
			}),
			awaitingInvites: Effect.fn("PortalAccess.awaitingInvites")(function* () {
				const principal = yield* Principal;
				if (principal === null) return 0;
				return yield* Effect.promise(() => awaitingPortalInvites(db, principal.userId));
			}),
		});
	}),
);

export const patientAccessTablesPlugin = definePlugin({
	id: "patient-access.tables",
	meta: { keywords: ["patient-access", "tables", "patient"] },
	tables: { patientAccess },
});

/**
 * OPTIONAL patient-side authorization for the patient portal's audit
 * feed — consumer-defined like `Permissions`: this plugin provides
 * the live layer, and implementations read the bound `Principal`
 * themselves per call (the service is request-scoped). Absent ⇒ the
 * patient feed fails closed. (Physal's audit package dropped the
 * patient-facing surface — `Audit.patientList`/`patientFacets` and
 * this port — so the contract lives here, product-side.)
 */
export class PatientAuditAccess extends Context.Service<
	PatientAuditAccess,
	{
		/** Whether the bound principal may view `patientId`'s audit feed. */
		readonly canView: (patientId: number) => Effect.Effect<boolean>;
	}
>()("@ktb/patient-access/PatientAuditAccess") {}

/**
 * `PatientAuditAccess` implementation: the patient portal's
 * audit feed asks this port whether the bound principal holds an
 * *active* `patient_access` link to the record — the same grant that
 * opens the portal itself, so the log never widens what the portal
 * already shows. Read per call: `Principal` is request-scoped and a
 * revocation applies at once. No `audit()` emissions here — the
 * patient-access.* events are deferred (a write would need an audit
 * dep edge this plugin deliberately avoids).
 */
export const PatientAuditAccessLive = Layer.effect(
	PatientAuditAccess,
	Effect.gen(function* () {
		const db = yield* Db;
		return PatientAuditAccess.of({
			canView: Effect.fn("PatientAuditAccess.canView")(function* (patientId: number) {
				const principal = yield* Principal;
				if (principal === null) return false;
				const rows = yield* Effect.promise(() =>
					db
						.select({ id: patientAccess.id })
						.from(patientAccess)
						.where(
							and(
								eq(patientAccess.patientId, patientId),
								eq(patientAccess.userId, principal.userId),
								eq(patientAccess.status, "active"),
							),
						)
						.limit(1),
				);
				return rows.length > 0;
			}),
		});
	}),
);

export const patientAccessServicesPlugin = definePlugin({
	id: "patient-access.services",
	meta: { keywords: ["patient-access", "services", "patient"] },
	// Ordering hints only — every consumer degrades without the producer:
	// PatientLinks joins the patients table and zk.ts reads
	// @ktb/patients/zk grant constants; fns.ts gates invites through
	// tenantZkOrClosed and inviteAcceptPath (Invites resolves via
	// serviceOption), and zk.ts calls the vault grant/envelope fns.
	optionalDeps: [invitesServicesPlugin.id, patientsServicesPlugin.id, vaultServicesPlugin.id],
	services: Layer.mergeAll(
		PatientProfilesLive,
		PatientLinksLive,
		PatientAuditAccessLive,
		PortalAccessLive,
	),
});

// Route subtree composed into the host's virtualRouteConfig: the route
// modules live in THIS package (src/routes/**), discovered by a
// physical() directory scan relative to the host's routes directory.
export const patientAccessRoutesPlugin = definePlugin({
	id: "patient-access.routes",
	meta: { keywords: ["patient-access", "routes", "patient"] },
	routes: [physical("/patient-access", "../../../../plugins/patient-access/src/routes")],
	// Route-registry def for the file-route subtree above —
	// the per-patient access page self-registers under :patientId.
	contributions: [
		routeContribution("patient-access.detail", {
			path: "/patient-access/:patientId",
			params: ["patientId"],
		}),
	],
});

/**
 * The clinical instances the access page mounts under, coupled by URL
 * only — the same ids the clinician plugin registers its portals with.
 * Both run loaders under the acting doctor (`subject: "doctor"`), so a
 * secretary manages the links of the doctor they act for.
 */
const CLINICAL_INSTANCES = ["doctor", "secretary"] as const;

/** Subpath segments under a portal prefix — "8/edit" → ["8", "edit"]. */
const accessSubpath = (path: string, prefix: string) =>
	path
		.slice(prefix.length)
		.replace(/^\/+|\/+$/g, "")
		.split("/");

/** <instance>/patient-access/<id> — shape only; ownership is checked by
 * the loader (and again inside `PatientLinks`). */
const accessGuard = (prefix: string) => (path: string) =>
	Effect.gen(function* () {
		const [head, tail] = accessSubpath(path, prefix);
		const id = Number(head);
		if (tail !== undefined || !Number.isInteger(id) || id <= 0) return false;
		const principal = yield* Principal;
		return principal !== null;
	});

/** The patient and its portal links — what the old /patient-access
 * route loaded through `patientLinksFn`. Forbidden and missing
 * patients collapse to the "missing" view, like the clinical pages. */
const accessLoader = (prefix: string) => (path: string) =>
	Effect.gen(function* () {
		const [head, tail] = accessSubpath(path, prefix);
		const id = Number(head);
		const principal = yield* Principal;
		if (principal === null || tail !== undefined || !Number.isInteger(id) || id <= 0) {
			return { view: "missing" };
		}
		const service = yield* PatientLinks;
		const links = yield* service
			.list(id)
			.pipe(Effect.catchTag("Forbidden", () => Effect.succeed(null)));
		if (links === null) return { view: "missing" };
		const db = yield* Db;
		const [patient] = yield* Effect.promise(() =>
			db
				.select({ id: patients.id, name: patients.name, email: patients.email })
				.from(patients)
				.where(and(eq(patients.id, id), eq(patients.ownerId, principal.userId))),
		);
		if (patient === undefined) return { view: "missing" };
		return { view: "detail", patient, links };
	});

/** Portal pages under /portal/<doctor|secretary>/patient-access/<id> —
 * the access surface lives inside the portal shell; the
 * /patient-access/$patientId route redirects here. */
export const patientAccessPagesPlugin = definePlugin({
	id: "patient-access.pages",
	meta: { keywords: ["patient-access", "ui", "patient"] },
	requiredDeps: [patientAccessServicesPlugin.id],
	pages: CLINICAL_INSTANCES.map((instance) => {
		const base = `/portal/${instance}/patient-access`;
		return {
			id: `patient-access.${instance}.record`,
			path: `${base}/*`,
			component: PatientAccessPortalPage,
			guard: accessGuard(base),
			loader: accessLoader(base),
		};
	}),
});

/** Single-concern plugins contributed by this module — the host
 * discovery contract (`discoverPlugins` reads this export). */
export const plugins: readonly Plugin[] = [
	patientAccessTablesPlugin,
	patientAccessServicesPlugin,
	patientAccessRoutesPlugin,
	patientAccessPagesPlugin,
];

// Compile-time dep registry: ids declared here are referenceable in
// requiredDeps/optionalDeps of any plugin that imports this module.
declare module "@physal/framework/kernel" {
	interface PluginRegistry {
		"patient-access.tables": true;
		"patient-access.services": true;
		"patient-access.routes": true;
		"patient-access.pages": true;
	}
}

// Route-registry key: the path literal must match the
// `routeContribution` meta above — `Routes.route()` types params off it.
declare module "@physal/framework/platform/routes" {
	interface RouteRegistry {
		"patient-access.detail": "/patient-access/:patientId";
	}
}
