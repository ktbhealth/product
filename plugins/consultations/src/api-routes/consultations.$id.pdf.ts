import { Effect } from "effect";

import { audit } from "@physal/framework/audit";
import { Consultations } from "@ktb/consultations";
import { Patients } from "@ktb/patients";
import { recordSummary } from "@ktb/patients/record";
import { createPluginApiRoute, getDoctorUser, runAs } from "@physal/framework/server-fns";

/**
 * GET /api/consultations/:id/pdf — owner-only download of the anamnesis PDF.
 *
 * The route module lives in this package and is mounted into the host's
 * virtual route tree by `consultationsRoutesPlugin`
 * (physical("/api", "src/api-routes")); the session/runtime boundary is
 * @physal/server-fns, so no host imports are needed.
 */
export const Route = createPluginApiRoute("consultations.routes")("/api/consultations/$id/pdf")({
	server: {
		handlers: {
			GET: async ({ params }) => {
				const user = await getDoctorUser();
				const id = Number.parseInt(params.id, 10);
				if (!user || !Number.isFinite(id))
					return Response.json({ error: "not found" }, { status: 404 });

				// Non-owner → service fails Forbidden → same 404 as missing.
				const { detail, patient } = await runAs(
					user,
					Effect.gen(function* () {
						const consultations = yield* Consultations;
						const detail = yield* consultations
							.get(id, user.id)
							.pipe(Effect.catchTag("Forbidden", () => Effect.succeed(null)));
						// Sensitive-read audit: the PDF export ships the whole
						// record — record it once authz+fetch succeeded. ids only.
						if (detail !== null) {
							yield* audit({
								action: "consultations.export",
								targetType: "consultation",
								targetId: detail.id,
								tenantId: detail.tenantId,
								detail: { patientId: detail.patientId, via: "pdf" },
							});
						}
						if (!detail?.patientId) return { detail, patient: null };
						const patients = yield* Patients;
						const patient = yield* patients
							.get(user.id, detail.patientId)
							.pipe(Effect.catchTag("Forbidden", () => Effect.succeed(null)));
						return { detail, patient };
					}),
				);
				if (!detail) return Response.json({ error: "not found" }, { status: 404 });
				// a ZK row stores a `v1.` envelope — the server cannot
				// render it (fail closed; the client exports in the browser).
				if (detail.anamnesisRaw?.startsWith("v1.")) {
					return Response.json(
						{ error: "zero-knowledge record — render the PDF on an approved device" },
						{ status: 409 },
					);
				}
				if (!detail.anamnesis)
					return Response.json({ error: "consultation has no saved anamnesis" }, { status: 409 });

				// Lazy: this module sits in the client route tree, so a static
				// import would bundle pdfkit (Node lib) into the browser and
				// crash hydration on every page.
				const { renderAnamnesisPdf } = await import("@ktb/export-pdf");
				const pdf = await renderAnamnesisPdf({
					consultationId: detail.id,
					createdAt: detail.createdAt,
					patientName: detail.patientName,
					patientDetails: patient ? recordSummary(patient) : null,
					doctorName: user.doctor.name,
					consentAt: detail.consentAt,
					anamnesis: detail.anamnesis,
				});
				return new Response(new Uint8Array(pdf), {
					headers: {
						"content-type": "application/pdf",
						"content-disposition": `attachment; filename="anamnesis-consultation-${detail.id}.pdf"`,
						"cache-control": "private, no-store",
					},
				});
			},
		},
	},
});
