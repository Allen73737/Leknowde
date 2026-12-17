# Delivery report

Date: 2026-12-17 (interface revisions dated 2026-11-16 and 2026-11-18; depth increment verified 2026-12-17)
Product: LeKnowde — "Learn the Code. Know the System."
Scope delivered: complete web application, API, intelligence service, database
schema, demo dataset, tests, deployment artifacts and documentation.

This report uses four status words consistently:

- **Verified** — executed successfully in this environment and observed.
- **Implemented, unverified** — code exists and compiles, but the environment
  lacked the dependency needed to exercise it.
- **Scaffolded** — configuration or placeholder exists; no application logic
  depends on it.
- **Not implemented** — absent. No claim is made that it works.

---

## 1. Architecture

```
Browser
  │  httpOnly lk_session cookie (JWT never exposed to JS)
  ▼
Next.js 15 web app (port 3000)
  │  /api/lk/* same-origin proxy adds Authorization
  ▼
Go + Gin API (port 8080)
  ├── PostgreSQL (pgx) or SQLite (modernc) — one dialect-aware schema
  ├── graph_nodes / graph_edges + recursive Go traversal
  ├── JSON vectors + in-Go cosine similarity
  ├── DB-backed job queue (leases + heartbeats)
  └── Python FastAPI intelligence service (port 8000)
        ├── Tree-sitter parsing
        ├── retrieval / evidence assembly
        └── LiteLLM → Groq → Gemini (optional)
```

Deterministic analysis (parse, graph, dependencies, health, impact scoring,
onboarding plan, twin projection) never depends on a model. Generated prose is
additive and labelled with provider, model and uncertainty.

## 2. Verified

| Area | Evidence |
| --- | --- |
| API build | `go build ./...` → pass |
| API static analysis | `go vet ./...` → pass |
| API end-to-end | `SMOKE_OK checks=176` (increments 0008–0011 verified via targeted and full smoke runs); includes impact-narrative payload acceptance, the depth increment and the assistant/roadmap increment below |
| Intelligence tests | 13 pytest tests pass |
| Frontend types | `npm run typecheck` → pass |
| Frontend production build | `npm run build` → pass (webpack); `next build --turbopack` also passes in the depth and assistant increments |
| Frontend types (latest increments) | `npx tsc --noEmit` → pass after hybrid/scoped assistant, supply-chain console, PDF export, path-scope UI, assistant planning/personalisation and export links |
| Depth increment (2026-12-17) | Live smoke `SMOKE_OK checks=136` on a fresh SQLite DB; `go test ./...` includes new unit tests for answer contract, retrieval, risk, supply chain, store scope/advisories and policy licence rules |
| Assistant/roadmap increment (2026-12-18) | Live smoke `SMOKE_OK checks=176` on a fresh SQLite DB; `go test ./...`, `go vet` on changed packages, `tsc --noEmit` and `next build --turbopack` pass; `seed_e2e.py` ran against the live API |
| Frontend interaction suite | `npx playwright test` → 15 passed in Chromium against the live stack (interaction, mobile and four depth specs) |
| Production server | `npm run start` → HTTP 200, signed-in dashboard renders |
| Browser flows (Chrome, live stack) | register → dashboard → connect demo → index → overview → onboarding (+progress persistence) → twin → assistant (`?q=` prefill, evidence, honest no-provider notice) → notifications mark-read → integrations → settings → audit → legal pages → architecture graph → light/dark toggle; 0 page errors |
| Responsive audit (headless Chromium, 1920×842 and 390×844) | Application and marketing routes plus the four auth screens, dark and light: no console/page errors, no text below 12px, no horizontal page overflow; wide tables and code blocks scroll inside their own containers |
| Demo dataset | 19 files, 62 symbols, 92 graph nodes, 158 edges, 18 findings, health 80/"fair", 7 onboarding steps |
| Impact analysis | score 10 (medium), 14 seeds, 13 affected files on the demo query |
| Seed data honesty | demo commits/PRs labelled fixtures; demo repo badge on each surface |
| Dataset cleanup | smoke test deletes its repository and account; 4 stray verification accounts removed during the session |

Screenshot references (captured in-session, not committed): architecture page in
light and dark themes.

### 2.1 Interface revision (2026-11-16)

The interface was rebuilt on a single design system rather than patched page by
page:

- **Identity** — "Mineral Signal" kept intact: Sora display / Manrope text /
  IBM Plex Mono for code and identifiers, stone-and-sage palette, solid layered
  surfaces, inset highlights and elevation. No gradients, glow, glass or
  translucent cards.
- **Legibility** — type scale raised to 12/14/15/17/19/22/32/40/64px with a 12px
  floor. A DOM sweep asserts no rendered text below 12px on any route.
- **Colour tokens** — palette values moved to channel form
  (`--line-rgb: 53 66 59` plus `--line: rgb(var(--line-rgb))`) and Tailwind
  colours to `rgb(var(--x-rgb) / <alpha-value>)`, which fixed all opacity
  modifiers that had been silently dropped.
- **Motion** — shared `Reveal` / `Stagger` / `StaggerItem` / `CountUp` / `Press`
  primitives, route transitions, `layoutId` navigation pills, hover lifts and
  disclosure transitions. Each respects `prefers-reduced-motion`.
