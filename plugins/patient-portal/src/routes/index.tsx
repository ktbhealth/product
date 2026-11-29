import { redirect } from "@tanstack/react-router";

import { createPluginFileRoute } from "@physal/framework/server-fns";

import { portalSessionFn } from "../fns.ts";

// Patient-portal home redirect: signed-in visitors land on the
// /portal/patient instance, anonymous ones on the patient sign-in page.
export const Route = createPluginFileRoute("patient-portal.routes")("/portal/")({
	beforeLoad: async () => {
		const { signedIn } = await portalSessionFn();
		throw redirect({ href: signedIn ? "/portal/patient" : "/login/patient" });
	},
	component: () => null,
});
