import Database from "better-sqlite3";
import { fileURLToPath } from "node:url";

import { applyMigrations } from "@physal/framework/db-sqlite/migrate";
import { wrapSqliteDatabase, type SqliteDatabase } from "@physal/framework/db-sqlite";
import type { SqlDatabase } from "@physal/framework/db";

import { makeDb, type DbClient } from "./db.ts";

/**
 * @ktb/app-db/testing — product test double for the DB port.
 *
 * Same contract as `@ktb/app-db/testing` (in-memory
 * better-sqlite3 + real drizzle migrations + fixture SQL), but the
 * migrations are the PRODUCT set (`packages/app-db/drizzle` — the
 * composed physal + local schema) and the drizzle client is the
 * composed-schema `makeDb` from `./db.ts`, so `db.query.<table>`
 * covers product tables too.
 */

/** Directory of drizzle-kit migrations applied to every test database. */
export const TEST_MIGRATIONS_DIR = fileURLToPath(new URL("../drizzle/", import.meta.url));

export interface TestDbOptions {
	/**
	 * `PRAGMA foreign_keys` on the underlying handle. Default `false` —
	 * parity with `@physal/db/testing`'s `makeD1` shim, which never enabled
	 * FK enforcement. Pass `true` to match D1/production enforcement.
	 */
	readonly foreignKeys?: boolean;
}

export interface TestDb {
	/** The raw `SqlDatabase` port (prepare/bind/run/all/batch/exec). */
	readonly d1: SqliteDatabase;
	/** The drizzle client built over `d1` — same as `makeDb(d1)`. */
	readonly db: DbClient;
	/** Close the underlying sqlite handle. */
	close(): void;
}

/**
 * In-memory `SqlDatabase` with every real migration applied, plus any
 * extra fixture SQL (`sql`) exec'd afterwards — seed INSERTs and
 * fixture-only tables that have no drizzle definition. Synchronous:
 * the handle is wrapped before returning, so no await is needed.
 */
export const makeTestD1 = (sql = "", options: TestDbOptions = {}): SqliteDatabase => {
	const sqlite = new Database(":memory:");
	sqlite.pragma(`foreign_keys = ${options.foreignKeys === true ? "ON" : "OFF"}`);
	applyMigrations(sqlite, TEST_MIGRATIONS_DIR);
	if (sql !== "") sqlite.exec(sql);
	return wrapSqliteDatabase(sqlite);
};

/**
 * {@link makeTestD1} plus the drizzle `DbClient` and `close()` — the
 * one-call fixture.
 */
export const makeTestDb = (sql = "", options: TestDbOptions = {}): TestDb => {
	const d1 = makeTestD1(sql, options);
	return { d1, db: makeDb(d1), close: () => d1.close() };
};

export type { DbClient, SqlDatabase };