- **Responsive** — single-column grids now use `minmax(0, 1fr)` so long paths,
  tables and code cannot force the page wider than the viewport.

Defects found and fixed during the revision:

| Defect | Cause | Fix |
| --- | --- | --- |
| Dashboard stats froze near zero | `CountUp` recomputed its parse object every render, restarting the effect each frame | `useMemo` plus a final-value snap |
| `/dependencies` returned HTTP 500 | `FindCycles` returned a nil slice, serialising `cycles:null`, and the page read `.length` | Store returns an empty slice; page also defaults with `?? []` |
| Opacity utilities did not render | Hex tokens cannot take `/<alpha-value>` | Channel-form tokens (above) |
| Mobile page widened to 405–516px | Auto-sized grid tracks and unbreakable paths/tables | `minmax(0, 1fr)` tracks, `break-all`/`break-words`, internal scrollers |

Open item from the first revision, now resolved: production builds
intermittently logged React error #418 on the first sweep after a cold
`next start`. It reproduced every time the browser requested reduced motion:
framer-motion's `useReducedMotion` reads `matchMedia` during the first client
render, while the server can only assume motion, so the markup differed at
hydration. All eleven client components that branch on the preference now use
`useReducedMotionSafe` (`useSyncExternalStore` with a `false` server snapshot).
Three consecutive reduced-motion loads of `/app/repositories/:id` and standard
dark/light sweeps now log zero console or page errors.

### 2.2 Logged-in experience revision (2026-11-18)

The signed-in shell and its highest-traffic screens were rebuilt around one
question: what does a person need on this screen, and nothing else?

- **Shell** — the organisation text block became a compact workspace switcher
  with a monogram, workspace count and real destination. Sidebar links keep the
  sliding accent-bar pill; the footer is a single "Search everything ⌘K"
  control. The header gained a scroll shadow, a one-shot accent sweep per route
  change, and consistent 36px icon buttons. Breadcrumbs now read
  "Dashboard → Repositories → Repository → Explorer".
- **Dashboard** — reduced from eight stacked blocks to four: a workspace pulse
  line, four computed statistics, the repository list (with per-row file/symbol
  counts) and a two-column Activity/Runtime rail. Quick-link cards, the
  account-controls card and the default-workspace block were removed as
  duplicates of the sidebar.
- **Repository chrome** — the padded header card became a flat identity band:
  name, status, demo marker, one meta line, provider and re-index actions.
  Parser/provider trivia moved out of badges into that line; the demo
  disclaimer moved to the overview. A live job strip mounts only while a job is
  queued, running or failed.
- **Repository tabs** — twelve sections in one hairline strip with a sliding 2px
  accent rule, automatic centring of the active tab, and explicit edge arrows
  that appear only when the strip overflows.
- **Loading states** — the animated brand mark now carries every wait:
  `app/app/loading.tsx`, the repository body skeleton, explorer file loads,
  assistant retrieval and conversation loads, impact analysis and document
  generation. Route skeletons mirror the real layout so nothing jumps.
- **Motion and density** — staggered statistics and list rows, meters that grow
  in once, hover lifts on cards, press states on chrome controls, and 2×2
  statistic grids at 390px instead of four full-width rows.

Verification for this revision: typecheck clean, production build 36 routes,
Chromium sweeps at 1920×842, 1440×900 and 390×844 in dark and light, zero
console or page errors, no layout text below 12px, no page-level horizontal
overflow. (The interactive graph canvas scales as a unit when it is fitted or
zoomed; its node and edge labels are 12–14px at 100%.) The ⌘K palette returned the repository group and 12 repository-scoped
results for "refresh", with keyboard navigation intact. A throttled navigation
captured the loading boundary in the DOM (33 skeleton cells plus the live
"Loading repository data" status) before the explorer resolved.

Defects found and fixed during this revision:

| Defect | Cause | Fix |
| --- | --- | --- |
| React #418 under reduced motion | framer-motion reads `matchMedia` on the first client render; server assumes motion | `useReducedMotionSafe` (`useSyncExternalStore`, server snapshot `false`) in all eleven consumers |
| Language bars used blue, orange and violet | `languageColor` mirrored vendor brand colours | Mineral sage/stone ramp; no prohibited hue remains in the composition chart |
| Tab strip clipped at 1440px with no hint | Twelve fixed tabs, no overflow affordance | Edge arrows driven by scroll measurement, active tab centred on route change |
| Duplicate demo markers | Provider field itself reads "demo" beside the "demo dataset" badge | Provider badge hidden when it is the demo source |
| Card header actions jumped left on mobile | `flex-wrap` without alignment once the action wrapped | `ml-auto` on the action slot |
| Four tall statistic cards at 390px | Base grid started at one column | Two columns at base, four from `lg` |
| Graph edge labels rendered at 8px | Relationship caption predated the type-scale floor | Raised to 12px with matching padding |

The environment limitations in sections 3 and 8 are unchanged: PostgreSQL,
Neo4j/Redis, Docker and live model keys were still unavailable, and the report
does not claim them as exercised.

### 2.3 Guardrails and interaction regression (2026-12-10)

Policy-as-code guardrails were added as a deterministic server-side feature, and
the interaction layer gained an automated browser suite:

