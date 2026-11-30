/**
 * Local `arch` Oxlint JS plugin — wraps @ktbhealth/workspace's
 * eslint-plugin-arch bundle and replaces TWO rules with local copies:
 *
 * 1. `plugin-contract` — also accepts `clientStub({...})` entries in
 * `plugins/<pkg>/src/client.ts`.
 * 2. `package-boundary` — drops the `schema.ts` basename exemption
 * plugin schema modules now import FK targets and the
 *    table DSL through `@physal/framework/<plugin>/schema` and
 *    `@physal/framework/db/{table,auth}` package specifiers, which drizzle-kit's
 *    tsx loader resolves as long as the dep edge is declared in
 *    package.json.
 *
 * Why: the published rules (v0.1.5@eslint-plugin-arch) predate both
 * changes. The upstream fixes live in ktbhealth/workspace
 * `packages/eslint-plugin-plugin-contract` and
 * `packages/eslint-plugin-package-boundary` — once they are tagged and
 * the dep bumped, delete this file and point `lint.jsPlugins` back at
 * `@ktbhealth/workspace/eslint-plugin-arch`.
 *
 * The rules below are local implementations of the upstream rules
 * (same AST checks) with the noted deltas: `clientStub` admitted for
 * client.ts entries only in plugin-contract (server index.ts manifests must
 * still use `definePlugin`), and `schema.ts` removed from the
 * package-boundary exemption list (`*.gen.*` and `*.test.*` stay —
 * schema.gen.ts is still a relative-path aggregation by design).
 */

import archPlugin from "@ktbhealth/workspace/eslint-plugin-arch";

const PLUGIN_ENTRY_RE = /(?:^|[/\\])plugins[/\\][^/\\]+[/\\]src[/\\](?:index|client)\.ts$/;
const CLIENT_ENTRY_RE = /(?:^|[/\\])client\.ts$/;
const KERNEL = "@physal/framework/kernel";

/* ------------------------------------------------------------------ */
/* Specifier aliasing for upstream rules                               */
/*                                                                     */
/* The upstream @ktbhealth/workspace arch rules hardcode the old       */
/* `@ktb/*` / `@ktbhealth/ui` specifiers. Product code now imports      */
/* `@physal/framework/*` (git dep on 9aia/physal). Rather than porting  */
/* each rule, wrap the affected rules and temporarily rewrite import    */
/* sources to their legacy specifier while the upstream visitor runs,  */
/* restoring them afterwards. Mapping mirrors the consumption swap:    */
/*   @physal/framework/ui[...]        -> @ktbhealth/ui[...]             */
/*   @physal/framework/<pkg>[/<sub>]  -> @ktb/<pkg>[/<sub>]             */
/* Rules wrapped: client-contract, driver-contract, plugin-route-gate, */
/* plugin-api-route-gate — the ones whose checks are pure specifier    */
/* string comparisons. tenant-scope is intentionally NOT wrapped: it   */
/* resolves `@ktb/*` specifiers to repo-relative paths that no longer  */
/* exist, so physal tenant-table imports go unchecked (known gap).     */
/* ------------------------------------------------------------------ */

const aliasSpecifier = (source) => {
	if (typeof source !== "string" || !source.startsWith("@physal/framework")) return source;
	if (source === "@physal/framework/ui" || source.startsWith("@physal/framework/ui/")) {
		return source.replace("@physal/framework/ui", "@ktbhealth/ui");
	}
	if (source.startsWith("@physal/framework/")) {
		return `@ktb/${source.slice("@physal/framework/".length)}`;
	}
	return source;
};

const aliasSourceNode = (node, restored) => {
	const source = node?.source;
	if (source === null || source === undefined || typeof source !== "object") return;
	const value = source.type === "Literal" ? source.value : undefined;
	const aliased = aliasSpecifier(value);
	if (aliased !== value) {
		restored.push([source, value]);
		source.value = aliased;
	}
};

