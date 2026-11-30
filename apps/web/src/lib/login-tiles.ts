// Login-tile collection — plugin-owned sign-in pages resolve the same
// offer set through @ktb/app-host/client without importing the
// composition root. This shim keeps the app-bound import path stable.
export { loginTileTargets, visibleLoginTiles } from "#/lib/registry.ts";