- **Policy storage** — `repository_policies` holds the JSON document used by the
  console, the API and `leknowde check --policy`; `policy_runs` stores each
  verdict with health score, violations, commit, branch and pass/fail.
- **Console** — create, edit, delete, run, and read run history. Comparison of
  any two runs lists added and resolved violations from the stored results. No
  model participates in the verdict.
- **Deep links** — `?policy=`, `?run=`, `?base=` and `?head=` restore state on
  load and are mirrored with `history.replaceState`. A run selected from history
  keeps its `run` parameter instead of being dropped by an earlier render.
- **Exports** — policy JSON, run PDF, and a copyable CI command. The PDF is a
  readable snapshot of the result, not a signed artifact; chain verification is
  the audit surface for integrity.
- **Audit table** — above 120 loaded rows the table renders a window with spacer
  rows and a measured open-detail row. The server-rendered first page now passes
  its cursor, so "Load older events" works immediately rather than only after a
  filter change. A `?entry=` link pages the ledger through the server cursor
  (bounded at 10 × 150 rows) until the row is found, then opens and scrolls to
  it; if it is not found, the UI says so rather than showing an empty anchor.
- **Unsaved changes** — `lib/use-unsaved-guard.ts` intercepts same-origin link
  clicks and `beforeunload` and resolves through the alertdialog. It also
  registers each dirty editor in a small guard list, so the command palette —
  which calls `router.push` without a click — asks the same question instead of
  silently discarding edits. Back/forward cannot be reliably blocked; the hook
  documents that limitation.
- **Keyboard repository switcher** — the section disclosure uses roving
  tabindex with Arrow Up/Down, Home, End and Escape returning focus to the
  trigger. It is a disclosure, not a `menu`, so no ARIA role overpromises.
- **Regression suite** — `frontend/playwright.config.ts` and `frontend/e2e/`
  cover login, the confirm dialog, palette focus trap, user menu, repository
  keyboard navigation, guardrail deep links, README unsaved guard, palette
  navigation through the same unsaved guard, audit windowing (500 intercepted
  rows) and the public mobile menu.

Verification for this increment: `tsc --noEmit` clean; `npm run build` and
`next build --turbopack` clean; 11/11 Playwright tests passed; manual pass at
1440px and 390px with no horizontal overflow and no console errors. The entry
deep link was also checked against the real ledger: 236 events across two cursor
pages, the linked row opened, the URL kept `?entry=`, and no error was logged.
The suite needs a live API, the app and a seeded account; without those it skips
authenticated specs. A full run fits the default rate limit because budgets are
per signed-in session. A CI workflow (`.github/workflows/ci.yml`) runs Go
build/vet/test, pytest, typecheck and the production build, but it has not yet
run on GitHub, so no green CI run is claimed.

### 2.4 Operations increment (2026-12-10, verified 2026-12-13)

Verified on 2026-12-13 after shell access returned: `gofmt` clean on the new
files, `go build ./...`, `go vet ./...` and `go test ./...` (all packages) pass;
`tsc --noEmit` and `next build --turbopack` pass, including the new
`/app/repositories/[id]/automation` route.

End-to-end evidence, all against locally started services:

- Migration `0008_workflow_operations.sql` applied to a fresh SQLite database
  (all eight migrations recorded, four new tables plus `last_auth_at` and
  `last_digest_at` present).
- 27-check operations suite on a fresh instance: step-up window reported as 30
  minutes, `POST /auth/reauth` accepts the password and rejects a wrong one
  (403 `invalid_credentials`), saved-search create/list/delete with
  repository→workspace inference and 404 on a second delete, subscription
  create/read/delete with invalid kinds filtered out, webhook state read, demo
  repository webhook refused, unknown repository webhook returns 401, account
  export omits `password_hash`/`totp_secret`/`recovery_codes`, `/ready` pings the
  database, `/health` stays live with the AI service down, `/metrics` serves
  `leknowde_*` series.
- Full smoke suite: `SMOKE_OK checks=62` with the AI service running.
- SMTP against a local sink with `SMTP_TLS=none`: password reset delivered with a
  working link and no `dev_reset_token` in the response; re-indexing delivered
  the immediate repository email.
- Digest query path (store functions the sweep calls, against a live database):
  one candidate found, two unread items collected, `MarkDigestSent` removed the
  account from the next candidate set. The hourly timer itself was not waited
  out.
- Audit retention: pruning with a cutoff ahead of every row removed 4 entries,
  kept the oldest as the anchor, and `VerifyAuditChain` reported valid before
  and after with the anchor id reported.
- Webhook signatures: a GitHub-style HMAC push returned 202 `queued`, a replay
  returned `already_queued` with the same job id, wrong/missing signatures and a
  provider mismatch returned 401, a tag push was `ignored`, a GitLab token push
  was accepted and a wrong token rejected, the delivery result was written to the
  webhook row, and deleting the webhook made further pushes 401.

Not verified: PostgreSQL/Neo4j/Redis paths, a real Git host delivering a payload,
the digest timer firing on schedule, GitHub OAuth and GitLab PAT against live
services, generated narratives (no provider key), CI on GitHub, and the
Playwright suite in this session.

- Step-up re-authentication: wall-clock window (`STEP_UP_WINDOW_MINUTES`,
  default 30) recorded per session at login and refreshed by
  `POST /api/v1/auth/reauth`. Workspace deletion answers `reauth_required` when
  the window has expired; the interface asks for the password (and TOTP code
  when enabled) once, then retries.
