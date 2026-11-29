import { redirect } from "@tanstack/react-router";

import { createPluginFileRoute } from "@physal/framework/server-fns";

/**
 * /secretaries/login — redirect to /login/secretary (invite emails
 * and bookmarks may still point here). Gated on `secretaries.routes`
 * like the canonical page.
 */
export const Route = createPluginFileRoute("secretaries.routes")("/secretaries/login")({
	beforeLoad: () => {
		throw redirect({ href: "/login/secretary" });
	},
	component: () => null,
});
