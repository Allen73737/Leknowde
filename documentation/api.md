# API surface (v1)

Base URL: `http://localhost:8080/api/v1` (direct) or `/api/lk/...` through the
Next.js BFF. All authenticated routes expect `Authorization: Bearer <jwt>` or
the `lk_session` cookie. Errors use:

```json
{ "error": "code", "message": "Human-readable explanation." }
```

List responses are wrapped in a named key (`workspaces`, `repositories`,
`symbols`, `messages`, ...). Single-resource creation returns the resource or a
named wrapper; the smoke script in `backend/scripts/smoke.ps1` documents the
exact shape of every response.

## System

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/health` | Liveness plus a database and AI service snapshot. Always 200 while the process answers. |
| GET | `/ready` | Readiness; 503 when the database cannot be pinged. |
| GET | `/metrics` | Prometheus text: request counts, duration histogram and rate-limited count. Requires a bearer token when `METRICS_TOKEN` is set. |
| GET | `/meta` | Product capabilities, integrations and parser status. |

Every response carries `X-Request-ID`; JSON errors also include `request_id`.

## Authentication

| Method | Path | Notes |
| --- | --- | --- |
| POST | `/auth/register` | Creates user + default workspace; returns token and organisation. |
| POST | `/auth/login` | Returns JWT. |
| POST | `/auth/logout` | Audit-only; JWTs are stateless. |
| POST | `/auth/reauth` | Proves the password (and TOTP code) again and opens the per-session step-up window. Returns 403 `reauth_required` from guarded actions when it has expired. |
| POST | `/auth/forgot-password` | In development, returns the reset token in the response. |
| POST | `/auth/reset-password` | Consumes a single-use token. |
| GET | `/auth/me` | User, organisation, preferences. |
| GET | `/auth/totp` | Whether TOTP is enabled. |
| POST | `/auth/totp/setup` | Returns a new secret and provisioning URI; not yet active. |
| POST | `/auth/totp/enable` | Confirms a code and activates TOTP. |
| POST | `/auth/totp/disable` | Requires the current password. |

`POST /auth/login` accepts an optional `code` once TOTP is enabled; without it
the response says `totp_required` and no token is issued.

## Account

| Method | Path | Notes |
| --- | --- | --- |
| PATCH | `/users/me` | Display name, avatar URL. |
| POST | `/users/me/password` | `{current_password, new_password}`; signs out other sessions. |
| GET | `/users/me/export` | Account JSON: profile, preferences, sessions, workspaces, repositories, saved searches, subscriptions, notifications (500) and organisation audit rows (2,000). Never credentials. |
| DELETE | `/users/me` | Requires `{confirmation:"DELETE", password:"..."}`. |
| GET/PUT | `/users/me/preferences` | Theme, workspace, notification kinds. |
| GET | `/users/me/sessions` | Active sessions with creation and last-seen time. |
| POST | `/users/me/sessions/revoke` | `{id}` or `{all:true}`; the current session can be kept. |

## Workspaces

`GET/POST /workspaces`, `GET/PATCH/DELETE /workspaces/:id`,
`GET /workspaces/:id/members`, `POST /workspaces/:id/members`,
`DELETE /workspaces/:id/members/:userID`,
`GET /workspaces/:id/repositories`.

Roles: `owner`, `admin`, `member`, `viewer`. Repository routes check
workspace membership on every call. Deleting a workspace or repository requires
a password confirmation inside `STEP_UP_WINDOW_MINUTES`; otherwise the API
answers 403 `reauth_required` and `POST /auth/reauth` opens the window for that
session.

## Integrations

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/integrations` | Connection status per provider (never the secret). |
| POST | `/integrations/:provider/token` | Verifies then encrypts a PAT. |
| GET | `/integrations/:provider/repositories` | Lists provider repositories. |
| DELETE | `/integrations/:provider` | Deletes the stored token. |
| GET | `/integrations/github/authorize` | Starts GitHub OAuth (requires config). |
| GET | `/integrations/github/callback` | Exchanges the code, stores an encrypted token, redirects to the app. |

`:provider` is `github` or `gitlab`.

## Repositories