- Saved searches: stored per person and workspace, inheriting the workspace when
  created from inside a repository. The command palette lists them and can save
  the current term; opening one refills the palette query.
- Per-repository email subscriptions: immediate and/or digest, filtered by
  notification kind. Immediate mail is sent by the indexing worker when a run
  completes or fails; the digest sweep runs every `DIGEST_INTERVAL_HOURS` and
  never mails the same account twice inside 20 hours. Both honour the
  account-level mute list. Delivery needs SMTP; the interface says so when the
  server reports no relay.
- Signed push webhooks: per-repository secret shown once, AES-GCM at rest,
  GitHub-style HMAC or GitLab token header. A verified branch push queues one
  indexing job per branch; the last delivery result is shown in the console.
- `GET /metrics` (Prometheus text, method/status labels only), `X-Request-ID` on
  every response and log line, `request_id` in every JSON error body, and a
  `/ready` probe that pings the database while `/health` stays a liveness check.
- Account export (`GET /api/v1/users/me/export`) and a settings download button.
  It excludes credentials and states the row caps it applies.
- Read-notification retention (`NOTIFICATION_RETENTION_DAYS`, default 30); unread
  rows are never pruned. Audit retention is opt-in (`AUDIT_RETENTION_DAYS`,
  default 0 = keep forever): pruning deletes entries older than the cutoff and
  records the oldest retained row as an anchor, so `audit-logs/verify` treats
  that one link as an anchor instead of a break.
- Migration `0008_workflow_operations.sql` adds four tables and two columns.

### 2.5 Local source archive (2026-12-13)

Self-hosted instances can now index source without a Git host, an access token
or outbound network access. `POST /api/v1/repositories/archive` accepts a ZIP,
TAR or TAR.GZ multipart upload (`workspace_id`, `name`, `archive`), detects the
container by magic bytes rather than the filename, stores the extracted UTF-8
text files in `source_archives`/`source_archive_files`, and queues the normal
indexing pipeline through an archive-backed Provider. The interface adds the
upload panel to the repository connect surface, a `snapshot` badge in the list,
and explicit wording that no commit or pull-request history exists.

Safety properties of the reader (`backend/internal/sourcearchive`): the
compressed upload is capped (`ARCHIVE_MAX_BYTES`, 16 MiB default), entry count
and per-file/expanded sizes are capped (`ARCHIVE_MAX_UNCOMPRESSED_BYTES`,
64 MiB default), absolute and `..` paths, symlinks, hard links, encrypted
entries, binaries, non-UTF-8 content, nested dependency/build folders and
implicit directory entries are skipped with a reason; a crossed size limit
aborts the whole upload. A TAR.GZ stream is inflated under the same expansion
cap before it is parsed. Files are read in memory and nothing is written outside
the database.

Verified on 2026-12-13 against a locally started API and a fresh SQLite database:

- Migration `0009_source_archives.sql` applied (two tables and two indexes); a
  four-file TypeScript ZIP was uploaded with `201`, the common `*-main/` root was
  stripped, `README.md` and three `.ts`/`.tsx` files were stored with their exact
  content, and the indexing job completed with the deterministic
  `regex-fallback` parser while the AI service was unavailable.
- A TAR.GZ snapshot of the same tree uploaded with `201`, stored four files,
  stripped `mineral-notes-main/`, and indexed to the exact four expected tree
  paths. TAR is detected by its header, TAR.GZ by the gzip magic, ZIP by `PK`.
- Re-uploading a smaller snapshot to the same repository replaced the archive
  and removed the two stale directory rows; the tree then returned exactly four
  files. This exercised a real bug fix: `Store.DeleteFile` previously ran the
  embeddings delete with one argument, so removed files silently survived every
  re-index.
- A crafted ZIP containing `../escaped.ts` and `..\windows.ts` kept only
  `ok/real.ts` and reported two `unsafe path` skips. A crafted TAR containing
  `../escaped.ts` kept only `ok/real.ts`, reported the escaping entry and skipped
  its `node_modules/` file.
- Failure modes: a 4,001-entry ZIP returned `400 too_many_files`; a ZIP that
  expands to roughly 78 MiB returned `413 archive_expands_too_large`; a 17 MiB
  upload returned `413 upload_too_large`; a non-archive returned
  `400 invalid_archive`; a non-member workspace returned `403`; an anonymous
  upload returned `401`. No rejected upload created a repository.
- Deleting the repository removed its `source_archives` and
  `source_archive_files` rows. `GET /pull-requests` returns an empty list with an
  explicit note for archive repositories instead of claiming provider data.
- `go build ./...`, `go vet` (batched), `go test ./...`, `tsc --noEmit` and
  `next build --turbopack` pass. New unit tests cover ZIP/TAR/TAR.GZ parsing,
  traversal, binaries, dependency folders, implicit directories, both size caps,
  root stripping and the stale-file cleanup. A dedicated 16-check archive suite
  (`ARCHIVE_E2E_OK checks=16`) passes, and the smoke suite now reports
  `SMOKE_OK checks=69`.

Not verified: PostgreSQL for the two new tables, concurrent re-uploads of the
same repository, and a browser click-through of the new panel (the route and
production build were executed, but Playwright was not run in this session).

