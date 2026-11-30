# KTB Health monorepo — agent guide

## Org repos — use them, don't reinvent

Sibling clones live next to this repo (`../<name>`); canonical sources
on GitHub under `github.com/ktbhealth/`. This repo is
`github.com/ktbhealth/product` (renamed from `ktbhealth/ktbhealth` —
old URLs redirect).

- **`ui`** (`@ktbhealth/ui`) — THE design system: Tailwind v4 tokens +
  React (`@react`) and Vue component libraries. Source of truth for all
  UI. Consumed via git-tag deps (`github:ktbhealth/ui#vX.Y.Z@react`).
  - Never copy/vendor components into apps — missing component? Add it
    in `ui`, tag a release (`git tag vX.Y.Z`), bump the dep here.
  - Never edit `node_modules/@ktbhealth/ui` — changes are lost.
  - Same rule for `slidev-theme-ktb` (deck theme) and any other
    `github:ktbhealth/*` dep: fix upstream, tag/commit, bump the dep.
- **`storybook`** — component catalog for `ui`. Before building any UI,
  check existing stories/usage (`bun run dev` → :3100). New components
  get stories there.
- **`project`** — myco ledger: proposals, ADRs, tasks across all org
  repos. Rules: `../project/AGENTS.md`. The loop:
  `myco status --prompt` at session start → track work with
  `myco todo add` / `proposal new` → `myco item set <ID> --status …`
  as you go → `myco handoff <ID>` when wrapping up. Never hand-edit
  `project/` files — myco verbs are the write path.
- **`presentation-draft`**, **`website-draft`**, **`slidev-theme-ktb`** —
  pitch/site/theme repos; not part of this build.
- **`docs`** — documentation site (Fumadocs + TanStack Start on
  Cloudflare Workers); product/architecture docs live there, not here.
  Do NOT hand-edit `repos/docs` content — generated pages come from
  `bun run db:erd`, and prose sync is owned by the `docs` peregrin
  workflow (workflows/docs in the metarepo). If your change makes docs
  stale, note it in the PR body; the sync agent picks it up.

## Commands

- `bun run check` — fmt + lint + typecheck (run before committing)
- `bun run test` — vitest per-package
- `bun run build` — production build (root builds apps/web)
- `bun run gen:route-types` — regenerate `plugins/*/src/route-types.d.ts`
  (generated; never hand-edit) after route changes
- `cd apps/web && bun run infra:deploy` — deploy to Cloudflare prod
  (needs cuora vault access)

### Platform admin / superadmin

