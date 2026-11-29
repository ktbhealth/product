import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { physical } from "@tanstack/virtual-file-routes";

import { auditServicesPlugin } from "@physal/framework/audit";
import { integrityServicesPlugin } from "@physal/framework/integrity";
import { consultations } from "@ktb/app-db/schema";
import { definePlugin, type Plugin } from "@physal/framework/kernel";
import {
	notificationIngestion,
	notificationIngestMessages,
} from "@physal/framework/notifications-port";
import { ConsultationCreated } from "./api.ts";
import { platformAdminPlugin, platformPanelPlugin } from "@physal/framework/platform";
import { routeContribution } from "@physal/framework/platform/routes";
import { jobKindContribution } from "@physal/framework/platform/capabilities";
import { patientAccessServicesPlugin } from "@ktb/patient-access";
import { rbacServicesPlugin } from "@physal/framework/rbac-plugin";
import {
	Patients,
	patientsServicesPlugin,
	type AdminPatientRow,
	type OwnerOption,
} from "@ktb/patients";
import { vaultServicesPlugin } from "@physal/framework/vault";
import { ClipboardListIcon } from "lucide-react";

import { ConsultationsPlatformPage } from "./platform-page.tsx";
import {
	ConsultationsDashboardSections,
	ConsultationsDashboardStats,
} from "./views/ConsultationsDashboard.tsx";
import { Consultations, ConsultationsLive } from "./service.ts";
import { ConsultationsQueries } from "./api.ts";
import { AUDIO_TRANSCRIPTION_JOB_KIND } from "./audio-jobs.ts";
import type { AdminConsultationRow } from "./queries.ts";
import {
	ConsultationsQueriesLive,
	PatientDeleteCascadeLive,
	PatientRecordConsultationsLive,
} from "./cqrs.ts";

// Public surface — the implementation lives in focused modules; every
// name index.ts exported before the split is re-exported here so
// `@ktb/consultations` importers are unaffected.
export {
	ANAMNESIS_ENTITY_TYPE,
	BACKFILL_BATCH,
	HISTORY_LIMIT,
	type ConsultationIntegrityReport,
	type HistoryRow,
	type PatientHistoryRows,
} from "./anamnesis.ts";
export {
	AUDIO_RETRY_STATUSES,
	AUDIO_ROUTE_STATUSES,
	AUDIO_TRANSCRIPTION_JOB_KIND,
	attachAudioRecord,
	audioJobRecord,
	audioJobRow,
	beginAudioJob,
	completeAudioJob,
	failAudioJob,
	listAudioJobRows,
	markAudioQueued,
	markAudioRouteStatus,
	requeueAudioJob,
	saveCorrectedTranscript,
	type AudioJobFields,
	type AudioJobRecord,
	type AudioJobRow,
	type AudioRouteStatus,
} from "./audio-jobs.ts";
export {
	ConsultationsQueriesLive,
	PatientDeleteCascadeLive,
	PatientRecordConsultationsLive,
} from "./cqrs.ts";
export {
	appendTranscript,
	consultationTenantId,
	createConsultation,
	deleteConsultationRow,
	finishConsultation,
	ownsBot,
} from "./lifecycle.ts";
export {
	listAllConsultations,
	type AdminConsultationRow,
	type PortalConsultationRow,
	type PortalConsultationSummaryRow,
} from "./queries.ts";
export { Consultations, ConsultationsLive } from "./service.ts";
export {
	serializeAnamnesis,
	type AttachAnamnesisInput,
	type ConsultationDetail,
	type ConsultationRow,
	type ConsultationSummary,
	type SaveConsultationInput,
	type SignedVersion,
} from "./shared.ts";
export { consultationScope } from "./tenant-visibility.ts";
export {
	consultationAudioMachine,
	AUDIO_RETRY_SOURCES,
	type ConsultationAudioEvent,
	type ConsultationAudioStatus,
} from "./audio-status.ts";

export const consultationsTablesPlugin = definePlugin({
	id: "consultations.tables",
	meta: { keywords: ["consultations", "tables"] },
	tables: { consultations },
});

