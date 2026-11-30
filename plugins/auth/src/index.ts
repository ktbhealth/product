import { StethoscopeIcon } from "lucide-react";
import { route } from "@tanstack/virtual-file-routes";

import { doctorsServicesPlugin } from "@ktb/doctors";
import { definePlugin, type Plugin } from "@physal/framework/kernel";
import { routeContribution } from "@physal/framework/platform/routes";

/**
 * Doctor sign-in surface — the clinical half of the auth plugin that
 * the @physal/framework migration severed on purpose (physal owns no
 * clinical domain). @physal/auth-plugin owns the generic credential
 * surface — `/api/auth/*`, `/forgot-password`, `/reset-password`,
 * `/login/admin` and the session chrome — registered separately under
 * the same `auth` package stamp (physal/plugins/auth). This module
 * contributes only `/login/doctor` and its `/login` picker tile.
 *
 * Discovered through the plugins/* glob like every local plugin, so
 * `pkg` stays `auth` — the package-granular enable gate treats both
 * halves as one deployable unit.
 */
export const authDoctorRoutesPlugin = definePlugin({
	id: "auth.doctor.routes",
	meta: { keywords: ["auth", "routes"] },
	system: true,
	// /login/doctor calls the doctors plugin's doctorContextFn /
	// ensureDoctorProfileFn after sign-in — ordering hint only (optional,
	// never required: auth is system and must compose even when the
	// doctors plugin is absent; the fns then fail at call time).
	optionalDeps: [doctorsServicesPlugin.id],
	routes: [route("login/doctor", "../../../../plugins/auth/src/routes/login.tsx")],
	// Route-registry def for the page route above — the path literal
	// must match the `routeContribution` meta.
	contributions: [routeContribution("auth.login.doctor", { path: "/login/doctor" })],
});

/**
 * /login picker tile: the doctor sign-in flow needs the doctors
 * package (profile creation) and the clinician portal live — same
 * gates the old host-side role list applied.
 */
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

/** Single-concern plugins contributed by this module — the host
 * discovery contract (`discoverPlugins` reads this export). */
export const plugins: readonly Plugin[] = [authDoctorRoutesPlugin, authDoctorChromePlugin];

// Compile-time dep registry: ids declared here are referenceable in
// requiredDeps/optionalDeps of any plugin that imports this module.
declare module "@physal/framework/kernel" {
	interface PluginRegistry {
		"auth.doctor.routes": true;
		"auth.doctor.chrome": true;
	}
}

// Route-registry keys: the path literal must match the
// `routeContribution` meta above — `Routes.route()` types params off it.
declare module "@physal/framework/platform/routes" {
	interface RouteRegistry {
		"auth.login.doctor": "/login/doctor";
	}
}
