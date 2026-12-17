# End-to-end regression suite

The suite drives the real app through Chromium with Playwright. It covers the
interaction layer that unit tests cannot reach: confirmation dialogs, keyboard
navigation, focus restoration, deep links, unsaved-change guards, audit table
windowing and `?entry=` lookup across cursor pages, plus assistant
personalisation/limits, supply-chain manifest diagnostics, SARIF/CI JSON and
PDF downloads, advisory management and narrow-viewport layout checks.

## Requirements

1. The Go API is running on `http://localhost:8080`.
2. The Next app is running on `http://localhost:3001`.
3. A seeded account owns at least one indexed repository (the demo repository
   is enough for the interaction specs). Setting `LK_E2E_SUPPLY_REPO_ID` to an
   indexed archive repository with supported manifests enables the supply-chain
   depth specs; otherwise those specs skip.

`backend/scripts/seed_e2e.py` creates a disposable account, connects the demo
repository, creates a guardrail run, uploads a small archive snapshot with
lockfiles and writes the environment variables for you:

```bash
python backend/scripts/seed_e2e.py --base http://localhost:8080/api/v1
```

It prints `LK_E2E_EMAIL`, `LK_E2E_PASSWORD`, `LK_E2E_REPO_ID` and
`LK_E2E_SUPPLY_REPO_ID`; pass `--env-file` to append them to a shell/GitHub
Actions environment file. The CI `e2e` job runs this flow automatically.

Install the Chromium build once:

```bash
npm run test:e2e:install
```

## Run

```bash
# PowerShell
$env:LK_E2E_EMAIL="you@example.com"
$env:LK_E2E_PASSWORD="..."
$env:LK_E2E_REPO_ID="00000000-0000-0000-0000-000000000000"
$env:LK_E2E_SUPPLY_REPO_ID="00000000-0000-0000-0000-000000000000" # optional
npm run test:e2e
```

Optional variables:

| Variable | Default | Purpose |
| --- | --- | --- |
| `LK_E2E_BASE_URL` | `http://localhost:3001` | Frontend origin |
| `LK_E2E_EMAIL` | none | Seeded account email |
| `LK_E2E_PASSWORD` | none | Seeded account password |
| `LK_E2E_REPO_ID` | none | Indexed repository UUID |
| `LK_E2E_SUPPLY_REPO_ID` | none | Indexed archive repository with supported lockfiles |

Without the three core credentials the authenticated specs are skipped with a
message; the public mobile spec still runs.

The API budgets requests per signed-in session and per client IP for anonymous
traffic, so a full suite run fits inside the default
`RATE_LIMIT_PER_MINUTE` of 240. If you lower that value below the roughly 60
requests a single spec makes, raise it for the run.

The audit-windowing spec intercepts the browser-side audit request with 500
deterministic rows. That response is test data only; it never touches the
database or the product UI outside the test browser.

Traces and screenshots are written to `test-results/` on failure. Open a trace
with `npx playwright show-trace test-results/<name>/trace.zip`.