export const consultationsServicesPlugin = definePlugin({
	id: "consultations.services",
	meta: { keywords: ["consultations", "services"] },
	requiredDeps: [patientsServicesPlugin.id, platformAdminPlugin.id],
	// Audit + integrity writes resolve via serviceOption — the dep edges
	// are ordering hints only; absence of either is legal. Vault and
	// patient-access are the same shape: ZK paths resolve Vault via
	// serviceOption and read clinic_keys through tenantIsZk, while the
	// views call patient-access/vault server fns (invite, portal
	// readers, DEK envelopes, grants) that degrade to hidden/failed
	// features when those plugins are absent. PortalAccess is
	// the same again: the portal* reads gate on the patient-access
	// plugin's active-link port, absent → fail closed. rbac.services
	// orders first so the Permissions port record authz consumes is
	// composed (still optional — absent fails record checks closed).
	optionalDeps: [
		auditServicesPlugin.id,
		integrityServicesPlugin.id,
		patientAccessServicesPlugin.id,
		rbacServicesPlugin.id,
		vaultServicesPlugin.id,
	],
	// Notification ingestion (@physal/notifications-port): consultation
	// creation projects into a console-notification draft. The app host
	// collects this into `NotificationIngestions` at composition — the
	// notifications consumer needs no dep edge back to this plugin.
	notificationIngestions: [
		notificationIngestion(ConsultationCreated, (e, { zk, locale }) => {
			const t = notificationIngestMessages(locale);
			return {
				userId: e.userId,
				kind: "consultation.created",
				title: t.titles.consultationCreated,
				body: zk ? undefined : e.source,
			};
		}),
	],
	services: Layer.mergeAll(
		ConsultationsLive,
		ConsultationsQueriesLive,
		PatientRecordConsultationsLive,
		PatientDeleteCascadeLive,
	),
	// capability declaration — transcription.audio rides the
	// dedicated audio consumer normalizer (not the generic
	// job-handler registry), so `registered` stays false in
	// jobKindInfo while the kind remains dispatchable through the
	// queue. Not schedulable: payloads carry recording refs that only
	// the upload flow can mint.
	contributions: [
		jobKindContribution(AUDIO_TRANSCRIPTION_JOB_KIND, {
			description:
				"Audio transcription — payload carries recording/object refs minted by the upload flow; consumed by the dedicated audio normalizer on AUDIO_QUEUE.",
		}),
	],
});

/** CQRS surface (E.20): the query group declared in ./api.ts, folded
 * into the app-wide query bus by the host. The patients-owned groups
 * this package also handles (`PatientRecordConsultationsQueries`,
 * `PatientCascadeCommands`) are declared on patients.cqrs — the
 * package-granular enable gate keys off the declaring package. */
export const consultationsCqrsPlugin = definePlugin({
	id: "consultations.cqrs",
	meta: { keywords: ["consultations", "cqrs"] },
	cqrs: { queries: [ConsultationsQueries] },
});

// Route subtree composed into the host's virtualRouteConfig:
// the route modules live in THIS package (src/routes/**) and are
// discovered by a physical() directory scan. The directory path is
// resolved relative to the host's routes directory
// (apps/web/src/routes) — "../../../../" escapes to the repo root —
// and the modules reach the app runtime through @physal/server-fns, so
// the plugin owns routes end to end with zero host route files.
export const consultationsRoutesPlugin = definePlugin({
	id: "consultations.routes",
	meta: { keywords: ["consultations", "routes"] },
	routes: [
		physical("/consultations", "../../../../plugins/consultations/src/routes"),
		// API subtree: /api/consultations/:id/{audio,pdf}, /api/transcribe and
		// /api/patients/:id/export — owner-only record/audio/export endpoints.
		// Route modules must live directly in src/api-routes/ — the generator
		// scans every file in the mounted directory.
		physical("/api", "../../../../plugins/consultations/src/api-routes"),
	],
	// Route-registry defs for the file-route subtree above —
	// page descriptors (e.g. /platform/consultations) self-register.
	contributions: [
		routeContribution("consultations.list", { path: "/consultations" }),
		routeContribution("consultations.new", { path: "/consultations/new" }),
		routeContribution("consultations.detail", {
			path: "/consultations/:id",
			params: ["id"],
		}),
	],
});

