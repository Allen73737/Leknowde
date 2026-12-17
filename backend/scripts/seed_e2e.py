#!/usr/bin/env python3
"""Seed a disposable account, demo repository and guardrail run for the
Playwright regression suite.

The script talks only to the public HTTP API so it works the same way locally
and in CI. It never reads or writes the database directly and needs no secrets
beyond the throwaway account it creates.

Usage:
    python seed_e2e.py --base http://localhost:8080/api/v1
    python seed_e2e.py --env-file "$GITHUB_ENV"
"""

from __future__ import annotations

import argparse
import io
import json
import sys
import time
import urllib.error
import urllib.request
import uuid
import zipfile
from typing import Any

DEFAULT_PASSWORD = "E2ePassword!2026"


def call(
    base: str,
    method: str,
    path: str,
    body: Any | None = None,
    token: str | None = None,
    timeout: float = 120.0,
) -> tuple[int, Any]:
    url = f"{base}{path}"
    data = None
    headers = {"Accept": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    if body is not None:
        data = json.dumps(body).encode("utf-8")
        headers["Content-Type"] = "application/json"
    request = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            raw = response.read()
            payload = json.loads(raw.decode("utf-8")) if raw else None
            return response.status, payload
    except urllib.error.HTTPError as error:
        raw = error.read()
        try:
            payload = json.loads(raw.decode("utf-8"))
        except Exception:
            payload = raw.decode("utf-8", errors="replace")
        return error.code, payload


def expect_ok(status: int, payload: Any, label: str, expected: tuple[int, ...] = (200, 201)) -> Any:
    if status not in expected:
        raise SystemExit(f"{label} failed with HTTP {status}: {payload}")
    return payload


def wait_for_api(base: str, attempts: int = 90) -> None:
    for attempt in range(attempts):
        try:
            status, payload = call(base, "GET", "/health", timeout=5.0)
            if status == 200 and isinstance(payload, dict) and payload.get("status") == "ok":
                return
        except Exception:
            pass
        if attempt == attempts - 1:
            raise SystemExit("API did not become healthy in time.")
        time.sleep(1.0)


def wait_for_job(base: str, job_id: str, token: str, label: str) -> None:
    job = None
    for _ in range(180):
        _, job = call(base, "GET", f"/jobs/{job_id}", token=token)
        if isinstance(job, dict) and job.get("status") in ("completed", "failed"):
            break
        time.sleep(0.5)
    if not isinstance(job, dict) or job.get("status") != "completed":
        raise SystemExit(f"{label} indexing did not complete: {job}")


def build_supply_archive() -> bytes:
    """Build a small in-memory zip with supported manifests and one risk case."""
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr(
            "supply/README.md",
            "# Seeded supply snapshot\n\nSmall synthetic archive for browser regression tests.\n",
        )
        archive.writestr(
            "supply/package-lock.json",
            json.dumps(
                {
                    "name": "seeded-supply",
                    "lockfileVersion": 3,
                    "packages": {
                        "": {"name": "seeded-supply"},
                        "node_modules/left-pad": {"version": "1.3.0", "license": "MIT"},
                        "node_modules/gpl-only": {"version": "2.0.0", "license": "GPL-3.0-only"},
                        "node_modules/unknown-pkg": {"version": "0.1.0"},
                    },
                },
                indent=2,
            ),
        )
        archive.writestr("supply/requirements.txt", "requests==2.31.0\nflask==3.0.0\n")
        archive.writestr(
            "supply/src/main.ts",
            "export function handle(input: string) {\n"
            '  const apiKey = "9fK2mQ7xL4pR8sT1vW6yZ3";\n'
            "  eval(input);\n"
            "  return apiKey.length;\n"
            "}\n",
        )
    return buffer.getvalue()


def upload_supply_archive(base: str, workspace_id: str, token: str) -> dict[str, Any]:
    boundary = "----lkseed" + uuid.uuid4().hex
    parts: list[bytes] = []
    for field, value in (("workspace_id", workspace_id), ("name", "Seeded Supply Snapshot")):
        parts.append(
            f"--{boundary}\r\nContent-Disposition: form-data; name=\"{field}\"\r\n\r\n{value}\r\n".encode("utf-8")
        )
    parts.append(
        (
            f"--{boundary}\r\n"
            'Content-Disposition: form-data; name="archive"; filename="seeded-supply.zip"\r\n'
            "Content-Type: application/zip\r\n\r\n"
        ).encode("utf-8")
    )
    parts.append(build_supply_archive())
    parts.append(f"\r\n--{boundary}--\r\n".encode("utf-8"))
    body = b"".join(parts)
    request = urllib.request.Request(
        f"{base}/repositories/archive",
        data=body,
        headers={
            "Accept": "application/json",
            "Authorization": f"Bearer {token}",
            "Content-Type": f"multipart/form-data; boundary={boundary}",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=120) as response:
            payload = json.loads(response.read().decode("utf-8"))
            return payload
    except urllib.error.HTTPError as error:
        raise SystemExit(f"upload supply archive failed with HTTP {error.code}: {error.read()!r}") from error


def create_policy_and_run(base: str, repo_id: str, token: str, name: str) -> str:
    policy_body = {
        "name": name,
        "description": "Seeded policy so guardrail specs have a stored run.",
        "config": {
            "fail_on": "none",
            "min_health": 0,
            "max_cycles": -1,
            "max_findings": {},
            "max_module_fanout": 0,
            "forbidden_dependencies": [],
            "require_doc_current": False,
            "min_bus_factor": 0,
            "ignore_paths": [],
            "license_allow": ["MIT"],
            "license_deny": ["GPL-*"],
        },
    }
    policy = expect_ok(
        *call(base, "POST", f"/repositories/{repo_id}/policies", policy_body, token=token),
        "create policy",
    )
    policy_id = policy["policy"]["id"]
    expect_ok(
        *call(base, "POST", f"/repositories/{repo_id}/policies/{policy_id}/run", {}, token=token),
        "run policy",
    )
    return policy_id


def seed(base: str, email: str, password: str, name: str) -> dict[str, str]:
    registered = expect_ok(
        *call(base, "POST", "/auth/register", {"email": email, "password": password, "name": name}),
        "register",
    )
    token = registered["token"]

    workspaces = expect_ok(*call(base, "GET", "/workspaces", token=token), "list workspaces")
    workspace_list = workspaces.get("workspaces") or []
    if workspace_list:
        workspace = workspace_list[0]
    else:
        created = expect_ok(
            *call(
                base,
                "POST",
                "/workspaces",
                {"name": "E2E Workspace", "description": "Seeded workspace for browser regression tests"},
                token=token,
            ),
            "create workspace",
        )
        workspace = created.get("workspace", created)
    workspace_id = workspace["id"]

    connected = expect_ok(
        *call(base, "POST", "/repositories/demo", {"workspace_id": workspace_id}, token=token),
        "connect demo repository",
    )
    repo = connected["repository"]
    repo_id = repo["id"]
    job_id = connected["job"]["id"]
    wait_for_job(base, job_id, token, "demo repository")

    # Create one stored guardrail run so the deep-link regression spec runs.
    create_policy_and_run(base, repo_id, token, "E2E guardrail policy")

    # A second snapshot with real lockfiles, licences and pattern findings so
    # the supply-chain depth spec can exercise manifest diagnostics and exports.
    uploaded = upload_supply_archive(base, workspace_id, token)
    supply_repo = uploaded["repository"]
    supply_repo_id = supply_repo["id"]
    wait_for_job(base, uploaded["job"]["id"], token, "supply snapshot")
    create_policy_and_run(base, supply_repo_id, token, "E2E supply policy")

    return {
        "LK_E2E_EMAIL": email,
        "LK_E2E_PASSWORD": password,
        "LK_E2E_REPO_ID": repo_id,
        "LK_E2E_SUPPLY_REPO_ID": supply_repo_id,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base", default="http://localhost:8080/api/v1", help="API base URL")
    parser.add_argument(
        "--email",
        default=f"e2e+{int(time.time())}@leknowde.test",
        help="Throwaway account email (default: unique timestamped address)",
    )
    parser.add_argument("--password", default=DEFAULT_PASSWORD, help="Throwaway account password")
    parser.add_argument("--name", default="E2E Tester", help="Display name")
    parser.add_argument("--env-file", default="", help="Append KEY=VALUE lines to this file")
    parser.add_argument("--no-wait", action="store_true", help="Skip waiting for /health")
    args = parser.parse_args()

    base = args.base.rstrip("/")
    if not args.no_wait:
        wait_for_api(base)
    values = seed(base, args.email, args.password, args.name)

    lines = [f"{key}={value}" for key, value in values.items()]
    if args.env_file:
        with open(args.env_file, "a", encoding="utf-8") as handle:
            handle.write("\n".join(lines) + "\n")
    for line in lines:
        print(line)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        sys.exit(130)
