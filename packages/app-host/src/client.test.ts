import { describe, expect, it } from "vitest";

import physalConfig from "../../../physal.config.ts";
import { PHYSAL_CLIENT_PKGS } from "./physal-client-pkgs.ts";

/**
 * PHYSAL_CLIENT_PKGS is a literal copy of physal.config.ts's `plugins`
 * list (the package-boundary arch rule forbids the runtime import in
 * client.ts): map VALUES are the @physal/framework package dir names
 * the config specifiers resolve to; map KEYS are the legacy
 * plugins/<dir> names that stamp `pkg` — kept identical to
 * physal-plugins.ts so server and client registries agree. This test
 * is the drift guard: adding a plugin to the config without updating
 * the map fails here.
 */
describe("physal client plugin set", () => {
	it("mirrors physal.config.ts plugins exactly", () => {
		const configured = new Set(
			physalConfig.plugins.map((specifier) =>
				specifier.replace(/^@physal\//, "").replace(/^framework\//, ""),
			),
		);
		expect(new Set(PHYSAL_CLIENT_PKGS.values())).toEqual(configured);
	});
});