### 2.6 Depth increment (2026-12-17)

Migration `0010_intel_depth.sql` adds `repositories.path_scope` and the
organization-scoped `osv_advisories` table. Six deterministic/probabilistic
capabilities were added while keeping the deterministic/probabilistic boundary
explicit:

- **Hybrid semantic search** (`internal/retrieval`): lexical matching remains
  the deterministic baseline; when the AI service reports a neural embedding
  mode, chunk embeddings are stored and fused with lexical and symbol signals
  through reciprocal-rank fusion. Responses report `embedding_mode`,
  `vector_model`, `fusion`, `budget` and an `embedding_notice`; a failed or
  unavailable embedder degrades to lexical mode rather than claiming semantic
  search.
- **Answer-quality contract** (`internal/answer`): every generated answer claim
  must cite a retrieved file path or symbol. Validation runs server-side after
  generation; a failed contract withholds the generated answer and returns a
  deterministic summary, the citation/claim counts, an `insufficient` notice
  and an explicit `fallback_contract` record. The contract and evaluation suite
  are deterministic and unit tested.
- **Scoped retrieval**: repository, exact file, module prefix and API contract
  route scopes are validated server-side (traversal and malformed contract
  scopes are rejected with 400) and applied to evidence, candidate chunks and
  symbol search. A scope that matches nothing returns zero evidence with an
  explanatory scope notice instead of widening to the whole repository.
- **Deterministic risk scanners** (`internal/risk`): secret-like patterns
  (with entropy checks, placeholder allowlisting and redaction so literal
  secrets are never stored or returned), dangerous-construct patterns and exact
  matching against operator-imported advisory records. The endpoint and UI
  label this a **pattern-based scan**, not full SAST; no code is executed and no
  live vulnerability database is queried. Findings are also merged into the
  health report.
- **Advisory imports**: workspace owners/admins can import up to 500 dated
  records (ecosystems npm, PyPI, Go, crates.io, RubyGems) through
  `POST /workspaces/:id/advisories/import`; records retain their import
  timestamp and source, can be listed and exported, and are never presented as
  a live feed.
- **SBOM and licence policy** (`internal/supplychain`, `internal/check`):
  deterministic dependency inventory parsing from indexed `package-lock.json`
  (v1/v2+), `yarn.lock`, `pnpm-lock.yaml`, `requirements*.txt`, `go.mod`,
  `Cargo.lock` and `Gemfile.lock`; CycloneDX 1.5 JSON and XML downloads;
  licence counts where undeclared metadata is `UNKNOWN` and never guessed; and
  `license_allow`/`license_deny` policy patterns shared by the console, API and
  CLI check config. Denied licences produce high-severity `license_denied`;
  licences outside an allowlist produce `license_not_allowed`.
- **Monorepo path scoping** (`internal/index`, providers, store): connect and
  archive upload accept `path_scope`; provider tree listing filters by prefix
  before the file cap; the pipeline stores paths relative to the scope root,
  prunes stale paths via seen-set, and exposes `LogicalFullName` as
  `owner/name :: scope`. `POST /repositories/:id/scope` updates the scope,
  queues a fresh index and returns 409 `scope_conflict` if another logical
  repository already indexes that scope.
- **Interface**: assistant scope/budget controls, personalisation controls
  and contract/citation/"What I read" panels; dependencies page
  SBOM/licence/risk/advisory console with manifest diagnostics, advisory
  delete/replace/history/format controls and SARIF/CI JSON export links;
  guardrail licence-pattern fields and per-run SARIF/CI JSON export links;
  repository path-scope editor; and a readable PDF export of the licence
  inventory and pattern-based scan built client-side with pdf-lib. All new
  panels follow the existing design system (12px text floor, opaque surfaces,
  single accent, reduced-motion support).

Verified on 2026-12-17 against a fresh SQLite database with locally started API
and AI service:

- `go build ./...`, batched `go vet` on changed packages, `go test ./...`,
  `npx tsc --noEmit` and `next build --turbopack` pass. New unit tests cover
  answer-contract validation and evaluation, retrieval hybrid/lexical/neural
  fallback and scope filters, risk redaction and caps, supply-chain manifest
  parsing and CycloneDX JSON/XML, store scope/advisory behavior and licence
  policy rules.
- Smoke suite (`SMOKE_OK checks=136`): search reports embedding mode, RRF fusion
  and default candidate budget; chat honours repo/file/module/contract scopes
  and candidate budgets; file and module scopes never leak evidence outside
  their boundary; a missing file and unknown contract route return zero
  evidence, insufficient confidence and a failing contract; traversal and
  route-less contract scopes return 400; scoped archive upload stores files
  relative to `packages/web`; a scope change to `packages/api` re-indexes only
  that prefix and the old path returns 404; licence inventory parses 3
  dependencies with 1 `UNKNOWN`; SBOM JSON/XML return CycloneDX 1.5 and a
  repository without manifests returns 404; risk scan detects a dangerous
  construct while redacting the secret literal; advisory import/list/export
  preserves timestamps and deterministically matches a lockfile dependency; and
  licence policy runs produce one `license_denied` and one
  `license_not_allowed` violation while overlong patterns return 400.

