# LeKnowde

**Learn the Code. Know the System.**

LeKnowde turns a repository into a system you can inspect: files, symbols,
imports, routes, data entities, dependency edges, risk findings, documentation
and a grounded assistant. Deterministic analysis runs first; a language model
may explain the result, but only over retrieved evidence, and every generated
claim is labelled as generated.

The project is a working, self-hostable application, not a landing page. A
bundled demo repository (`leknowde/mineral-notes`) exercises the complete
pipeline — ingest → parse → graph → retrieval → impact → documentation —
without any external credentials.

---

## Stack

| Layer | Technology | Runs in this build |
| --- | --- | --- |
| Web | Next.js 15 (App Router), React 19, TypeScript 5.9, Tailwind 3.4 | Yes |
| UI | Framer Motion, React Flow (`@xyflow/react`), Monaco, Recharts, Lucide | Yes |
| API | Go 1.25 + Gin, JWT, bcrypt, AES-256-GCM | Yes |
| Storage | PostgreSQL (`pgx`) or SQLite (`modernc.org/sqlite`), one SQL schema | SQLite verified; PostgreSQL implemented |
| Graph | `graph_nodes` / `graph_edges` with recursive traversal in Go | Yes |
| Search | Hybrid lexical + optional neural embeddings, fused with reciprocal-rank fusion | Yes (lexical mode verified; neural mode when the AI service has an embedding model) |
| Intelligence | Python 3.11 + FastAPI + Tree-sitter | Yes |
| LLM gateway | LiteLLM → Groq → Gemini (first configured wins) | Configured at runtime; no keys in this environment |

The web app is a BFF: the browser talks only to Next.js, which holds an
`httpOnly` session cookie and proxies API calls. The JWT never touches client
JavaScript.

---

## Quick start (native, no Docker)

Requirements: Node 22+, Go 1.25+, Python 3.11+.

```powershell
# 1. API (http://localhost:8080)
cd backend
$env:DATABASE_URL = "file:./data/leknowde.db"
$env:PORT = "8080"
go run ./cmd/server

# 2. Intelligence service (http://localhost:8000)
cd ai-services
python -m venv .venv
.\.venv\Scripts\pip install -r requirements.txt
.\.venv\Scripts\python -m uvicorn app.main:app --port 8000

# 3. Web app (http://localhost:3000)
cd frontend
npm install
npm run dev
```

Open <http://localhost:3000>, create an account, then choose
**Connect demo repository** on the dashboard. Indexing runs in the background
(seconds for the demo) and every repository surface becomes available.

### Optional model keys

With no keys, retrieval, graphs, health, dependencies, impact and the
deterministic documentation fallback all work; chat and generated narratives
return an explicit "no provider configured" notice plus the evidence they
retrieved. To enable generated text, set **one** of:

```
GROQ_API_KEY=...
GEMINI_API_KEY=...
LITELLM_BASE_URL=... / LITELLM_API_KEY=... / LITELLM_MODEL=...
```

in `ai-services/.env` or the process environment.

### Docker

```powershell
copy .env.example .env      # then set JWT_SECRET and ENCRYPTION_KEY
docker compose -f infrastructure/docker/docker-compose.yml up --build
```

`JWT_SECRET` must be at least 32 characters and `ENCRYPTION_KEY` must be 64 hex
characters (`openssl rand -hex 32`). See
[documentation/deployment.md](documentation/deployment.md) for profiles,
PostgreSQL notes and reverse-proxy guidance.

---

## What is implemented

All of the following was exercised in a real browser session against the
running stack, with zero page errors, plus a 176-assertion API smoke test and a
fifteen-test Playwright suite. The depth increment (hybrid retrieval, scoped
answers, SBOM/licence inventory, pattern-based risk scan and monorepo path
scoping) and the assistant/roadmap increment (planning, personalisation,
advisory management, SARIF/CI exports and manifest diagnostics) are covered by
the smoke suite, unit tests and the new browser depth specs.

### Public site
- `/` — product narrative, live evidence/citation treatment, graph context.
- `/features`, `/architecture` — capability and design pages.
- `/login`, `/register`, `/forgot-password`, `/reset-password`.
- `/legal/privacy`, `/legal/terms` — written to match the implementation and
  explicitly marked as templates requiring legal review.
- Original animated logo (L + node network), light/dark themes, reduced-motion
  support, SVG favicon.

