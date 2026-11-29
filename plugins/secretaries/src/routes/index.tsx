import { redirect } from "@tanstack/react-router";

import { createPluginFileRoute } from "@physal/framework/server-fns";

import { listSecretariesFn, sessionUserFn } from "../fns.ts";

// Redirect-only route: a doctor's secretaries live inside the doctor
// portal (/portal/doctor/secretaries). Anonymous visitors go to
// /login, accounts without a doctor profile of their own to the
// profile chooser.
export const Route = createPluginFileRoute("secretaries.routes")("/secretaries/")({
	beforeLoad: async () => {
		if (!(await sessionUserFn())) throw redirect({ href: "/login/doctor" });
	},
	loader: async () => {
		if ((await listSecretariesFn()) === null) throw redirect({ to: "/doctors/select" });
		throw redirect({ href: "/portal/doctor/secretaries" });
	},
	component: () => null,
});