const withSpecifierAlias = (rule) => ({
	...rule,
	create(context) {
		const visitors = rule.create(context);
		const wrapped = {};
		for (const [key, handler] of Object.entries(visitors)) {
			if (typeof handler !== "function") {
				wrapped[key] = handler;
				continue;
			}
			wrapped[key] = (node) => {
				const restored = [];
				try {
					if (node?.type === "Program") {
						for (const stmt of node.body ?? []) {
							if (
								stmt?.type === "ImportDeclaration" ||
								stmt?.type === "ExportAllDeclaration" ||
								(stmt?.type === "ExportNamedDeclaration" && stmt.source)
							) {
								aliasSourceNode(stmt, restored);
							}
						}
					} else {
						aliasSourceNode(node, restored);
					}
					return handler(node);
				} finally {
					for (const [source, value] of restored) source.value = value;
				}
			};
		}
		return wrapped;
	},
});

const ALIASED_RULES = new Set([
	"client-contract",
	"driver-contract",
	"plugin-route-gate",
	"plugin-api-route-gate",
]);

const rules = Object.fromEntries(
	Object.entries(archPlugin.rules).map(([name, rule]) => [
		name,
		ALIASED_RULES.has(name) ? withSpecifierAlias(rule) : rule,
	]),
);

const importedName = (spec) => spec.imported?.name ?? spec.imported?.value;

const namedImports = (program) => {
	const map = new Map();
	for (const stmt of program.body) {
		if (stmt.type !== "ImportDeclaration") continue;
		for (const spec of stmt.specifiers ?? []) {
			if (spec.type === "ImportSpecifier" && spec.local?.type === "Identifier") {
				map.set(spec.local.name, {
					source: stmt.source.value,
					imported: importedName(spec),
				});
			}
		}
	}
	return map;
};

const topLevelDeclarators = (program) => {
	const decls = new Map();
	for (const stmt of program.body) {
		const declaration =
			stmt.type === "VariableDeclaration"
				? stmt
				: stmt.type === "ExportNamedDeclaration" && stmt.declaration?.type === "VariableDeclaration"
					? stmt.declaration
					: undefined;
		if (!declaration) continue;
		for (const d of declaration.declarations) {
			if (d.id.type === "Identifier") decls.set(d.id.name, d);
		}
	}
	return decls;
};

const exportedNames = (program) => {
	const names = new Set();
	for (const stmt of program.body) {
		if (stmt.type !== "ExportNamedDeclaration") continue;
		const decl = stmt.declaration;
		if (decl?.type === "VariableDeclaration") {
			for (const d of decl.declarations) {
				if (d.id.type === "Identifier") names.add(d.id.name);
			}
		} else if (decl?.id?.type === "Identifier") {
			names.add(decl.id.name);
		}
		for (const spec of stmt.specifiers ?? []) {
			const exported = spec.exported?.name ?? spec.exported?.value;
			if (exported) names.add(exported);
		}
	}
	return names;
};

const isEntryInit = (init, imports, isClientEntry) => {
	const callee = init?.type === "CallExpression" ? init.callee : undefined;
	if (
		callee?.type !== "Identifier" ||
		init.arguments.length === 0 ||
		init.arguments[0]?.type !== "ObjectExpression"
	) {
		return false;
	}
	const binding = imports.get(callee.name);
	if (binding?.source !== KERNEL) return false;
	return (
		binding.imported === "definePlugin" || (isClientEntry && binding.imported === "clientStub")
	);
};

