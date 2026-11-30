import { StethoscopeIcon } from "lucide-react";

import { definePlugin, type Plugin } from "@physal/framework/kernel";

/**
 * Client-safe mirror of ./index.ts — discovered by the browser bundle
 * through `@ktb/app-host/client` (import.meta.glob on
 * `plugins/<name>/src/client.ts`). The routes contribution degrades to
 * a marker (it is only consumed by route typegen); the chrome entry is
 * the /login picker tile the browser actually renders. Dep/system
 * fields mirror the server manifest — parity is asserted by
 * apps/web/src/plugins.test.ts. The generic auth surface
 * (auth.routes/auth.chrome) is mirrored by @physal/auth-plugin's own
 * client module — do not redeclare those ids here.
 */
export const authDoctorRoutesPlugin = definePlugin({
	id: "auth.doctor.routes",
	meta: { keywords: ["auth", "routes"] },
	system: true,
	// Mirrors authDoctorRoutesPlugin.optionalDeps (server index.ts).
	optionalDeps: ["doctors.services"],
});

export const authDoctorChromePlugin = definePlugin({
	id: "auth.doctor.chrome",
	meta: { keywords: ["auth", "ui"] },
	system: true,
	chrome: [
		{
			id: "auth.login.doctor",
			region: "app.login.tiles",
			order: 1,
			content: {
				kind: "loginTile",
				to: "/login/doctor",
				labelKey: "nav_doctor_login",
				fallback: "Doctor sign in",
				icon: StethoscopeIcon,
				requires: ["doctors.services", "clinician.portal"],
			},
		},
	],
});

/** Single-concern plugins contributed by this module — the client
 * discovery contract (`discoverPlugins` reads this export). */
export const plugins: readonly Plugin[] = [authDoctorRoutesPlugin, authDoctorChromePlugin];
