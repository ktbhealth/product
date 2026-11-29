import { redirect } from "@tanstack/react-router";

import { createPluginFileRoute } from "@physal/framework/server-fns";

import { portalSessionFn } from "../fns.ts";

// Consultation deep-link redirect to its portal instance twin.
// Anonymous visitors land on the patient sign-in page; the target
// page's own guard decides whether the consultation is visible.
export const Route = createPluginFileRoute("patient-portal.routes")("/portal/consultations/$id")({
	beforeLoad: async ({ params }) => {
		const { signedIn } = await portalSessionFn();
		if (!signedIn) throw redirect({ href: "/login/patient" });
		throw redirect({ href: `/portal/patient/consultations/${params.id}` });
	},
	component: () => null,
});
