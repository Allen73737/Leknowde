# End-to-end regression suite

The suite drives the real app through Chromium with Playwright. It covers the
interaction layer that unit tests cannot reach: confirmation dialogs, keyboard
navigation, focus restoration, deep links, unsaved-change guards, audit table
windowing and `?entry=` lookup across cursor pages.

## Requirements

1. The Go API is running on `http://localhost:8080`.
2. The Next app is running on `http://localhost:3001`.
3. A seeded account owns at least one indexed repository. A stored guardrail run
   makes the deep-link spec run; otherwise that one spec is skipped.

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
npm run test:e2e
```

Optional variables:

| Variable | Default | Purpose |
| --- | --- | --- |
| `LK_E2E_BASE_URL` | `http://localhost:3001` | Frontend origin |
| `LK_E2E_EMAIL` | none | Seeded account email |
| `LK_E2E_PASSWORD` | none | Seeded account password |
| `LK_E2E_REPO_ID` | none | Indexed repository UUID |

Without the three credentials the authenticated specs are skipped with a
message; the public mobile spec still runs.

The API applies a global per-IP request limit (`RATE_LIMIT_PER_MINUTE`,
default 240). Eleven browser specs exceed that inside one minute, so start the
local API with a higher value for a full run:

```powershell
$env:RATE_LIMIT_PER_MINUTE="3000"; .\bin\leknowde-server.exe
```

That raise applies to the test backend only; the shipped default stays 240.

The audit-windowing spec intercepts the browser-side audit request with 500
deterministic rows. That response is test data only; it never touches the
database or the product UI outside the test browser.

Traces and screenshots are written to `test-results/` on failure. Open a trace
with `npx playwright show-trace test-results/<name>/trace.zip`.