### Interface and design system
- "Mineral Signal" identity: Sora for display, Manrope for text, IBM Plex Mono
  for code and identifiers; sans-serif labels for interface metadata; stone and
  sage palette; no gradients, glows or translucent cards.
- Type scale from 12px micro-labels to 64px display, 17px body base, 12px floor
  across every route (verified by DOM measurement, not by eye; the interactive
  graph canvas scales as a unit when fitted or zoomed).
- Channel-form colour tokens (`--line-rgb` + `rgb(var(--line-rgb) / <alpha-value>)`)
  so opacity modifiers such as `border-line/70` compile and render.
- Motion vocabulary in `components/motion/reveal.tsx`: `Reveal`, `Stagger`,
  `StaggerItem`, `CountUp`, `Press`, plus route-level transitions and
  `layoutId` pills in the app shell. Every one checks
  `prefers-reduced-motion` through a hydration-safe hook.
- The brand mark doubles as the loading state (`components/brand/logo-loader.tsx`):
  a looping ring, redrawn "L" and settling nodes for route loads, dashboard and
  repository skeletons, file loading, assistant retrieval and analysis waits.
  Reduced motion renders the mark still and the label only.
- Logged-in chrome is deliberately flat: a compact repository identity band and
  one hairline tab strip with a sliding active rule, edge arrows when the twelve
  sections overflow, and a live indexing strip that appears only while a job is
  queued, running or failed.
- Responsive audit at 1920×842 and 390×844, dark and light: 36 page routes plus
  the API route handlers, zero console/page errors, zero horizontal page
  overflow. Wide tables and code blocks scroll inside their own containers
  rather than pushing the page.

### Application
- Dashboard reduced to four blocks: a workspace pulse line, four computed
  statistics, the repository list and a two-column Activity/Runtime rail. Account
  shortcuts and duplicate "where to go next" cards were removed.
- Workspaces: create, rename, members and roles, delete.
- Repositories: demo dataset, a local ZIP/TAR/TAR.GZ source snapshot (no Git host or token
  needed), GitHub OAuth, GitHub/GitLab personal access tokens, manual
  `owner/name`, re-index, delete. Monorepo path scoping: connect or archive
  upload accepts an optional `path_scope` (for example `packages/web`); the
  pipeline indexes only files under that prefix, stores paths relative to the
  scope, prunes stale files on re-index, and shows the logical name
  `owner/name :: scope`. The repository header exposes a scope editor that
  updates the prefix and queues a fresh index, with a conflict check when
  another repository already indexes the same logical scope.
- Repository overview: composition, fan-in leaders, detected routes, commits
  (demo history labelled as fixtures), and merged health signals with deductions.
- Explorer with Monaco and file tree; symbol index; dependency summary with
  cycles and unused-import candidates.
- Architecture studio: React Flow graph with deterministic layout, architecture
  / module / file / symbol / test projections.
- Change impact: transparent additive risk model, affected files with depth and
  path, evidence snippets, existing tests, optional AI narrative.
- Documentation studio: verified facts first, model prose second (clearly
  separated), persisted documents.
- README and About studio: deterministic README draft plus a GitHub About panel
  with up to 20 generated topics, editable description, persisted overrides and
  save-to-documentation flow.
- Health report: 18 findings on the demo, severity chart, penalties and stated
  limitations.
- Assistant: retrieval-first answers, per-citation file/line/snippet/reason,
  conversations persisted, `?q=` deep-link prefill, prompt-injection fencing.
  Hybrid retrieval fuses lexical matches with AI-service embeddings through
  reciprocal-rank fusion when the AI service reports neural embeddings, and
  states which mode (`lexical` or `neural`) ran. Scopes restrict retrieval and
  answer evidence to a repository, file, module prefix or API contract route;
  a scope that matches nothing returns no evidence and explains why. The
  answer-quality contract validates every generated answer claim against
  retrieved citations; a failed contract withholds the generated answer and
  returns a deterministic summary with an `insufficient` confidence notice.
  The panel shows the contract result, citations, scope, retrieval budget and
  "What I read".