| Method | Path | Notes |
| --- | --- | --- |
| POST | `/repositories` | `{workspace_id, provider, full_name}`; queues indexing. |
| POST | `/repositories/demo` | `{workspace_id}`; bundles `leknowde/mineral-notes`. |
| GET | `/repositories/:id` | Repository record. |
| DELETE | `/repositories/:id` | Cascades files, symbols, graph, documents. Requires a recent password confirmation. |
| GET/PUT/DELETE | `/repositories/:id/subscription` | Per-person email preference: immediate, digest, kinds. |
| GET/PUT/DELETE | `/repositories/:id/webhook` | Signing configuration for push-to-reindex. The secret is returned only when it is created or rotated. |
| GET | `/repositories/:id/branches` | Provider branches. |
| POST | `/repositories/:id/index` | Queue a re-index; returns the job. |
| GET | `/repositories/:id/jobs` | Recent jobs for the repository. |
| GET | `/repositories/:id/tree` | Indexed file tree. |
| GET | `/repositories/:id/file?path=` | File content (bounded). |
| GET | `/repositories/:id/symbols` | Symbol index. |
| GET | `/repositories/:id/search?q=` | FTS + vector + symbol search; returns `evidence`, `strategy`, `candidates`. |
| GET | `/repositories/:id/overview` | Stats, languages, fan-in leaders, routes, commits. |
| GET | `/repositories/:id/graph?view=` | Graph projection (`architecture`, `module`, `file`, `symbol`, `test`). |
| GET | `/repositories/:id/dependencies` | Modules, cycles, unused-import candidates. |
| GET | `/repositories/:id/cycles` | Cycle list only. |
| GET | `/repositories/:id/health` | Findings, penalties, metrics, stated limitations. |
| GET | `/repositories/:id/onboarding` | Deterministic 7-step reading plan. |
| GET | `/repositories/:id/twin` | Static graph projection with node-kind statistics. |
| GET/POST | `/repositories/:id/impact` | List saved reports / run a new analysis. |
| GET/POST | `/repositories/:id/documents` | List documents / generate one (`architecture`, `readme`, `api`, `onboarding`). |
| GET/POST | `/repositories/:id/readme` | Deterministic README draft from indexed facts / save it as a document. |
| GET/PUT | `/repositories/:id/about` | GitHub About payload: description, up to 20 topics, licence and manifest signals. |
| GET/POST | `/repositories/:id/conversations` | List/create conversations. |
| POST | `/repositories/:id/chat` | Retrieval-first answer; returns evidence even without an LLM. |
| GET | `/repositories/:id/pull-requests` | Provider PR list (demo = fixtures). |
| POST | `/repositories/:id/pull-requests/:number/analyze` | Deterministic PR impact + optional narrative. |
| GET | `/repositories/:id/explain?path=` | Deterministic explanation for a file. |
| POST | `/repositories/:id/explain/narrative` | Optional model prose over the deterministic payload. |
| GET/POST | `/repositories/:id/explanations` | List or pin an explanation by `content_sha`. |
| GET/DELETE | `/repositories/:id/explanations/:pinID` | Read or remove one pin. |
| GET | `/repositories/:id/contracts` | Extracted API contracts. |
| GET | `/repositories/:id/contracts/diff` | Contract changes against the previous snapshot. |
| GET/POST | `/repositories/:id/snapshots` | List or create an architecture snapshot. |
| GET | `/repositories/:id/snapshots/:snapshotID` | One snapshot. |
| GET | `/repositories/:id/diff` | Architecture diff between two snapshots. |
| GET | `/repositories/:id/ownership` | CODEOWNERS-style ownership map. |
| POST | `/repositories/:id/test-select` | Select affected tests for a path set. |
| POST | `/repositories/:id/check` | Run an ad-hoc fitness check against a branch or file list. |
| GET/POST | `/repositories/:id/policies` | List policies / save one. The JSON document is the same one `leknowde check --policy` reads. |
| GET/DELETE | `/repositories/:id/policies/:policyID` | Read or delete a policy. |
| POST | `/repositories/:id/policies/:policyID/run` | Run the policy and store the deterministic verdict. |
| GET | `/repositories/:id/policies/:policyID/runs` | Stored run history. |
| GET | `/repositories/:id/policies/:policyID/runs/:runID` | One stored run with its `CheckResult`. |

Standalone resources: `GET/PATCH/DELETE /documents/:id`,
`GET /impact/:id`, `GET /jobs/:id`, `GET /conversations/:id/messages`.

## Platform

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/notifications` | Unread count + rows. |
| POST | `/notifications/read` | `{ids:[...]}` or `{all:true}`. |
| GET | `/audit-logs` | Filterable log: `q`, `action`, `target_type`, `actor`, `from`, `to`, `limit`, `cursor`, `facets=1`. Returns `{logs, total, next, actions, target_types}`. |
| GET | `/audit-logs/export` | CSV for the same filters; bounded at 5,000 rows. |
| GET | `/audit-logs/verify` | Recomputes the SHA-256 chain and returns `{chain}`. |
| GET | `/search/symbols?q=` | Organisation-wide symbol search across accessible repositories. |
| GET/POST | `/search/saved` | List or create a saved search; `repository_id` implies its workspace. |
| DELETE | `/search/saved/:id` | Remove one saved search. |
| POST | `/webhooks/:provider/:repoID` | Unauthenticated push endpoint. Verified by `X-Hub-Signature-256` (GitHub, generic) or `X-Gitlab-Token`; a valid branch push queues one index job. |
| GET | `/dashboard` | Cross-workspace totals and recent repositories. |

`POST /repositories/:id/check` returns a bare `CheckResult` and answers **422**
when the verdict is a failure, so a CI step can fail on the HTTP status as well
as on the body.

## Envelopes worth knowing

- `graph` → `{ graph: { nodes, edges, truncated }, view }`
- `twin` → `{ nodes, edges, kinds, graph, repository }`
- `symbols` → `{ symbols, count }`
- `search` → `{ query, files, symbols, evidence, strategy, candidates }`
- `overview` → `{ repository, branch, stats, commits, endpoints, graph }`
- `health` → `{ summary: { score, grade, findings, by_severity, by_kind, penalties, limitations, metrics }, findings, cycles, unused_import_candidates, stats, analyzed_at, parser }`
- documents create → `{ document, generated_by_model, provider, note }`
- readme → `{ markdown, title, source, about }`; `about` is the stored override when
  present, otherwise a generated draft. `?source=generated` bypasses the override.
- about → `{ description, topics, max_description, max_topics, license, manifests, has_readme, source }`.
- impact create → `{ report, analysis }` where `analysis.ai_narrative_status`
  states whether a model narrative was generated or why it was not.
- PR analyze → flat analysis object.
- chat → `{ conversation_id, completed, answer, notice?, evidence, symbols, strategy, ... }`
- policies → `{ repository, branch, policies: [{ ...policy, config, latest_run, run_count }] }`
  where `config` is the JSON document, not a string.
- policy run → `{ policy, run }`; `run.result` is the stored `CheckResult`.
- policy runs → `{ policy, runs }` (summaries; fetch one run for violations).

## Graph node identity

Graph nodes expose `key` (not `id`); the frontend uses it as the React Flow node
id. Node kinds include `module`, `file`, `function`, `class`, `interface`,
`component`, `api`, `entity`, `test`, `service`, `table`.