Two ways into `/platform`: the `PLATFORM_ADMIN_EMAILS` env allowlist, or
the built-in `superadmin` RBAC role — seeded at `rbac.services` layer
build (`plugins/rbac/src/seed.ts`) with an `allow` grant for every
`PERMISSION_CATALOG` entry. Assign it to a user under `/platform/roles`
(subject = the account's `user.id`) and the `PlatformAdmin` gate admits
them via the `grantFor` hook in `@ktb/app-host`; the `superadmin`
audience then wildcard-admits every portal instance (`portalAdmits` in
`plugins/portal`). The seed is create-only: revoked grants stay revoked,
and a hand-made role squatting the name logs a boot warning instead of
being repaired. Sign-in surface: `/login/admin` (admin-only, no
sign-up). Clinical portals with `subject: "doctor"` still need an
acting doctor profile — superadmin does not impersonate.

### Email in dev

Outbound email is a driver behind the `@physal/framework/email` port (see
`@ktb/app-host` registration order): `EMAIL_STUB=1` logs messages
(default dev), Cloudflare `send_email` binding in prod, and
`@physal/framework/email-smtp` when `SMTP_URL` + `EMAIL_FROM` are set — works in both
`bun run dev` (workerd `cloudflare:sockets`) and `dev:node`. To capture
real messages locally, start the Mailpit service in the root
`compose.yaml` and point the app at it:

```
docker compose up -d
SMTP_URL=smtp://localhost:1026 EMAIL_FROM=noreply@ktb.local bun run dev
```

Web UI at http://localhost:8026; `docker compose down` stops it. Ports
1025/8025 are Mailpit's defaults — this setup uses 1026/8026 to avoid
clashing with other local mail catchers. If those are taken too, set
`MAILPIT_SMTP_PORT` / `MAILPIT_UI_PORT` for `docker compose` and adjust
`SMTP_URL` accordingly.

## Jobs in dev

Two transports behind the `@physal/framework/jobs-port` contract (enqueue port +
kind-dispatched consumer + `job_runs` projection):

- **Production** — Cloudflare Queue bindings (`AUDIO_QUEUE`,
  `THEME_ASSETS_QUEUE`) consumed by the apps/web worker.
- **Local** — `docker compose up -d` now includes Redis; run
  `bun apps/jobs-worker/src/main.ts` (or `REDIS_URL=… bun run worker`
  from `apps/jobs-worker`) to consume `ktb:jobs`. Producers enqueue via
  `makeJobs({ send: transport.send, db })` where `transport` is
  `@physal/framework/jobs-transport-redis`. `dev:node` keeps its SQLite queue for
  the audio/theme bindings; the Redis path is for new job kinds
  (eval runner first). `orchestrator.step` is registered here too
  (apps/jobs-worker/src/orchestration.ts) so durable orchestration
  runs locally — builtin kinds + the explicit `orchestrations` pack
  list in packs.ts + `orchestration_defs` rows. The worker composes
  no plugin manifests, but ambientContext carries the ./ambient.ts
  service slice (Db, Llm/Decisions factories, PlatformLlm/
  PlatformDecisions, EnvCorrector, optional LlmPort) so pack kinds
  resolve their ports; job kinds like `eval.run` still stay
  unregistered. See that module's doc.

## Conventions

- English everywhere (code, comments, commit messages).
- Domain logic as Effect services behind ports; adapters at the edge
  (see ADR-0001 in project repo — transcription sources, and the
  calendar/notification ports in P-008/P-009).
- Arch lint: plugins must not import from apps — inject via route
  composition (`api` objects in `apps/web/src/routes/`). Boundary
  rules come from the `arch/*` oxlint plugin shipped as
  `@ktbhealth/workspace` (`eslint-config-arch` preset —
  `arch.product()` in `vite.config.ts`): ports/plugins may not import
  adapters, use `node:*`/`bun:*`/`deno:*`/`cloudflare:*`/`workerd:*`,
  touch `process`/`Bun`/`Deno`, or hardcode provider literals (`@cf/*`
  model ids, provider endpoints). Adapters, apps/_, infra/_ and
  @ktb/app-host are the exempt edge; tests keep adapter-import bans but
  are exempt from platform/provider rules. Product-only overrides
  (packages/** import cycles, the apps/web impl-import ban +
  composition-root exceptions, vitest wiring) stay in
  `vite.config.ts`.
- packages/ vs plugins/: `plugins/` = registry citizens — they
  contribute tables/services/routes/nav/chrome/pages/panel AND can add
  capabilities other plugins consume (services, CQRS groups, events)
  with `requiredDeps`/`optionalDeps` ordering (see patients.services →
  consultations). Plugin ids follow `<domain>.<concern>`
  (`patients.services`, `platform.routes`) and deps always target those
  concern-level ids — never package names. `packages/` = infra BELOW the plugin system: ports,
  adapters, drivers, env composition (db, authz, tenant, bot, captcha)
  that plugins consume but that never join the registry. Rule of thumb:
  needs registry contributions or plugin-graph deps → `plugins/`;
  reusable infra → `packages/`. Generic platform code (kernel, db
  ports, auth, i18n, rbac, tenant, the registry plugins themselves)
  lives UPSTREAM in `@physal/framework` (git dep `github:9aia/physal`,
  see `physal.config.ts`) — never re-vendor it here. `@physal/framework/platform`
  is host infrastructure (admin gate, console shell, plugin_state)
  that lives below the plugin system but still contributes registry
  entries — `@ktb/app-host` registers its `plugins` manifests explicitly
  next to the `plugins/*` filesystem glob (T-088), with the migrated
  physal plugin modules composed in via
  `packages/app-host/src/physal-plugins.ts` (T-005). `@ktb/app-host`
  (`packages/app-host`) is the SANCTIONED composition root —
  `buildApp`/`createApp`/`defaultDrivers` are the seam where plugin
  manifests get registered, so it MAY import `plugins/*` packages;
  every other package in `packages/` must not import `plugins/`.
- Apps are composition roots: `apps/web/src/lib/` holds only
  app-bound wiring (i18n, server fns, runtime registration, deploy
  adapters). Generic logic belongs in packages — `chrome`/`pages`/
  `plugin-state` collection and the generic page dispatchers live in
  `@ktb/app-host/client` (`createAppDispatch`); the app's
  `app-dispatch.tsx` / `platform-dispatch.tsx` / `portal-dispatch.tsx`
  are thin bindings over them.
- Positioning: documentation-only — the physician decides, KTB
  records. No diagnosis/treatment/recommendation copy (T-021).
- Server fns validate wire input with effect/Schema — tolerate
  null/undefined/string coercions (see `normalizePatientId` in
  `plugins/consultations/src/fns.ts`).
- Generated files are never hand-edited: i18n output
  (`tools/i18n/{manifest,types,baseline}.gen.ts`),
  `routeTree.gen.ts`, `schema.gen.ts`, plugin `route-types.d.ts`,
  `cipher-specs.gen.ts`, drizzle migrations are regenerated by the
  toolchain (`vp build`/`check`, `gen:*`, `db:generate`).
- Tests: the repo-wide vitest coverage gate is 100% — partial/package
  runs fail on unrelated files. Scope runs per package
  (`cd <pkg> && bunx vitest run`) and don't chase the global threshold.