- Assistant planning and personalisation (`internal/assistant`): a
  deterministic planner classifies each question into one of fifteen intents
  (for example repository overview/metadata, code location, change impact,
  architecture, dependencies, risk, onboarding), extracts focus identifiers,
  routes and files, rewrites short follow-ups against recent conversation
  history, and expands the retrieval query with intent hints and the user's
  saved focus. Users can save answer detail (concise/balanced/thorough),
  communication style (technical/mentor/executive) and a focus note (up to 400
  characters); these adjust tone and emphasis only and never relax the citation
  contract. Responses expose `plan`, `followups`, `personalization`,
  `assistant_preferences`, `repository_profile`, `capabilities` and
  `retrieval_query`. A repository profile is built from the indexed record and
  file list (README path, manifests, top-level entries, languages, commit, demo
  flag), and README content is merged as evidence only for whole-repository
  overview/metadata/onboarding/architecture/general questions. The capabilities
  panel states honestly that no live GitHub metrics (stars, forks, issues,
  contributors) are stored or fetched, and that without a configured model the
  assistant returns deterministic evidence summaries instead of generated prose.
- Dependencies, supply chain and risk: CycloneDX 1.5 SBOM JSON/XML downloads
  built deterministically from indexed lockfiles and manifests; licence
  inventory with UNKNOWN for undeclared metadata (never guessed); per-manifest
  parser diagnostics (`parsed`, `parse_error`, `parsed_no_dependencies`) shown
  in the console, `/licenses` and SBOM properties; a template-free readable
  PDF export of the inventory and risk scan; and a pattern-based risk scan
  (secret patterns with redaction, entropy checks, dangerous constructs, and
  exact matching against operator-imported advisory records) clearly labelled
  as pattern-based, not full SAST. Workspace owners and admins can import up to
  500 dated advisory records in one request, replace the full set
  transactionally, delete individual records, inspect the change history
  (`import`/`replace`/`delete`) and view the accepted format; records retain
  their import timestamp and source and are never presented as a live feed.
  Pattern-risk findings and guardrail runs export as SARIF 2.1.0 or CI JSON
  (`/repositories/:id/risk/export?format=sarif|json`,
  `/repositories/:id/policies/:policyID/runs/:runID/export?format=sarif|json`,
  and `POST /repositories/:id/check?format=sarif|json` for ad-hoc checks);
  risk exports preserve the `not_full_sast` label, notice and limitations.
- Onboarding plan: 7 deterministic steps with exercises and browser-local
  progress.
- Digital twin: queryable static graph projection with node-kind statistics and
  explicit "not a simulation" wording.
- Pull-request analysis: deterministic change-impact plus optional narrative.
- Notifications with server-side read state; audit log with filters, SHA-256
  chain verification, CSV export and an unsigned PDF snapshot of the filtered
  set, cursor paging, a windowed table above 120 rows, and `?entry=` deep links
  that page the ledger until the linked row is found; integrations with token
  verification/encryption; account settings including password-reset token flow
  and confirmed account deletion.

### Guardrails (policy as code)

- Policies are stored per repository and branch as JSON. The same document is
  accepted by the console, `leknowde check --policy` and the API, so the rule
  set has one definition.
- Each stored run records the deterministic verdict, health score, violations,
  commit and branch. Two runs of the same policy can be compared; added and
  resolved violations are computed from the stored results, not by a model.
- Deep links: `?policy=` and `?run=` open a specific policy and stored run;
  `?base=` and `?head=` open a comparison. The console updates the query string
  with `history.replaceState`, so no route round trip is needed and links
  survive reloads.
- Exports: policy JSON, a PDF of the run result, a copyable CI command, and
  SARIF 2.1.0 / CI JSON downloads of each stored run.
- Licence rules: `license_allow` and `license_deny` patterns are part of the
  same policy document consumed by the console, API and CLI. Matching is
  case-insensitive with a trailing `*` wildcard; a denied licence produces a
  high-severity `license_denied` violation, and a declared licence outside a
  non-empty allowlist produces `license_not_allowed`. Undeclared metadata is
  `UNKNOWN` and is never inferred from the package name or a registry.
- The policy editor and the README About editor share one unsaved-changes guard:
  it intercepts same-origin link clicks and `beforeunload`, and resolves through
  the accessible alertdialog. Browser back/forward cannot be blocked reliably;
  the hook documents that limit.

---

## Repository layout

