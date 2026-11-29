/**
 * Server-side page dispatch + request-middleware runner — delegated to
 * `@physal/framework/app-host/server` on the v0.2.0 swap (the local copy
 * was a migrated duplicate; physal owns the generic pipeline now).
 * Kept as a re-export so `@ktb/app-host/server` stays the consumer
 * specifier.
 */
export * from "@physal/framework/app-host/server";