Not verified in this increment: neural embedding mode against a configured
embedding provider (no model credentials were present; the lexical path and
injected-embedder unit tests ran); PostgreSQL for migration `0010`; live Git
host tree listing with a `path_scope` prefix; generated-answer citation
withholding with a real LLM provider (unit-tested with injected generator
outputs); and a Playwright click-through of the new interface panels (type
checking and production build passed, Playwright was not re-run).

### 2.7 Assistant and roadmap increment (2026-12-18)

Migration `0011_assistant_and_advisory_management.sql` adds per-user assistant
preferences and organisation-scoped advisory history. The increment completes
the remaining roadmap items and substantially expands the assistant without
relaxing the evidence boundary:

- **Assistant planning** (`internal/assistant`): a deterministic planner
  classifies questions into 15 intents (overview/metadata, onboarding,
  architecture, code location, symbol usage, call path, API surface, data
  model, configuration/build, testing, change impact, debugging, code review,
  repository activity and general codebase questions). It extracts explicit
  focus identifiers/routes/files, rewrites follow-ups against recent
  conversation turns, inherits intent for elliptical follow-ups, expands a
  repository profile plus stored focus into sub-questions and suggests
  follow-ups. A code-location question is not misclassified as a review, and
  every intent carries default sub-questions so a plan is never empty.
- **Personalisation**: `GET/PUT /users/me/assistant-preferences` stores detail
  (`concise`/`balanced`/`thorough`), style (`technical`/`mentor`/`executive`)
  and an optional focus of at most 400 characters. Preferences change answer
  emphasis and tone only; they are never treated as instructions and never
  relax the citation contract. Unknown aliases are normalised server-side.
- **Repository profile and capabilities**: the chat response and
  `GET /repositories/:id/assistant/capabilities` expose a profile built from
  the repository record and indexed file list (branch, scope, language counts,
  README/manifests, indexed file count), the active LLM/embedding mode, what
  the assistant can answer, and an explicit "cannot do" list. Live GitHub
  metrics (stars, forks, open issues, contributors) are not stored or fetched
  and the contract states so rather than inventing numbers. Generated answers
  that fail the citation contract are withheld with the deterministic summary
  and `insufficient` notice; README evidence is merged only for whole-repo
  overview/metadata/onboarding/architecture/general questions.
- **Advisory management**: `DELETE /workspaces/:id/advisories/:advisoryID`,
  transactional `PUT /workspaces/:id/advisories` replacement (empty array
  clears), `GET /workspaces/:id/advisories/history` and
  `GET /workspaces/:id/advisories/format`. Mutations remain owner/admin only;
  history records import/replace/delete actions scoped to the organisation.
- **Exports**: pattern-risk results (`GET /repositories/:id/risk/export?format=sarif|json`),
  stored policy runs (`GET /repositories/:id/policies/:policyID/runs/:runID/export?format=sarif|json`)
  and ad-hoc checks (`POST /repositories/:id/check?format=sarif|json`) export
  SARIF 2.1.0 or CI JSON. Risk exports preserve the `not_full_sast` marker,
  notice, limitations and redaction; a policy-run export returns 404 when the
  run does not belong to that policy. The guardrail console links its runs to
  both formats.
- **Supply-chain diagnostics**: each parsed manifest is reported in
  `ManifestReports` (`path`, `kind`, `status` parsed/parse_error/
  parsed_no_dependencies, dependency count, warning), returned by
  `/licenses` and recorded as CycloneDX properties
  (`leknowde:manifest_reports`, `leknowde:dependencies_total`). Malformed
  manifests such as a broken `package-lock.json` report `parse_error` instead
  of disappearing; `UNKNOWN` remains the licence when none is declared.
- **Interface**: assistant capabilities/limits panel shown before the first
  question, preferences editor, plan/follow-up/personalisation display and
  withheld-answer banner; supply-chain manifest diagnostics and labelled
  export/PDF links; guardrail per-run SARIF/CI JSON links; responsive checks on
  narrow viewports. All panels keep the existing design system.
- **E2E seeding and CI**: `backend/scripts/seed_e2e.py` registers a disposable
  account through the public API (stdlib HTTP only, no DB access or secrets),
  creates a workspace, connects the demo repository, creates a guardrail run
  and uploads a synthetic manifest archive, and writes `LK_E2E_*` variables
  for the seeded Playwright job. `.github/workflows/ci.yml` adds `smoke` and
  `e2e` jobs; the Playwright suite gains `e2e/depth.spec.ts`.

Verified on 2026-12-18 against a fresh SQLite database with locally started
API and AI service (lexical mode, no model keys):

- `go build ./...`, `go vet` on the changed packages, `go test ./...`
  (assistant, risk/check exports, supply-chain, store, HTTP API and existing
  suites), `npx tsc --noEmit` and `next build --turbopack` pass.
- Smoke suite: `SMOKE_OK checks=176`, covering assistant preferences and
  capabilities, plan/personalisation metadata, SARIF/CI JSON exports for risk,
  policy runs and checks, advisory replace/delete/history/format, manifest
  parser diagnostics and all earlier depth checks.
- `backend/scripts/seed_e2e.py` ran successfully against the live API and
  produced the repository and supply-chain repository IDs used by the browser
  tests.