// Chrome contributions: the console sidebar entry lives in a
// `chrome` region; the dep edge orders it after the platform shell.
export const consultationsChromePlugin = definePlugin({
	i18nKeys: {
		labels: {
			"/consultations": "nav_consultations",
			"/platform/consultations": "nav_consultations",
		},
		groups: { "Domain data": "panel_group_domain_data" },
	},
	id: "consultations.chrome",
	meta: { keywords: ["consultations", "ui"] },
	requiredDeps: [platformPanelPlugin.id],
	chrome: [
		{
			id: "consultations.sidebar",
			region: "portal.sidebar",
			content: {
				kind: "sidebarItem",
				item: {
					to: "/platform/consultations",
					label: "Consultations",
					icon: ClipboardListIcon,
					group: "Domain data",
				},
			},
		},
		// Boundary CTAs: the replaceable 404/error surfaces render
		// host-collected `app.*.actions` chrome — this plugin owns the
		// clinical destination they point at.
		{
			id: "consultations.notfound.action",
			region: "app.notFound.actions",
			content: { kind: "link", to: "/consultations", label: "Consultations" },
		},
		{
			id: "consultations.error.action",
			region: "app.error.actions",
			content: { kind: "link", to: "/consultations", label: "Consultations" },
		},
		// /platform dashboard slots: the console landing page is a
		// generic shell — this plugin contributes its stat cells and the
		// consultations section through the portal.dashboard.* regions.
		// Rows arrive via ConsultationsDashboardContext, which the
		// /platform layout provides from adminListConsultationsFn.
		{
			id: "consultations.dashboard.stats",
			region: "portal.dashboard.stats",
			when: { paths: ["/platform"] },
			content: { kind: "component", component: ConsultationsDashboardStats },
		},
		{
			id: "consultations.dashboard.sections",
			region: "portal.dashboard.sections",
			when: { paths: ["/platform"] },
			content: { kind: "component", component: ConsultationsDashboardSections },
		},
	],
});

// Panel (system console) contribution: /platform/consultations is
// mounted by the platform plugin's physical route subtree; this plugin
// only declares the page descriptor. The dep edge orders it after the
// platform shell.
export const consultationsPanelPlugin = definePlugin({
	id: "consultations.panel",
	requiredDeps: [platformPanelPlugin.id],
	meta: {
		keywords: ["consultations", "ui"],
		name: "Consultations",
		description: "Consultation records and audio jobs",
		icon: ClipboardListIcon,
	},
	panel: {
		pages: [
			{
				id: "consultations.admin",
				path: "/platform/consultations",
				component: ConsultationsPlatformPage,
				// Cross-owner listing for the console — the service
				// re-checks the PlatformAdmin gate; Forbidden collapses
				// to the same empty table the old server fn returned.
				loader: () =>
					Effect.gen(function* () {
						const consultations = yield* Consultations;
						const patientsSvc = yield* Patients;
						// backfill: each admin console visit materializes a
						// batch of version-1 hashes for pre-versioning anamneses —
						// idempotent, self-draining, no runbook step.
						yield* consultations
							.adminBackfillVersions()
							.pipe(Effect.catchTag("Forbidden", () => Effect.succeed(null)));
						const [rows, owners, patientRows] = yield* Effect.all([
							consultations
								.adminList()
								.pipe(
									Effect.catchTag("Forbidden", () => Effect.succeed([] as AdminConsultationRow[])),
								),
							patientsSvc
								.adminOwners()
								.pipe(Effect.catchTag("Forbidden", () => Effect.succeed([] as OwnerOption[]))),
							patientsSvc
								.adminList()
								.pipe(Effect.catchTag("Forbidden", () => Effect.succeed([] as AdminPatientRow[]))),
						]);
						return {
							consultations: rows,
							owners,
							patients: patientRows.map((p) => ({
								id: p.id,
								name: p.name,
								ownerId: p.ownerId,
								ownerName: p.ownerName ?? p.ownerEmail ?? "",
							})),
						};
					}),
			},
		],
	},
});

/** Single-concern plugins contributed by this module — the host
 * discovery contract (`discoverPlugins` reads this export). */
export const plugins: readonly Plugin[] = [
	consultationsTablesPlugin,
	consultationsServicesPlugin,
	consultationsCqrsPlugin,
	consultationsRoutesPlugin,
	consultationsChromePlugin,
	consultationsPanelPlugin,
];

// Compile-time dep registry: ids declared here are referenceable in
// requiredDeps/optionalDeps of any plugin that imports this module.
declare module "@physal/framework/kernel" {
	interface PluginRegistry {
		"consultations.tables": true;
		"consultations.services": true;
		"consultations.cqrs": true;
		"consultations.routes": true;
		"consultations.chrome": true;
		"consultations.panel": true;
	}
}

// Route-registry keys: the path literal must match the
// `routeContribution` meta above — `Routes.route()` types params off it.
declare module "@physal/framework/platform/routes" {
	interface RouteRegistry {
		"consultations.list": "/consultations";
		"consultations.new": "/consultations/new";
		"consultations.detail": "/consultations/:id";
	}
}
