// Composed schema: table definitions are owned next to their concept —
// plugins/<pkg>/src/schema.ts for plugin-owned tables and
// packages/<pkg>/src/schema.ts for port/infra-owned tables. The GENERATED
// ./schema.gen.ts (tools/gen-db-schema.mjs — `bun run gen:db-schema`,
// verified by the ci:db-schema task) re-exports every owner module so
// `@ktb/app-db/schema` stays the single import path WITHOUT @ktb/app-db
// depending on any owning package: the generated file reaches into
// owner sources by relative path, so owners keep importing tables from
// `@ktb/app-db/schema` (or their own module) without a workspace cycle.
//
// The physal platform tables come first: `@physal/framework/db/schema`
// is re-exported wholesale, then product-local owner modules add the
// clinical tables that did not migrate (patients, consultations, …).
export * from "@physal/framework/db/schema";
export * from "./schema.gen.ts";