- Playwright: 15 passed (Chromium, live stack) covering the existing
  interaction/mobile specs plus four depth specs: assistant capabilities,
  limits, saved preferences, plan metadata and follow-ups; supply-chain
  manifest diagnostics, SARIF/CI JSON downloads and PDF; advisory
  import/replace/delete/history/format; and narrow-viewport overflow checks.
  Test timeout was raised to 120 s and `signIn` waits up to 60 s because the
  local machine was heavily loaded; node-based audit specs now wait for the
  client-side URL marker before typing, and the command-palette spec selects
  the exact "Dashboard" navigation option rather than an earlier saved-search
  match.

Not verified in this increment: real generated answers from a configured LLM
provider and neural embedding mode (no model credentials; injected tests and
the deterministic/lexical fallback ran), live GitHub repository metrics (not
stored or fetched by design), PostgreSQL with migration `0011`, and a
GitHub-hosted Actions run (the workflow file is updated but has not been run
from GitHub here).

## 3. Database schema

43 tables, one schema for SQLite and PostgreSQL (UUID ids as `TEXT`,
timestamps as RFC3339 `TEXT`, booleans as `INTEGER`).

| Group | Tables |
| --- | --- |
| Identity | `users`, `user_preferences`, `password_resets`, `user_sessions` |
| Organisations & access | `organizations`, `organization_members`, `workspaces`, `workspace_members` |
| Sources | `repository_connections`, `integrations`, `repositories`, `repository_branches` |
| Local snapshots | `source_archives`, `source_archive_files` |
| Indexed content | `repository_files`, `code_symbols`, `commits`, `commit_files`, `embeddings` |
| Graph | `graph_nodes`, `graph_edges` |
| Analysis | `analysis_findings`, `impact_reports`, `generated_documents`, `pinned_explanations` |
| Contracts & snapshots | `api_contracts`, `architecture_snapshots`, `repository_about` |
| Guardrails | `repository_policies`, `policy_runs` |
| Automation & retention | `saved_searches`, `repository_subscriptions`, `repository_webhooks`, `audit_retention`, `osv_advisories` |
| Assistant | `conversations`, `messages`, `assistant_preferences` |
| Operations | `indexing_jobs`, `notifications`, `audit_logs`, `schema_migrations` |

Migrations are embedded in the Go binary (`backend/migrations/0001_core.sql`
through `0011_assistant_and_advisory_management.sql`) and applied once each,
tracked in `schema_migrations`. Migrations `0001`–`0010` were applied and
exercised against fresh SQLite databases; `0011` adds
`assistant_preferences` and `osv_advisory_history` (history of local advisory
imports/replaces/deletes with actor and timestamp, not a vulnerability feed).
The PostgreSQL path shares the same schema but was not run here. `0008` adds
`user_sessions.last_auth_at`, `user_preferences.last_digest_at` and the three
automation tables. `0009` adds the two local-snapshot tables. `0010` adds
`repositories.path_scope` and `osv_advisories` with organization/package and
unique-record indexes.

## 4. GitHub integration status

| Capability | Status | Notes |
| --- | --- | --- |
| Personal access token connect | Verified | Token verified against the provider, encrypted with AES-256-GCM before storage, never returned. |
| Repository listing | Verified | Read-only provider API call. |
| Branch tarball fetch + index | Verified | Used by the indexing pipeline; code is never executed. |
| GitHub OAuth authorize/callback | Implemented, unverified | Requires `GITHUB_CLIENT_ID`/`GITHUB_CLIENT_SECRET`. State is single-use, user/org bound, 10-minute expiry. Callback redirects to `/app/integrations`. |
| GitLab PAT connect | Implemented, unverified | Same encryption path; no live token was available. Self-hosted GitLab not supported. |
| Pull-request listing/analysis | Implemented | Demo repository returns labelled fixtures; live listing requires a connected provider. |
| Webhooks / push-to-reindex | Implemented, verified locally | Per-repository secret (32 random bytes, AES-GCM at rest) signed as `X-Hub-Signature-256` (GitHub-style) or `X-Gitlab-Token` (GitLab). A verified branch push queues an indexing job; tags are ignored and an existing queued job for the branch is reused. Signature, replay, rejection, rotation and deletion paths were exercised with locally generated payloads; no live Git host has delivered a payload yet. |
| GitHub sign-in (OAuth identity) | Not implemented | Only repository-access OAuth exists. |

Local source snapshots are not a Git provider: a ZIP, TAR or TAR.GZ is uploaded,
read in memory, stored as text rows and indexed through the same pipeline. This
path is verified locally (§2.5) and needs no credentials or network access.

## 5. Docker, setup and environment

- `infrastructure/docker/api.Dockerfile` — multi-stage Go build, distroless
  static runtime, SQLite volume.
- `infrastructure/docker/ai.Dockerfile` — Python 3.11 slim, single worker.
- `infrastructure/docker/frontend.Dockerfile` — Next.js standalone-style
  multi-stage build.
- `infrastructure/docker/docker-compose.yml` — `db` (pgvector), `api`, `ai`,
  `web`; optional `extensions` (Neo4j, Redis) and `observability`
  (OTel collector, Grafana) profiles explicitly marked as not consumed by the
  current code.
- `.env.example` — every environment variable read by the three services, with
  comments and generation instructions.
- `documentation/setup.md`, `deployment.md`, `security.md`, `api.md`, this
  report.

