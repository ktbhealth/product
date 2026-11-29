#!/usr/bin/env bun
/**
 * i18n:import-baseline — imports code-side catalogs into the DB as
 * `global`/`published` rows. Idempotent: existing rows
 * are never overwritten (the DB is canonical; panel edits win).
 *
 * Sources: the GENERATED baseline dataset `I18N_BASELINE` from
 * packages/i18n-catalog/src/baseline.gen.ts (regenerate with
 * `bun run gen:i18n-manifest` after catalog changes) — it already
 * carries apps/web/messages/*.json under the `app` namespace plus
 * every plugin catalog leaf: string values verbatim, paramMessage
 * leaves as their i18nTemplate with kind "text". Plain function
 * messages never reach the baseline (the generator skips them).
 *
 * Usage:
 *   bun run i18n:import-baseline [--db <sqlite path>]
 *   bun run i18n:import-baseline --sql <output.sql>
 *
 * Default DB: $DATABASE_URL or apps/web/data/app.db — the same file
 * `dev:node` uses. Migrations are applied first via @physal/db-sqlite.
 *
 * --sql mode (production re-import runbook): emits an idempotent
 * .sql file instead of touching a local database — every statement is
 * INSERT OR IGNORE / ON CONFLICT DO NOTHING, so it is safe to re-run
 * and never overwrites panel edits. Rows go through the same
 * validation as syncBaseline (prepareBaselineEntries). Apply with:
 *
 *   bun run i18n:import-baseline --sql /tmp/i18n-baseline.sql
 *   wrangler d1 execute <database> --remote --file=/tmp/i18n-baseline.sql
 *
 * The file ends with an i18n_revision bump so isolates pick up the new
 * catalog on their next stamp TTL — run it AFTER `bun run db:migrate`
 * (or the equivalent remote migration) has created the i18n tables.
 */
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { makeDb } from "@physal/framework/db";
import { makeSqliteDatabase } from "@physal/framework/db-sqlite";

import { I18N_BASELINE as PHYSAL_I18N_BASELINE } from "@physal/framework/i18n/baseline.gen";
import { LOCALE_META, PSEUDO_LOCALE } from "@physal/framework/i18n";
import { prepareBaselineEntries, syncBaseline } from "@physal/framework/i18n-plugin";
import { i18nLocales } from "@physal/framework/i18n-plugin/schema";

import { I18N_BASELINE } from "../packages/i18n-catalog/src/baseline.gen.ts";
import { I18N_MANIFEST } from "../packages/i18n-catalog/src/manifest.gen.ts";

const root = fileURLToPath(new URL("..", import.meta.url));

const argDb = process.argv.indexOf("--db");
const argSql = process.argv.indexOf("--sql");
const sqlPath = argSql !== -1 ? process.argv[argSql + 1] : null;
const dbPath =
	argDb !== -1
		? process.argv[argDb + 1]
		: (process.env.DATABASE_URL ?? join(root, "apps/web/data/app.db"));

const migrationsDir = join(root, "packages/app-db/drizzle");

// The generated baseline IS the import set — gen-i18n-manifest owns the
// catalog walk (app messages + plugin i18n.ts flattening, paramMessage
// → kind "text" template rows), so this tool cannot drift from it.
//
// @physal/framework ships its own baked baseline (physal plugin
// catalogs + the app messages as of the pinned tag). Product rows go
// first so fresh product catalogs win the INSERT OR IGNORE dedupe;
// physal rows fill only namespaces the product generator does not
// cover — product-owned namespaces (incl. "app") stay authoritative
// and stale physal copies can't resurrect removed keys.
const productNamespaces = new Set(I18N_BASELINE.map((row) => row.namespace));
const entries = [
	...I18N_BASELINE.map((row) => ({
		namespace: row.namespace,
		key: row.key,
		locale: row.locale,
		...(row.kind === "text" ? { kind: "text" } : {}),
		value: row.value,
	})),
	...PHYSAL_I18N_BASELINE.filter((row) => !productNamespaces.has(row.namespace)).map((row) => ({
		namespace: row.namespace,
		key: row.key,
		locale: row.locale,
		...(row.kind === "text" ? { kind: "text" } : {}),
		value: row.value,
	})),
];

const reportProblems = (result) => {
	for (const bad of result.invalid) {
		console.warn(
			`  invalid ${bad.entry.namespace}.${bad.entry.key} [${bad.entry.locale}]: ${bad.error}`,
		);
	}
	if (result.invalid.length > 0) process.exitCode = 1;
};