const pluginContract = {
	create(context) {
		return {
			Program(node) {
				if (!PLUGIN_ENTRY_RE.test(context.filename)) return;
				const isClientEntry = CLIENT_ENTRY_RE.test(context.filename);

				const imports = namedImports(node);
				const decls = topLevelDeclarators(node);
				const declarator = decls.get("plugins");
				const elements =
					declarator?.init?.type === "ArrayExpression" ? declarator.init.elements : undefined;

				if (
					!exportedNames(node).has("plugins") ||
					elements === undefined ||
					elements.length === 0
				) {
					context.report({
						node,
						message:
							"plugin entry must export `plugins` — a non-empty array of `definePlugin({...})` (or `clientStub({...})` in client.ts) plugins for host discovery (arch-plugin-contract/plugin-contract)",
					});
					return;
				}

				for (const el of elements) {
					// Migrated-plugin composition: a plugins/* manifest may
					// register plugin objects re-exported from
					// `@physal/framework/*` — the v0.2.0 swap moved generic
					// halves into physal packages while the local package
					// keeps the product `pkg` stamp and its own manifests
					// (e.g. plugins/jobs re-exports physal's queue/chrome
					// plugins alongside its clinical feed).
					if (el?.type === "Identifier") {
						const binding = imports.get(el.name);
						if (
							typeof binding?.source === "string" &&
							binding.source.startsWith("@physal/framework")
						) {
							continue;
						}
					}
					const init =
						el?.type === "Identifier"
							? decls.get(el.name)?.init
							: el?.type === "CallExpression"
								? el
								: undefined;
					if (init === undefined || !isEntryInit(init, imports, isClientEntry)) {
						context.report({
							node: el ?? node,
							message:
								'`plugins` entries must be `definePlugin({...})` calls (or `clientStub({...})` in client.ts) or consts initialized with them imported from "@physal/framework/kernel" (arch-plugin-contract/plugin-contract)',
						});
					}
				}
			},
		};
	},
};

/* ------------------------------------------------------------------ */
/* package-boundary — verbatim port of eslint-plugin-package-boundary  */
/* minus the `schema.ts` basename exemption. */
/* ------------------------------------------------------------------ */

/** `<abs>/plugins/<pkg>` (or packages/apps/evals) prefix of a filename. */
const PACKAGE_ROOT_RE = /^(.*[/\\])?(?:plugins|packages|apps|evals)[/\\][^/\\]+/;
// Upstream also exempts `schema\.tsx?` — dropped here: schema modules
// use package specifiers now. `*.gen.*` stays (schema.gen.ts is a
// generated relative-path aggregation) and `*.test.*` stays.
const BOUNDARY_EXEMPT_BASENAME_RE = /(?:^|[/\\])(?:[^/\\]*\.gen\.tsx?|[^/\\]*\.test\.tsx?)$/;

/** Resolve "." and ".." segments in a "/" -joined path. */
const normalizePath = (path) => {
	const parts = [];
	for (const seg of path.split("/")) {
		if (seg === "" || seg === ".") continue;
		if (seg === "..") parts.pop();
		else parts.push(seg);
	}
	return parts.join("/");
};

const BOUNDARY_MESSAGE =
	"relative import escapes the package root — import through the package's export map instead (arch-boundary/package-boundary)";

const packageBoundary = {
	create(context) {
		const filename = context.filename.replaceAll("\\", "/");
		const rootMatch = filename.match(PACKAGE_ROOT_RE);
		if (rootMatch === null || BOUNDARY_EXEMPT_BASENAME_RE.test(filename)) return {};
		// normalizePath drops the leading "/" — normalize the root the
		// same way so the prefix comparison below is apples-to-apples.
		const root = normalizePath(rootMatch[0]);

		const checkSource = (node, source) => {
			if (typeof source !== "string" || !source.startsWith(".")) return;
			const dir = filename.slice(0, filename.lastIndexOf("/") + 1);
			const resolved = normalizePath(`${dir}${source}`);
			if (resolved === root || resolved.startsWith(`${root}/`)) return;
			context.report({
				node,
				message: `${BOUNDARY_MESSAGE}: "${source}"`,
			});
		};

		return {
			ImportDeclaration(node) {
				checkSource(node, node.source?.value);
			},
			ExportNamedDeclaration(node) {
				if (node.source) checkSource(node, node.source.value);
			},
			ExportAllDeclaration(node) {
				if (node.source) checkSource(node, node.source.value);
			},
			ImportExpression(node) {
				const source = node.source;
				checkSource(node, source?.type === "Literal" ? source.value : undefined);
			},
		};
	},
};

export default {
	meta: { name: "arch" },
	rules: {
		...rules,
		"plugin-contract": pluginContract,
		"package-boundary": packageBoundary,
	},
};