```
backend/                 Go API, migrations, demo provider, smoke script
  cmd/server/            entrypoint
  internal/              httpapi, store, index, analysis, retrieval, gitprov, secure
  migrations/            one dialect-aware SQL schema (SQLite + PostgreSQL)
frontend/                Next.js app, BFF session routes, components, lib
ai-services/             FastAPI parser/embeddings/chat/docs/impact contracts
shared/                  cross-service contracts and notes
documentation/           setup, deployment, security, delivery report
infrastructure/docker/   Dockerfiles + compose (core and optional profiles)
samples/                 sample requests/payloads
```

---

## Verification

```powershell
# API end-to-end (starts its own account, indexes the demo, removes it after)
cd backend
powershell -ExecutionPolicy Bypass -File scripts/smoke.ps1
# => SMOKE_OK checks=176

# Intelligence service
cd ai-services
.\.venv\Scripts\python -m pytest -q          # 13 passed

# Type checking and production build
cd frontend
npm run typecheck
npm run build

# Browser regression suite (needs the live API and app; see frontend/e2e/README.md)
npm run test:e2e:install
$env:LK_E2E_EMAIL="you@example.com"
$env:LK_E2E_PASSWORD="..."
$env:LK_E2E_REPO_ID="00000000-0000-0000-0000-000000000000"
# Or create a disposable account, demo repository, guardrail run and manifest
# archive in one step: python backend/scripts/seed_e2e.py --base http://localhost:8080/api/v1
# Budgets are per signed-in session, so the suite runs on the default limit.
npm run test:e2e                        # 15 passed
```

Last full run in this environment:

| Check | Result |
| --- | --- |
| `go build ./...` | pass |
| `go vet` (changed packages) | pass |
| `go test ./...` | pass (includes archive, store, HTTP API, answer-contract, retrieval, risk, supply-chain, licence-policy and assistant planner tests) |
| `backend/scripts/smoke.ps1` | `SMOKE_OK checks=176` |
| Depth + assistant increment (live API, fresh SQLite) | pass: assistant capabilities/profile before first question, saved personalisation and plan metadata, follow-up suggestions, citation contract and withheld generated answers, advisory import/replace/delete/history/format, SARIF 2.1.0 and CI JSON exports for risk, stored policy runs and ad-hoc checks, manifest parser diagnostics, PDF exports |
| `backend/scripts/seed_e2e.py` | pass against the live API (disposable account, demo repo, guardrail run, manifest archive, env file) |
| `pytest` (ai-services) | 13 passed |
| `npm run typecheck` | pass |
| `npm run build` | pass (production build, `--turbopack`) |
| Local archive upload (live API, SQLite) | pass: ZIP and TAR.GZ create/replace, traversal rejection, 401/403, entry and expansion caps, delete cleanup |
| `npx playwright test` | 15 passed (Chromium, live stack; interactions, mobile and new depth specs) |
| Browser smoke (Chrome, live stack) | pass, 0 page errors |

---

## Honest status

Implemented and verified locally: everything listed above, on SQLite, with the
deterministic analysers and the lexical embedding mode. The retrieval pipeline
uses neural embeddings only when the AI service reports a configured embedding
model; otherwise it records `lexical` mode rather than claiming semantic search.

Implemented but not exercised here: the PostgreSQL code path (same schema,
`Rebind` dialect layer) — no PostgreSQL server was available in this
environment.

The browser regression suite needs a running API, the Next app and a seeded
account; without `LK_E2E_EMAIL`, `LK_E2E_PASSWORD` and `LK_E2E_REPO_ID` the
authenticated specs skip rather than pass falsely. A GitHub Actions workflow
exists at `.github/workflows/ci.yml` (Go build/vet/test, pytest, typecheck,
production build) but it has not executed on GitHub from this environment, so
this report does not claim a green CI run.

The operations increment (step-up re-authentication, saved searches,
per-repository email, signed push webhooks, `/metrics` and `/ready`, account
export, notification and audit retention, migration `0008`) was built, vetted,
tested and exercised end to end on 2026-12-13: `go build ./...`, `go vet ./...`,
`go test ./...`, `tsc --noEmit` and `next build` pass, the smoke suite reports
`SMOKE_OK checks=69`, and the new endpoints, both email types, webhook
signatures and audit-chain retention were checked against locally started
services. Details and the remaining gaps are in
`documentation/delivery-report.md` §2.4.