if (sqlPath !== null) {
	// ---- --sql mode: emit an idempotent .sql file for wrangler d1 ----
	const prepared = prepareBaselineEntries(entries);
	const rows = prepared.rows;

	const lit = (v) => `'${String(v).replaceAll("'", "''")}'`;
	const stmts = [];

	// Locales — runtime data; new locales need no rebuild.
	// enabled = code !== 'qps', same rule as the runtime seed/import.
	const localeRows = Object.entries(LOCALE_META).map(
		([code, meta]) =>
			`(${lit(code)}, ${lit(meta.endonym)}, ${lit(JSON.stringify(meta.fallbacks))}, ${
				code === PSEUDO_LOCALE ? 0 : 1
			})`,
	);
	stmts.push(
		`INSERT OR IGNORE INTO i18n_locales (code, endonym, fallbacks, enabled) VALUES\n${localeRows.join(",\n")};`,
	);

	// Namespaces — same set syncBaseline registers (all entries, valid
	// or not, matching the DB path).
	const namespaces = [...new Set(entries.map((e) => e.namespace))];
	const nsRows = namespaces.map((ns) => `(${lit(ns)})`);
	stmts.push(`INSERT OR IGNORE INTO i18n_namespaces (namespace) VALUES\n${nsRows.join(",\n")};`);

	// Messages — chunked multi-row INSERT OR IGNORE on the composite
	// PK. created_at/updated_at/draft_value fall back to column
	// defaults (NULL / unixepoch), matching syncBaseline's inserts.
	const MSG_COLS =
		"(namespace, key, locale, scope, scope_id, kind, value, status, params, version)";
	const MSG_CHUNK = 100;
	for (let i = 0; i < rows.length; i += MSG_CHUNK) {
		const chunk = rows.slice(i, i + MSG_CHUNK);
		const values = chunk.map(
			(r) =>
				`(${lit(r.namespace)}, ${lit(r.key)}, ${lit(r.locale)}, ${lit(r.scope)}, ${lit(
					r.scopeId,
				)}, ${lit(r.kind)}, ${lit(r.value)}, ${lit(r.status)}, ${lit(
					JSON.stringify(r.params),
				)}, ${r.version})`,
		);
		stmts.push(`INSERT OR IGNORE INTO i18n_messages ${MSG_COLS} VALUES\n${values.join(",\n")};`);
	}

	// Published rows landed → bump the catalog revision so isolates
	// reload on their next stamp TTL (same as syncBaseline's bump).
	if (rows.length > 0) {
		stmts.push(
			"INSERT INTO i18n_revision (id, revision) VALUES (1, 1)\n" +
				"ON CONFLICT(id) DO UPDATE SET revision = revision + 1;",
		);
	}

	const header = [
		"-- Generated by tools/import-i18n-baseline.mjs --sql",
		"-- Idempotent baseline import: safe to re-run, never overwrites",
		"-- existing rows (INSERT OR IGNORE on the PKs).",
		"-- Apply: wrangler d1 execute <database> --remote --file=<this file>",
		"",
	].join("\n");
	writeFileSync(resolve(sqlPath), `${header}${stmts.join("\n\n")}\n`);

	console.log(
		`i18n:import-baseline --sql → ${resolve(sqlPath)}\n` +
			`  message rows: ${rows.length}\n` +
			`  skipped (in-batch duplicates): ${prepared.skipped}\n` +
			`  invalid: ${prepared.invalid.length}\n` +
			`  (pre-existing DB rows are skipped at apply time via OR IGNORE)`,
	);
	reportProblems(prepared);
} else {
	const sqlDb = makeSqliteDatabase({ filename: resolve(dbPath), migrate: migrationsDir });
	const db = makeDb(sqlDb);

	const result = await syncBaseline(db, entries, I18N_MANIFEST);

	// Locale rows — runtime data; new locales need no rebuild.
	for (const [code, meta] of Object.entries(LOCALE_META)) {
		await db
			.insert(i18nLocales)
			.values({
				code,
				endonym: meta.endonym,
				fallbacks: meta.fallbacks,
				// Pseudo-locales stay disabled on import — same rule as the
				// runtime seed; admins opt in via /platform/i18n.
				enabled: code !== PSEUDO_LOCALE,
			})
			.onConflictDoNothing();
	}

	console.log(
		`i18n:import-baseline → ${dbPath}\n` +
			`  inserted: ${result.inserted}\n` +
			`  skipped (already present): ${result.skipped}\n` +
			`  invalid: ${result.invalid.length}`,
	);
	reportProblems(result);
}
