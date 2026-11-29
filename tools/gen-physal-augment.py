#!/usr/bin/env python3
"""Regenerate types/physal-augment.d.ts from the installed @physal/framework.

Physal packages augment PluginRegistry/RouteRegistry via `declare module`
blocks; ~24 target workspace-internal specifiers ("@physal/kernel",
"@physal/platform/routes") that don't resolve for consumers, so their ids
never reach `PluginId`. This script re-declares them against the
consumer-facing "@physal/framework/*" specifiers. Run after bumping the
@physal/framework pin: `python3 tools/gen-physal-augment.py`.
"""
import re, glob, os

root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
kernel_ids, route_ids = {}, {}
for f in glob.glob(os.path.join(root, 'node_modules/@physal/framework/packages/*/src/*.ts')):
    src = open(f).read()
    for m in re.finditer(r'declare module "(?:@physal/kernel|\.\./\.\./kernel/src/index\.ts)" \{\s*interface PluginRegistry \{(.*?)\}\s*\}', src, re.S):
        for km in re.finditer(r'"([^"]+)"\s*:\s*true', m.group(1)):
            kernel_ids[km.group(1)] = True
    for m in re.finditer(r'declare module "(?:@physal/platform/routes|\.\./\.\./platform/src/routes\.ts)" \{\s*interface RouteRegistry \{(.*?)\}\s*\}', src, re.S):
        for km in re.finditer(r'"([^"]+)"\s*:\s*"([^"]+)"', m.group(1)):
            route_ids[km.group(1)] = km.group(2)

out = ["/**", " * Compile-time plugin/route registry augmentation for `@physal/framework`.", " *", " * Physal packages declare their plugin ids via `declare module`", " * augmentations, but ~24 of them target the specifier", ' * `"@physal/kernel"` / `"@physal/platform/routes"` — workspace-internal', " * names that do not resolve for consumers of the single", " * `@physal/framework` package, so the augmentations are silently", " * dropped and `PluginId`/`RouteRegistry` keys go missing.", " * (Report upstream: physal should augment", ' * `"@physal/framework/kernel"` / `"@physal/framework/platform/routes"`.)', " *", " * This file re-declares those ids against the consumer-facing", " * specifiers. Entries mirror `declare module` blocks in", " * node_modules/@physal/framework/packages/<pkg>/src/*.ts — regenerate", " * with tools/gen-physal-augment.py if the physal pin changes.", " * Local plugins keep augmenting `@physal/framework/kernel`", " * directly from their own index.ts.", " */", "", "export {};", "", 'declare module "@physal/framework/kernel" {', "\tinterface PluginRegistry {"]
for k in sorted(kernel_ids):
    out.append(f'\t\t"{k}": true;')
out += ["\t}", "}", "", 'declare module "@physal/framework/platform/routes" {', "\tinterface RouteRegistry {"]
for k in sorted(route_ids):
    out.append(f'\t\t"{k}": "{route_ids[k]}";')
out += ["\t}", "}", ""]
open(os.path.join(root, 'types/physal-augment.d.ts'), 'w').write("\n".join(out))
print(f"wrote {len(kernel_ids)} kernel ids, {len(route_ids)} route ids")