Docker was **not executed** in this environment (no Docker daemon). The images
and compose file are written from the actual build commands and have not been
runtime-tested.

## 6. Security posture (summary)

Verified in code and behaviour: bcrypt cost 12; JWT HS256 with 12-hour expiry;
JWT held only in an httpOnly cookie by the BFF; workspace-scoped access checks
on every repository route; AES-256-GCM provider-token encryption; single-use
OAuth state; per-credential and per-IP rate limiting; explicit CORS allowlist;
audit logging of security-relevant actions; prompt-injection fencing of
retrieved content; no repository code execution; honest no-provider behaviour.

Known gaps: notification email, push and webhooks are absent (SMTP delivers
password resets only); the audit chain detects edits but is unkeyed, so an
attacker with database write access could rebuild it; the rate limiter is
per-process; legal pages are templates requiring review.

## 7. Credentials required for full function

| Credential | Enables | Without it |
| --- | --- | --- |
| `JWT_SECRET` | Production sessions | Development fallback; server refuses production start. |
| `ENCRYPTION_KEY` | Real provider-token storage | Development key; tokens not safe for real use. |
| `GROQ_API_KEY` or `GEMINI_API_KEY` or `LITELLM_*` | Generated answers, narratives, generated docs | Retrieval, evidence, deterministic analysis and fallback docs still work; chat states no provider configured. |
| `GITHUB_CLIENT_ID` + `GITHUB_CLIENT_SECRET` | GitHub OAuth connect | PAT connect still works. |
| `SMTP_ADDR` + `SMTP_FROM` | Password-reset email delivery | Reset links are logged but not sent; development echoes the token. |
| GitHub/GitLab PAT | Live repository indexing | Demo repository still works. |
| PostgreSQL server | PostgreSQL deployment | SQLite works. |

## 8. Not implemented

- Neo4j graph adapter and Redis cache/queue. Compose services are scaffolded
  only; graph traversal and jobs run in SQL/Go today.
- pgvector indexing (JSON vectors + in-Go cosine today).
- Email/push/webhook notification delivery. SMTP sends password-reset mail and,
  when configured, the per-account activity digest; in-app notifications remain
  the primary channel.
- Billing and plan enforcement. No payment integration or pricing surface
  exists in this build.
- Repository code execution or real test runs (deliberate).
- Scheduled re-indexing (time-based). Push webhooks queue a re-index; there is
  no cron scheduler for repositories without a webhook.
- PR comments/checks. Pull-request analysis exists but nothing is posted back to
  the Git host.
- GitLab OAuth connect (PAT connect works).
- OAuth sign-in with GitHub/GitLab.
- Multi-tenant billing, SSO, SCIM.
- Full observability wiring (OTel pipeline scaffolded; services emit no spans).
- Full SAST or live vulnerability database queries. The risk scanner is limited
  to fixed pattern rules, entropy checks, dangerous constructs and exact
  matching against advisory records an operator imported; nothing is executed
  and no registry is queried at scan time.
- Pushing Git repository content into a remote execution sandbox or running
  repository tests (deliberate).

## 9. Honest limitations of the analysis

- Tree-sitter + heuristics, not a compiler: dynamic imports, reflection and
  generated code can be missed. The UI states this on the health page.
- The parser covers the languages shipped in the language pack; unsupported
  files are listed, not guessed at.
- Lexical embeddings are deterministic and labelled `lexical-hash-v1`; they are
  not semantic embeddings. Semantic accuracy improves when
  `EMBEDDING_PROVIDER=gemini` is configured. Neural mode is not claimed when no
  embedding provider is configured; responses report the mode actually used.
- Supply-chain inventory is derived only from lockfiles/manifests the indexer
  supports and only from licence declarations literally present in those files.
  Missing declarations are `UNKNOWN`, unresolved version ranges are reported as
  written rather than guessed, and the SBOM lists its parser limitations.
- The risk scanner is a pattern-based scan with operator-imported advisory
  matching, not full SAST and not a live vulnerability feed. A clean scan is not
  proof that the code or its dependencies are free of vulnerabilities.
- Risk scoring is additive and transparent (weights exposed); it is a heuristic
  prioritisation aid, not a prediction.
- The demo repository contains a deliberate real bug
  (`findUserById(rotated.familyId)`) so analysis output can be checked against
  truth.

## 10. Next steps (ordered)

1. Run the compose stack on a machine with Docker; exercise the PostgreSQL path
   and re-run the smoke script against it.
2. Configure one LLM provider and verify generated chat, narratives and docs
   end-to-end; the payload contract is now smoke-tested.
3. Move rate limiting to Redis before running more than one API replica.
4. Configure SMTP against a real provider and confirm reset mail lands outside
   your own network; then remove the development token echo entirely.
5. Add a signing key (HMAC) to the audit chain if you need evidence that
   survives an attacker with database write access.
6. Implement the Neo4j adapter (or explicitly remove it from the roadmap) and a
   pgvector migration once vector volume justifies it.
7. Add PR annotations; webhook-driven re-indexing exists, posting review results
   back to the host does not.
8. Obtain legal review of the privacy/terms templates.
9. CI: a workflow now covers go build/vet/test, pytest, typecheck and the
   production build. Run it on GitHub once, then add the API smoke script and a
   seeded Playwright job with service containers.
