# infra/ci-hook — `ci` worker secrets runbook

GitHub org webhook receiver + token broker, deployed as the `ci`
Cloudflare Worker (`ci.ktbhealth.workers.dev`, `workers_dev: true`).
Source: `src/index.ts`; config: `wrangler.jsonc`.

This file is the ops runbook for the worker's **secrets** — they are
set by hand with `wrangler secret`, never committed. Values live in
the `ktb` cuora vault (`cuora://ktb/<name>`); the commented refs in the
repo-root `cuora.toml` are the canonical names.

## What the worker does

| Route         | Purpose                                                                                                                                                                                                             |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /`      | Org webhook endpoint — verifies `X-Hub-Signature-256`, then: `workflow_run` failures → ntfy alert; `repository` created/publicized/renamed → `repo-policy` dispatch to `ktbhealth/workspace`; everything else acked |
| `POST /token` | Mints ~1h GitHub App (lasius-bot) installation tokens so CI never stores long-lived credentials                                                                                                                     |
| `GET /health` | Liveness probe — `{ok, service}`                                                                                                                                                                                    |

The org webhook itself is **not** managed here — it is codified in the
workspace repo's `infra/github` Pulumi stack (`github.OrganizationWebhook`
→ this URL, events `repository` + `workflow_run`). Its signing secret
must equal `GITHUB_WEBHOOK_SECRET` below **and** the Pulumi config
`ktbhealth:githubWebhookSecret` — rotate both together.

## Secrets

Required:

| Secret                  | Source                              | Purpose                                                                                                                           |
| ----------------------- | ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `GITHUB_WEBHOOK_SECRET` | `cuora://ktb/github-webhook-secret` | HMAC-SHA256 verify of webhook deliveries. Must match the org webhook's configured secret (Pulumi `ktbhealth:githubWebhookSecret`) |

Optional — ntfy failure alerts (`workflow_run` completed with
failure/cancelled/timed_out):

| Secret            | Source                        | Purpose                                                                                    |
| ----------------- | ----------------------------- | ------------------------------------------------------------------------------------------ |
| `NTFY_URL`        | `cuora://ktb/ntfy-url`        | ntfy base URL (e.g. `https://ntfy.ktbhealth…` or self-hosted)                              |
| `NTFY_TOPIC`      | `cuora://ktb/ntfy-topic`      | Topic name appended to the URL                                                             |
| `NTFY_AUTH_TOKEN` | `cuora://ktb/ntfy-auth-token` | Sent as `Authorization: Bearer <token>`                                                    |
| `NTFY_AUTH`       | —                             | Escape hatch: full `Authorization` header value; wins over `NTFY_AUTH_TOKEN` when both set |

Unset `NTFY_URL`/`NTFY_TOPIC` → alerts silently skipped. The
`repository`-event dispatch failure path also notifies via ntfy.

Optional — GitHub App credentials (`POST /token` **and** the
`repo-policy` dispatch on repo create/publicize/rename; without them
repo events are logged and acked, `/token` answers 503):

| Secret                       | Source                             | Purpose                                                                                                     |
| ---------------------------- | ---------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `GITHUB_APP_ID`              | GitHub App settings (lasius-bot)   | App id — JWT `iss` claim                                                                                    |
| `GITHUB_APP_INSTALLATION_ID` | App → Installations                | Installation the tokens are minted for                                                                      |
| `GITHUB_APP_PRIVATE_KEY`     | App → "Generate a private key"     | PKCS#8 PEM, pasted verbatim (newlines are fine — the worker strips armor/whitespace)                        |
| `TOKEN_MINT_SECRET`          | generated (`openssl rand -hex 32`) | Bearer guarding `POST /token`                                                                               |
| `TOKEN_ALLOWED_REPOS`        | —                                  | Comma-separated `owner/repo` or bare repo allowlist for caller-narrowed mints; empty = installation default |

## Setting / rotating secrets

All commands run from `infra/ci-hook` (or anywhere wrangler resolves
the `wrangler.jsonc` — pass `--config` otherwise). Deploy code with
`bun run deploy` (`wrangler deploy`); secrets attach to the deployed
worker and take effect immediately, no redeploy needed.

Single secret, value never in shell history or argv:

```sh
cd infra/ci-hook
printf '%s' "$VALUE" | bunx wrangler secret put GITHUB_WEBHOOK_SECRET
```

From the vault (prod is the live env; `cuora get` prints the value):

```sh
cuora get --env prod cuora://ktb/github-webhook-secret \
  | bunx wrangler secret put GITHUB_WEBHOOK_SECRET
```

Several at once — stage a JSON file (names → values), then bulk-load
and delete it:

```sh
bunx wrangler secret bulk secrets.json   # {"NAME": "value", …}
```

Inspect what's set (names only, never values):

```sh
bunx wrangler secret list
```

Rotate = `put` the new value (overwrites) + update the other side:

- `GITHUB_WEBHOOK_SECRET` → also `pulumi config set
  ktbhealth:githubWebhookSecret` in workspace `infra/github` and
  `pulumi up`, or deliveries start failing HMAC.
- `GITHUB_APP_PRIVATE_KEY` → generate a new key on the App, `put` it;
  the old key stops working when GitHub retires it.
- `TOKEN_MINT_SECRET` → `put` the new value, then update every CI
  caller's bearer (callers are configured outside this repo).
- ntfy secrets → `put` each changed value; no other side to sync.

## Verify

```sh
curl -s https://ci.ktbhealth.workers.dev/health
# {"ok":true,"service":"ci-hook"}

bunx wrangler tail        # live logs while exercising routes
```

Webhook smoke test: GitHub org settings → Webhooks → the org hook →
"Redeliver" a recent delivery, or send a `ping` from the hook page —
expect `{"ok":true}` and a 200 in `wrangler tail`.

## Gotchas

- `wrangler secret put` prompts interactively when stdin is a TTY —
  always pipe (`printf |`) in scripts.
- Secrets are per-worker, per-environment. This worker has only the
  production deployment (`workers_dev`); there is no preview env.
- `cuora run`/`cuora env` do **not** deploy worker secrets — the vault
  is the source of truth for values, `wrangler secret` is the write
  path. Keep the commented `cuora.toml` refs in sync when adding a
  secret.
- The `/token` route is unauthenticated-by-webhook-signature by design
  (it's not a GitHub delivery) — `TOKEN_MINT_SECRET` is its only gate.
