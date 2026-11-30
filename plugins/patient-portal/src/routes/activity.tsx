import { redirect } from "@tanstack/react-router";

import { createPluginFileRoute } from "@physal/framework/server-fns";

import { portalSessionFn } from "../fns.ts";

// Activity-page redirect: the patient-facing access log lives inside
// the portal instance at /portal/patient/activity. Anonymous visitors
// land on the patient sign-in page.
export const Route = createPluginFileRoute("patient-portal.routes")("/portal/activity")({
	beforeLoad: async () => {
		const { signedIn } = await portalSessionFn();
		throw redirect({ href: signedIn ? "/portal/patient/activity" : "/login/patient" });
	},
	component: () => null,
});
