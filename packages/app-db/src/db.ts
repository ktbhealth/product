import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { drizzle } from "drizzle-orm/d1";
import type { AnyD1Database } from "drizzle-orm/d1";

import { Binding, Db } from "@physal/framework/db";
import type { SqlDatabase } from "@physal/framework/db";

import * as schema from "./schema.ts";

/**
 * App-composed drizzle client: same `makeDb` contract as
 * `@physal/framework/db`, but the relational schema map is the FULL
 * composed schema (`./schema.ts` = `@physal/framework/db/schema` +
 * product-local owner modules), so `db.query.<table>` covers product
 * tables too — physal's own `makeDb` only knows platform tables.
 *
 * `Db`/`Binding` service tags stay physal's: `AppDbLive` provides the
 * same `Db` output, just built over the composed schema.
 */
export const makeDb = (database: SqlDatabase) =>
	drizzle(database as unknown as AnyD1Database, { schema });
export type DbClient = ReturnType<typeof makeDb>;

export const AppDbLive = Layer.effect(Db, Effect.map(Binding, makeDb));
