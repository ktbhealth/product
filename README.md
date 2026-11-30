# KTB Health

> KTB turns medical conversations into lasting clinical knowledge.

[![ci](https://github.com/ktbhealth/product/actions/workflows/ci.yml/badge.svg)](https://github.com/ktbhealth/product/actions/workflows/ci.yml)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Doctors should spend the consultation looking at the patient, not typing
into an EMR. KTB captures the consultation conversation, transcribes it,
and drafts a structured anamnesis in which every section cites the
transcript sentences it came from. The physician reviews, edits, and
approves the final record — **KTB documents; it never diagnoses or
recommends treatment.**

![Consultation review: the transcript on the left, the eight-section anamnesis with transcript evidence on the right](docs/screenshots/consultation-review.png)

|                      |                                                                                                      |
| -------------------- | ---------------------------------------------------------------------------------------------------- |
| **Live demo**        | <https://ktb-web-web-prod-xq4sdwfkdnh3pk3y.ktbhealth.workers.dev>                                    |
| **Video (≤ 3 min)**  | `<VIDEO_URL>` — replace with the submission video link                                               |
| **Run locally**      | `bun install && bun run demo` — no accounts, keys, or external services ([details](#run-it-locally)) |
| **HackBrasil track** | Saúde & bem-estar                                                                                    |
| **License**          | [MIT](LICENSE)                                                                                       |

**Em português:** o KTB Health grava a consulta, transcreve e monta um
rascunho de anamnese estruturada em que cada seção aponta as frases da
transcrição que a sustentam. O médico revisa, edita e aprova — o KTB
documenta, não diagnostica nem prescreve. Para rodar localmente:
`bun install && bun run demo`, abra <http://localhost:3000>, clique em
**Sign in → I am a doctor** e entre com `user@ktb.test` /
`dev-password-123`. Não precisa de chave de API, conta ou serviço externo;
todos os dados são sintéticos. A interface troca para pt-BR no seletor de
idioma da página inicial (ou com `?locale=pt-BR`).

## Contents

- [For HackBrasil judges](#for-hackbrasil-judges)
- [Run it locally](#run-it-locally)
- [What KTB does](#what-ktb-does)
- [How it works](#how-it-works)
- [Engineering quality](#engineering-quality)
- [Security and privacy](#security-and-privacy)
- [Problem and impact](#problem-and-impact)
- [Metrics and validation status](#metrics-and-validation-status)
- [Competitive landscape](#competitive-landscape)
- [HackBrasil rules compliance](#hackbrasil-rules-compliance)
- [Repository layout](#repository-layout)
- [Commands](#commands)

## For HackBrasil judges

Three ways to evaluate, fastest first:

1. **Watch** the video linked above.
2. **Use the live demo.** Credentials are intentionally not committed to
   this repository — use the disposable demo account supplied in the
   private HackBrasil submission.
3. **Run it on your machine** with one command — see
   [Run it locally](#run-it-locally). Everything external (AI, email,
   captcha, queues, storage) is replaced by deterministic local
   stand-ins, so the result does not depend on network, quota, or keys.

Golden path (about 3 minutes, same steps on the live demo and locally):

1. Sign in as the demo doctor.
2. Open **Consultations** and open the seeded consultation — a synthetic
   pt-BR low-back-pain consult. The transcript is on the left and the
   eight-section anamnesis on the right; expand **evidence** under any
   section to see the exact transcript sentences behind it.
3. Click **+ New consultation**. Declare patient consent, then either
   capture audio or use the built-in sample transcript.
4. Click **Generate anamnesis →** and review the draft: each section is
   editable and carries a confidence label and its evidence.
5. Click **Save consultation**, then **Download PDF**.
6. Export the same record as FHIR R4 or openEHR (see
   [API checks](#check-it-from-the-terminal)).

Where each evaluation criterion (rules §9.1) can be checked:

| Criterion                | Where to look                                                                                                                                                                                                           |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Technical execution      | The live demo and the one-command local run above; the golden path works end to end, from consent to PDF/FHIR/openEHR export.                                                                                           |
| Technical implementation | [How it works](#how-it-works) and [Engineering quality](#engineering-quality): ports-and-adapters architecture enforced by lint rules, a 100% coverage gate in CI, and an evaluation harness for transcription quality. |
| Impact                   | [Problem and impact](#problem-and-impact) and [Metrics and validation status](#metrics-and-validation-status) — including what is **not** validated yet.                                                                |
| Communication            | This README, the video, and [`docs/hackathon-demo-runbook.md`](docs/hackathon-demo-runbook.md).                                                                                                                         |

## Run it locally

**Requirements:** [Bun](https://bun.sh) 1.4 or newer and
[Node.js](https://nodejs.org) 22 or newer (CI runs on 22; the steps
below were verified on 24). No Docker, database server, Cloudflare
account, or API key.

```bash
git clone https://github.com/ktbhealth/product.git
cd product
bun install     # "Blocked 1 postinstall" is expected (onnxruntime-node, evals only)
bun run demo    # seeds a local SQLite file, then starts http://localhost:3000
```

`bun run demo` is `bun run db:seed -- --sqlite && bun run dev:node`: it
applies the database migrations, creates the demo accounts plus one
synthetic consultation, and starts the app on plain Node with a SQLite
file at `apps/web/data/app.db`. It is safe to run again — the seed skips
what already exists.

You should see the seed report and then the server address:

```text
[seed] created user@ktb.test
[seed] consultation #1 (gp-lombalgia-03) for user@ktb.test
[seed] password for all: dev-password-123
  ➜  Local:   http://localhost:3000/
```

The first page takes about a minute to appear while the dev server
prepares its dependencies; this happens once.

### Sign in

Open <http://localhost:3000>, click **Sign in**, choose **I am a
doctor**, and use:

|          |                    |
| -------- | ------------------ |
| Email    | `user@ktb.test`    |
| Password | `dev-password-123` |

These accounts exist only in your local SQLite file. The seed also
creates `secretary@ktb.test` (acts for the doctor), `patient@ktb.test`
and `guardian@ktb.test` (patient portal), `admin@ktb.test`, and
`validator@ktb.test` (evaluation console), all with the same password —
see [`apps/web/scripts/seed-users.ts`](apps/web/scripts/seed-users.ts).

### Walk the golden path

1. **Consultations → Open** on the seeded consultation. Expand
   **evidence** under a section, then click **Download PDF**.
2. **Consultations → + New consultation** opens the consultation room.
3. Click **Quick post-consultation dictation**. Pick the patient
   **Patient**, tick the consent declaration, and click **Use sample** to
   load a pt-BR transcript without a microphone.
4. Click **Generate anamnesis →**. The draft opens with its eight
   sections, confidence labels, and evidence.
5. Click **Save consultation**. The confirmation offers **Download PDF**
   and **View consultation**.

| Consultation room                                                                     | Anamnesis draft with evidence                                                            |
| ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| ![Consultation room with consent declaration](docs/screenshots/consultation-room.png) | ![Generated anamnesis draft, editable per section](docs/screenshots/anamnesis-draft.png) |

Live capture works locally too (**Start Session** in the consultation
room): it asks for microphone permission and downloads the Whisper model
into the browser on first use, so the sample transcript is the quicker
route.

### Check it from the terminal

With the server running:

```bash
# sign in (the Origin header is required) and keep the session cookie
curl -s -c cookies.txt -X POST http://localhost:3000/api/auth/sign-in/email \
  -H 'content-type: application/json' -H 'origin: http://localhost:3000' \
  -d '{"email":"user@ktb.test","password":"dev-password-123"}' -o /dev/null -w '%{http_code}\n'   # 200

# PDF of the seeded consultation
curl -s -b cookies.txt -o consultation.pdf -w '%{http_code} %{content_type}\n' \
  http://localhost:3000/api/consultations/1/pdf                                  # 200 application/pdf

# interoperability exports of the patient record
curl -s -b cookies.txt 'http://localhost:3000/api/patients/1/export?format=fhir-r4'   # FHIR R4 Bundle
curl -s -b cookies.txt 'http://localhost:3000/api/patients/1/export?format=openehr'   # openEHR extract
```

### What is real and what is stubbed locally

The application code is the same code that runs in production. Only the
external services are replaced, each behind the port it normally uses:

| Capability      | Production                       | Local (`bun run demo`)                                                                                            |
| --------------- | -------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Speech-to-text  | Whisper on Cloudflare Workers AI | `AI_STUB=1`: returns a fixed pt-BR consult transcript                                                             |
| Anamnesis       | LLM extraction on Workers AI     | The stub returns no completion, so the deterministic heuristic extractor in `packages/anamnesis` builds the draft |
| Database        | Cloudflare D1                    | SQLite file, same schema and migrations                                                                           |
| Queues, storage | Cloudflare Queues and R2         | A SQLite-backed queue and files under `apps/web/data/`                                                            |
| Email           | Cloudflare Email                 | `EMAIL_STUB=1`: messages are printed to the server log                                                            |
| Captcha         | Cloudflare Turnstile             | `CAPTCHA_STUB=1`                                                                                                  |

To run real models locally instead of the stub, point the app at any
OpenAI-compatible server (`/audio/transcriptions` and
`/chat/completions`):

```bash
AI_STUB=0 AI_BASE_URL=http://localhost:8080/v1 bun run dev:node
```

### Troubleshooting

| Symptom                                  | What to do                                                                                      |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------- |
| The server prints a port other than 3000 | Port 3000 was busy and the next free one was used — open the address it printed.                |
| The first page seems to hang             | One-time dependency preparation, about a minute. Later pages load in a second or two.           |
| `Blocked 1 postinstall` during install   | Expected. It is `onnxruntime-node`, used only by the offline evaluation suite.                  |
| You want a clean slate                   | Stop the server, delete `apps/web/data/`, and run `bun run demo` again.                         |
| You want the interface in Portuguese     | Use the language switcher on the home and sign-in pages, or add `?locale=pt-BR` to the address. |

Last verified from a clean clone on 2026-11-30 (Linux x64, Bun 1.4.4,
Node 24): install, seed, sign-in, seeded consultation, sample
transcript, anamnesis, save, PDF, FHIR R4, and openEHR export.

Use `bun run demo` (or `bun run dev:node`) to evaluate. `bun run dev`
runs the same app on workerd with local D1, R2, and queues for
development closer to production, but in that mode the dev server
currently fails on in-app navigation that calls a framework server
function — the sign-in screen among them. This affects only that local
dev mode, not the production build or the live demo.

## What KTB does

- **Captures the consultation** — in-person through the room microphone,
  a teleconsult, an audio upload, post-consultation dictation, or a
  pasted transcript (`plugins/consultations`).
- **Transcribes in Brazilian Portuguese** — Whisper in the browser, the
  Web Speech API, or Whisper on Workers AI through a queue, behind one
  transcription port (`packages/transcription*`), with an LLM cleanup
  pass that keeps clinical terms, drug names, and dosages verbatim
  (`packages/anamnesis-llm/src/cleanup.ts`).
- **Drafts a structured anamnesis** — eight sections: chief complaint,
  history of present illness, past medical history, allergies, current
  medications, physical examination, diagnostic hypotheses, and
  management plan (`packages/anamnesis`).
- **Shows its evidence** — every section carries the literal transcript
  sentences that support it and a confidence label. Content the
  physician did not say is not filled in: the extraction prompt forbids
  inventing exam findings, hypotheses, or management and writes "A
  preencher pelo médico" instead (`packages/anamnesis-llm/src/prompt.ts`).
- **Keeps the physician in charge** — the draft is edited, approved, or
  deferred in a review queue; nothing becomes part of the record without
  that review.
- **Records consent** — capture stays disabled until the physician
  declares patient consent, and the declaration is stored with the
  consultation (`consent_at`).
- **Exports without lock-in** — PDF (`packages/export-pdf`), FHIR R4
  (`packages/interop-fhir`), and openEHR (`packages/interop-openehr`).
- **Serves the whole practice** — separate portals for doctors,
  secretaries, and patients or their guardians, with an agenda and
  Google Calendar import (`plugins/agenda`, `plugins/secretaries`,
  `plugins/patient-portal`).
- **Speaks three languages** — English, pt-BR, and Spanish interface;
  clinical content stays in pt-BR.

The "diagnostic hypotheses" and "management plan" sections record what
the physician said during the consultation. KTB does not generate a
diagnosis, a prescription, or a recommendation.

## How it works

```mermaid
flowchart LR
  A[Capture<br/>mic · teleconsult · upload · dictation] --> B[Transcription<br/>Whisper · Web Speech]
  B --> C[Cleanup<br/>clinical terms kept verbatim]
  C --> D[Anamnesis draft<br/>8 sections + evidence]
  D --> E{Physician review<br/>edit · approve · defer}
  E --> F[(Clinical record<br/>consent · audit)]
  F --> G[Export<br/>PDF · FHIR R4 · openEHR]
```

- **Stack:** TypeScript, React 19 with TanStack Start, Effect for domain
  services, Drizzle ORM, Tailwind v4. Deployed on Cloudflare Workers with
  D1, R2, Queues, and Workers AI, provisioned as code with Alchemy
  (`apps/web/alchemy.run.ts`, `infra/`).
- **Ports and adapters:** domain logic is written as Effect services
  behind ports, with adapters at the edge. That is why the same code
  runs on Workers with D1 in production and on Node with SQLite locally,
  and why the AI provider can be Workers AI, any OpenAI-compatible
  server, or a stub.
- **Plugins:** every user-facing feature is a plugin that contributes
  routes, navigation, pages, tables, and services to a registry
  (`plugins/`), and can be switched on or off at runtime under
  `/platform/plugins`. Shared infrastructure lives in `packages/`;
  `plugins/` may depend on `packages/`, never the reverse.
- **Boundaries are enforced, not just documented:** lint rules fail the
  build when a port or plugin imports an adapter, touches a runtime API
  (`node:*`, `cloudflare:*`), or hardcodes a provider model id.
- **Platform layer:** the generic kernel (plugin registry, auth, RBAC,
  tenancy, i18n, encryption) was extracted during the hackathon into
  [`@physal/framework`](https://github.com/9aia/physal), consumed here
  as a pinned dependency. The design system is
  [`@ktbhealth/ui`](https://github.com/ktbhealth/ui).

Conventions and the reasoning behind them are in
[`AGENTS.md`](AGENTS.md).

## Engineering quality

- **Tests:** 335 test files across apps, packages, and plugins, plus
  Playwright end-to-end specs. CI enforces **100% line, function,
  branch, and statement coverage** on application code
  ([`vitest.config.ts`](vitest.config.ts)).
- **CI on every pull request** ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)):
  format, lint, typecheck, production build, the test suite in eight
  shards, and drift checks for generated database schema, migrations,
  i18n catalogs, route types, and worker types, plus unused-code
  analysis.
- **Mutation testing** with Stryker, run on demand
  ([`.github/workflows/mutation.yml`](.github/workflows/mutation.yml)).
- **Evaluation harness** ([`evals/`](evals/README.md)): 24 authored
  pt-BR consultation scripts across general practice, cardiology,
  dermatology, gynecology, orthopedics, pediatrics, and edge cases, run
  through synthesize → transcribe → cleanup → judge to measure
  transcription quality as a regression gate.
- **Typed end to end:** strict TypeScript, wire input validated with
  Effect Schema, 78 versioned SQL migrations.

## Security and privacy

KTB handles sensitive clinical documentation, so these are part of the
design rather than a later layer:

- **Consent first** — patient consent is declared and recorded with each
  consultation (LGPD).
- **Human review** — nothing enters the record without the physician's
  approval.
- **Access control** — tenant isolation, role-based permissions, and
  relationship-based record access (a secretary acts for a specific
  doctor; a guardian sees a specific child's record).
- **Encryption** — envelope encryption for sensitive records, with an
  optional zero-knowledge mode in which records are encrypted and signed
  in the browser ([`docs/zk/`](docs/zk/dek-rewrap-ceremony.md)).
- **Audit trail** — access and changes are logged and visible under
  **Activity**.
- **Secrets** — none in the repository; production secrets live in a
  vault ([`docs/security/vault-runbook.md`](docs/security/vault-runbook.md)).
- **Synthetic data only** — demo, test, and development data are
  synthetic; no real patient data is used anywhere in this repository.

Vulnerability reporting: [`SECURITY.md`](SECURITY.md).

## Problem and impact

In ambulatory practice, physicians spend about 27% of their office day
face to face with patients and about 49% on records and desk work —
close to two hours of paperwork for every hour with a patient, plus one
to two hours more at night (Sinsky et al., _Annals of Internal Medicine_,
2016;165(11):753–760). Existing EMRs make it worse: the physician types
looking at the screen, not the patient.

KTB is built as an operational improvement layer for clinics and
physicians, not as another screen to maintain:

- **Operational** — give clinicians time back by turning the
  consultation conversation into a reviewable draft, reducing duplicate
  typing and after-hours documentation work.
- **Security and privacy** — record consent, enforce tenant isolation
  and role-based access, keep audit trails, encrypt sensitive records,
  and preserve human review before anything becomes part of the medical
  record.
- **Financial** — reduce the cost of documentation: fewer minutes spent
  per consult, less dependence on human scribes and transcription
  services, lower burnout-driven staffing pressure, and usage-based
  infrastructure designed to keep marginal cost low.

These are target outcomes for the product thesis; production savings
still need to be measured with clinics in real deployments.

## Metrics and validation status

Metrics are labeled by evidence type so synthetic evaluation is not
confused with clinical or business validation:

- **Internal eval suite, author-created data:** word error rate of
  roughly **10%** across the 24 author-created pt-BR clinical
  consultation scripts. This is useful regression evidence, not
  independent clinical validation.
- **Production infrastructure observation:** one 2 min 40 s consultation
  transcribed in **13 s** with Whisper on Workers AI. This is a single
  latency measurement of the deployed pipeline, not a clinical accuracy
  result.
- **Not yet validated:** time saved, documentation-cost reduction, or
  clinician satisfaction in real clinics. Those claims require pilots
  with external physicians.

## Competitive landscape

KTB competes with ambient AI scribes, AI-enabled EMRs, and the manual
documentation workflows clinics already use:

- **Global AI scribes** — Abridge, Microsoft Dragon Copilot/DAX, Nabla,
  Heidi Health, and Ambience Healthcare.
- **Brazilian products** — Voa Health, Dora Health, Avora, Medza, and
  AI-enabled practice systems such as iClinic.
- **Incumbent alternatives** — human scribes, dictation and
  transcription services, EMR templates, and copy/paste workflows.

KTB's intended differentiation is not "AI that decides"; it is a
documentation system the physician controls:

1. **pt-BR clinical documentation first** — built around Brazilian
   consultation language, terminology, and care workflows.
2. **Evidence-linked human review** — anamnesis sections cite the
   transcript evidence they came from, and the physician approves the
   final record.
3. **Interoperability** — PDF, FHIR R4, and openEHR export paths instead
   of locking the note inside a proprietary silo.
4. **Security architecture** — multi-tenant isolation, RBAC, audit
   trails, envelope encryption, and optional zero-knowledge encryption.
5. **Cost discipline** — a plugin-based product on usage-based
   infrastructure, designed to reduce both documentation labor and
   marginal serving cost.

## HackBrasil rules compliance

| Rule                                                               | Status                                                                                                                                                                                                                                                                                      |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| §6.1 — public repository created after the opening session         | This repository was created on 2026-11-07 and every commit postdates the opening session (2026-11-04, 21:00). It is not a fork and has no imported history.                                                                                                                                 |
| §6.2, §6.5 — third-party and pre-existing code                     | Only public open-source libraries, installed as dependencies. The team's own [`ui`](https://github.com/ktbhealth/ui), [`workspace`](https://github.com/ktbhealth/workspace), and [`physal`](https://github.com/9aia/physal) repositories are public and were also created during the event. |
| §6.4 — AI tools                                                    | AI coding agents were used during development, as the rules allow; the conventions they follow are in [`AGENTS.md`](AGENTS.md).                                                                                                                                                             |
| §6.6 — license                                                     | [MIT](LICENSE).                                                                                                                                                                                                                                                                             |
| §6.9 — no real personal data; health projects use synthetic data   | All demo, seed, test, and evaluation data are synthetic and flagged as such in the database (`synthetic = true`).                                                                                                                                                                           |
| Track "Saúde & bem-estar" — no automated diagnosis or prescription | KTB is documentation-only: it records what was said, cites its evidence, and leaves every clinical decision to the physician.                                                                                                                                                               |

## Repository layout

| Path                           | What it holds                                                                                                                     |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| `apps/web`                     | The application — TanStack Start on Cloudflare Workers; the composition root that wires plugins, drivers, and routes.             |
| `apps/cli`, `apps/jobs-worker` | Command-line tooling and the local background-job worker.                                                                         |
| `plugins/`                     | Features as plugins: consultations, patients, doctors, secretaries, agenda, patient portal, transcription, evaluation, and more.  |
| `packages/`                    | Shared infrastructure: database schema and migrations, anamnesis extraction, transcription, AI adapters, PDF/FHIR/openEHR export. |
| `evals/`                       | Evaluation domain packs and suite manifests for transcription and documentation quality.                                          |
| `infra/`                       | Cloudflare deployment and supporting workers.                                                                                     |
| `docs/`                        | Demo runbook, security and key-management runbooks, research notes.                                                               |

Related repositories: [`ui`](https://github.com/ktbhealth/ui) (design
system), [`docs`](https://github.com/ktbhealth/docs) (documentation
site), and [`project`](https://github.com/ktbhealth/project) (roadmap,
proposals, and architecture decision records).

## Commands

```bash
bun run demo        # seed + start locally on Node and SQLite — http://localhost:3000
bun run dev:node    # start only (same as above, without seeding)
bun run dev         # workerd with local D1, R2, and queues (see the note under "Run it locally")
bun run check       # format, lint, and typecheck
bun run test        # full vitest suite with the coverage gate
bun run build       # production build
bun run deploy      # deploy to Cloudflare (needs vault access)
```

`DATABASE_URL` selects the SQLite file under `dev:node` (default
`./data/app.db`, relative to `apps/web`). `bun run dev:secrets` runs
against real secrets from the vault and needs team access.

## License

[MIT](LICENSE) © 2026 KTB Health
