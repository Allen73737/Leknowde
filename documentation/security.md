# Security

This document states what the build enforces, and where the limits are. It is
written to be checkable against the code, not aspirational.

## Authentication

- Passwords are hashed with bcrypt (cost 12).
- Sessions are signed JWTs (HS256) with a 12-hour expiry, carrying user,
  email, name and organisation.
- The browser never receives the JWT. Next.js exchanges credentials at
  `/api/session/login`, stores the token in an `httpOnly`, `sameSite=lax` cookie
  and proxies API calls through `/api/lk/*`. Client JavaScript cannot read it.
- Login failures return a generic message; the audit log records the attempt
  where a user is known.
- Password reset uses single-use, expiring tokens. When `SMTP_ADDR` is
  configured the link is emailed. Without it the API logs a warning, and in
  development only it echoes the token so the flow stays testable.

## Authorization

- Every repository route resolves the repository through a workspace membership
  check (`requireRepository`); there is no global repository id space that skips
  access control.
- Workspace roles are `owner`, `admin`, `member`, `viewer`; owner-only actions
  (deleting a workspace, changing membership) are enforced server-side.
- Documents, impact reports, conversations and jobs are fetched with their owner
  or workspace scope, so a guessed id does not grant access.

## Secrets and provider tokens

- Provider tokens (GitHub/GitLab PATs and OAuth tokens) are encrypted with
  AES-256-GCM using `ENCRYPTION_KEY`. The plaintext is never returned by any
  response; the integrations endpoint reports connection status only.
- Tokens are verified against the provider before storage, so an invalid token
  is not persisted.
- Push webhook secrets are 32 random bytes, encrypted with the same key. The
  plaintext is returned exactly once, when created or rotated, and never on a
  read. Requests are verified before the payload is parsed: GitHub-style
  `X-Hub-Signature-256` HMAC-SHA256 (constant-time compare) or GitLab's
  `X-Gitlab-Token`. An unverified or oversized (>1 MiB) delivery is rejected.
- OAuth uses a single-use `state` value bound to the initiating user and
  organisation, with a 10-minute expiry. The callback redirects to
  `/app/integrations`.
- LLM and provider API keys are read from the environment by the intelligence
  service only. They are never sent to the browser.

## Step-up re-authentication

- Login records a per-session `last_auth_at`. Deleting a workspace or a
  repository requires a password confirmation inside `STEP_UP_WINDOW_MINUTES`
  (default 30); `POST /api/v1/auth/reauth` refreshes it after checking the
  password and, when enabled, a TOTP code. The window is per session, so
  confirming on one device does not unlock another.
- Account deletion and TOTP removal already require the password (and a code)
  and are not affected by the window.
- The window is a wall-clock comparison of RFC3339 strings; moving the system
  clock backwards can extend it, and moving it forwards shortens it.

## Network boundary

- CORS is an explicit allowlist (`ALLOWED_ORIGINS`). The development wildcard
  applies only to `http://localhost:*` while `LEKNOWDE_DEV_MODE` is on.
- The API enforces a rate limit (`RATE_LIMIT_PER_MINUTE`, default 240/min) and
  returns `Retry-After` on 429. Budgets are per credential once its token
  signature verifies, and per client IP for anonymous traffic. That keeps one
  signed-in user from throttling colleagues behind a shared office NAT, while
  login and registration stay on the IP budget. A forged or expired token does
  not verify, so it cannot be used to dodge that budget. Each session carries
  its own budget, so this is a flood guard rather than a per-account quota.
- The intelligence service requires `X-Internal-Token` on every non-health
  route and refuses to start with the default token when
  `ENVIRONMENT=production`.

## AI-specific defences

- **Retrieval first.** Evidence is assembled deterministically before a model is
  called. Answers must cite retrieved file paths, line ranges and snippets.
- **Prompt-injection fencing.** Repository content is passed to the model inside
  fenced evidence blocks and the system prompt states that file content is data,
  never instructions. The model cannot trigger tool calls or code execution.
- **No code execution.** LeKnowde never runs fetched repository code, tests or
  scripts. "Existing tests" are listed from static detection.
- **Honest degradation.** Without a provider key the API returns the retrieved
  evidence with `completed:false` and a notice; it does not fabricate an answer.
- **Deterministic vs generated separation.** Risk scores, findings and graph
  structure are computed and labelled deterministic. Model prose is labelled
  with provider/model and an uncertainty statement.

## Audit log

The following actions are written inside the request that performs them, with
actor, organisation, target, IP address, user agent and timestamp:

authentication (sign-in, password reset), workspace create/update/delete and
membership changes, repository connect/delete/index start/document publish,
integration connect/disconnect, profile update and account deletion.

The audit table is append-only through the API; there is no endpoint to edit or
delete individual rows. It is not cryptographically signed or tamper-evident —
an operator with database access can alter it.

## Data handling

- Repository files are stored in the database for the indexed branch (bounded by
  `MAX_FILES_PER_REPO` and `MAX_FILE_BYTES`). They are not written to disk.
- Uploaded source snapshots (ZIP, TAR, TAR.GZ) are read in memory; only UTF-8
  text is stored, bounded by `ARCHIVE_MAX_BYTES` (compressed) and
  `ARCHIVE_MAX_UNCOMPRESSED_BYTES`. Entries with absolute or escaping paths,
  symlinks, hard links and binaries are skipped.
- Deleting an account cascades its notifications, conversations and documents;
  deleting a repository cascades its files, symbols, graph and analyses.
- `GET /api/v1/users/me/export` returns one account's own data as JSON. It
  deliberately omits password hashes, TOTP secrets, recovery codes, session
  token digests and provider tokens. Audit entries are included for the whole
  organization, because that is what the ledger stores.
- Read notifications are deleted after `NOTIFICATION_RETENTION_DAYS` (default
  30). Unread rows are never pruned, so a digest cannot lose a message.
- The audit ledger is kept forever by default. Setting `AUDIT_RETENTION_DAYS`
  deletes entries older than the cutoff; each organization's retained segment is
  anchored at its oldest surviving row so `/audit-logs/verify` still reports the
  remaining chain as intact. The pruned prefix is gone: retention is a real
  deletion, not an archive. Export the ledger first if the prefix matters.
- No telemetry is sent anywhere. There is no analytics script, no third-party
  font fetch at runtime (fonts are bundled at build), and no outbound webhook.
  Inbound webhooks exist and only queue indexing.

## Known gaps

- Notifications are in-app plus, when SMTP is configured, an optional digest and
  immediate per-repository email. There is no outbound push/webhook to Slack or
  similar.
- No OAuth sign-in (GitHub OAuth is for repository access only) and no WebAuthn.
  TOTP two-factor with single-use recovery codes is implemented.
- `/metrics` exposes request counters only (method, status, duration bucket,
  rate-limited count) — no paths, users or payloads. It is unauthenticated
  unless `METRICS_TOKEN` is set; do not expose it to the internet without it.
- Digest and retention sweeps run inside the API process. With several replicas,
  each replica would attempt the same sweep; the 20-hour digest floor prevents
  duplicate mail for a single account, but retention may run concurrently.
- The in-memory rate limiter is per-process. Behind multiple replicas it is
  weaker than the configured number suggests.
- The session cookie omits `secure` in development because development runs on
  plain HTTP; production builds set it. Serve production over HTTPS.
- Legal pages are implementation-accurate templates, not reviewed legal advice.

## Reporting

This build has no security contact configured. Add one before exposing it
publicly.