The local-source increment (migration `0009`, self-hosted indexing without a Git
host) was verified the same day through the running API. ZIP, TAR and TAR.GZ
uploads are detected by magic bytes, stored, indexed with the deterministic
parser fallback, and re-uploaded with stale files removed. A traversal archive
kept only its safe file and reported the escaping entry, a 4,001-entry archive
returned `400 too_many_files`, a 78 MiB expansion returned `413`, a 17 MiB
upload returned `413`, non-members got `403` and anonymous uploads `401`.
Sixteen checks ran in a dedicated archive suite and the smoke suite now reports
`SMOKE_OK checks=69`. Unit tests cover the readers, the limits and a stale-file
deletion bug that previously let removed files survive re-indexing. Details and
gaps are in `documentation/delivery-report.md` §2.5.

The depth increment (migration `0010`: hybrid semantic search, answer-quality
contract, deterministic risk scanners, SBOM and licence policy, monorepo path
scoping) was built and exercised end to end on 2026-12-17 against a fresh
SQLite database. `go build ./...`, `go vet` on the changed packages,
`go test ./...`, `npx tsc --noEmit` and `next build --turbopack` pass; the
smoke suite reports `SMOKE_OK checks=136`. The smoke run covers scoped chat
(repository, file, module, API contract and a matching-nothing scope), contract
failure when no evidence is retrieved, scoped archive upload with relative
paths and stale-file pruning after a scope change, CycloneDX 1.5 JSON/XML SBOM
downloads, licence inventory with UNKNOWN declarations, pattern-based scan
redaction, advisory import/list/export with deterministic matching, licence
allow/deny policy violations and scope traversal rejection. Details and
remaining gaps are in `documentation/delivery-report.md` §2.6.

The assistant and roadmap increment (migration `0011`: assistant preferences,
advisory management history, SARIF/CI exports) was built and exercised on
2026-12-18 against a fresh SQLite database. `go build ./...`, batched
`go vet`, `go test ./...`, `npx tsc --noEmit` and `next build --turbopack`
pass; the smoke suite reports `SMOKE_OK checks=176`, pytest reports 13 passed,
and the Playwright suite reports 15 passed (including four new depth specs).
The assistant now exposes its capabilities and indexed repository profile
before the first question, saves per-user detail/style/focus preferences,
plans questions across 15 deterministic intents with follow-up rewriting and
suggested follow-ups, keeps the citation contract even when a model reply is
withheld, and reports honestly when no model or embedding provider is
configured. Advisory records can be replaced or deleted and keep an
organisation-scoped history; pattern-risk scans, stored guardrail runs and
ad-hoc checks export SARIF 2.1.0 and CI JSON with the "pattern-based scan"
label; receipts retain per-manifest parser diagnostics; and manifests are no
longer silently dropped when malformed. Details and remaining gaps are in
`documentation/delivery-report.md` §2.7.

Not verified for this increment: live answers generated by a configured LLM
provider and neural embeddings (no model credentials were present; the
deterministic/lexical paths, injected tests and mock paths ran), live GitHub
metrics such as stars/forks/issues (not stored or fetched — the assistant says
so), PostgreSQL, and a GitHub-hosted CI run (the workflow file now includes
smoke and seeded Playwright jobs but has not been executed from GitHub here).

Not implemented in this build:

- Neo4j and Redis adapters. The graph lives in SQL tables with recursive Go
  traversal; background jobs use a DB-backed queue with leases. Compose ships
  optional Neo4j/Redis services, clearly marked as not wired in.
- pgvector indexing. Vectors are stored as JSON and compared with in-Go cosine
  similarity; `pgvector` is available in the database image for a future
  migration.
- Outbound push notifications to a phone or chat app. Notifications are database
  rows; email (password reset, indexing results, digests) requires SMTP, and push
  webhooks only trigger re-indexing rather than sending messages out.
- Repository code execution. LeKnowde never runs fetched code; tests are listed
  from static detection only.
- Billing. No payment integration exists, and this build has no pricing or
  checkout surface.
- OAuth sign-in with GitHub (only repository access OAuth is implemented).

Known deliberate fixture: the demo repository's `server/src/routes/auth.ts`
calls `findUserById(rotated.familyId)`. It is a real bug in the fixture, kept so
the reviewer can see the analysis find something true.

---

## Documentation

- [Setup](documentation/setup.md)
- [Deployment](documentation/deployment.md)
- [Security](documentation/security.md)
- [Delivery report](documentation/delivery-report.md)
- [API surface](documentation/api.md)

## License

No license has been granted for redistribution. Treat the source as
all-rights-reserved until the operator adds one.
