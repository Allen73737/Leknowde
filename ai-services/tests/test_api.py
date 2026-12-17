"""HTTP contract tests for the intelligence service."""

from __future__ import annotations

from fastapi.testclient import TestClient

from app.core.config import get_settings
from app.main import app

client = TestClient(app)
TOKEN = get_settings().internal_token
HEADERS = {"X-Internal-Token": TOKEN}


def test_health() -> None:
    response = client.get("/v1/health")
    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "ok"
    assert body["parser"] in {"tree-sitter", "regex-fallback"}
    assert "embeddings" in body


def test_parse_requires_internal_token() -> None:
    response = client.post("/v1/parse", json={"files": []})
    assert response.status_code == 401


def test_parse_accepts_batch() -> None:
    response = client.post(
        "/v1/parse",
        headers=HEADERS,
        json={
            "files": [
                {
                    "path": "server/auth/refresh.ts",
                    "language": "TypeScript",
                    "content": "export function rotate(raw: string) { return raw; }\n",
                }
            ]
        },
    )
    assert response.status_code == 200
    body = response.json()
    assert body["parser"] in {"tree-sitter", "regex-fallback"}
    assert body["files"][0]["path"] == "server/auth/refresh.ts"
    assert any(s["name"] == "rotate" for s in body["files"][0]["symbols"])


def test_chat_without_evidence_is_explicitly_ungrounded() -> None:
    response = client.post(
        "/v1/chat",
        headers=HEADERS,
        json={"question": "How does refresh rotation work?", "evidence": []},
    )
    assert response.status_code == 200
    body = response.json()
    assert body["grounded"] is False
    assert body["confidence"] == "insufficient"
    assert body["evidence"] == []


def test_embed_is_deterministic() -> None:
    payload = {"texts": ["refresh token rotation", "database migration"]}
    first = client.post("/v1/embed", headers=HEADERS, json=payload)
    second = client.post("/v1/embed", headers=HEADERS, json=payload)
    assert first.status_code == 200
    assert first.json()["vectors"] == second.json()["vectors"]
    assert first.json()["dim"] == len(first.json()["vectors"][0])


def test_chat_applies_plan_and_personalization(monkeypatch) -> None:
    from app.api import routes
    from app.llm.gateway import LLMResult

    captured = {}

    async def fake_chat(system, messages, json_mode=False):
        captured["system"] = system
        captured["messages"] = messages
        return LLMResult(
            text=(
                '{"answer": "Refresh rotation is implemented in `src/auth/refresh.ts` by `rotateToken`, '
                'which validates the token and issues a new pair.\\n\\nConfidence: high (direct source evidence).", '
                '"confidence": "high", "uncertainty": "Only the indexed snapshot was read.", '
                '"cited_paths": ["src/auth/refresh.ts"], '
                '"followups": ["Which tests cover rotateToken?", "Where are refresh tokens stored?"]}'
            ),
            model="mock-model",
            provider="mock-provider",
            tokens_in=120,
            tokens_out=45,
        )

    monkeypatch.setattr(routes, "chat", fake_chat)
    response = client.post(
        "/v1/chat",
        headers=HEADERS,
        json={
            "question": "Where is refresh rotation implemented?",
            "repository": {
                "full_name": "acme/app",
                "branch": "main",
                "language": "TypeScript",
                "file_count": 10,
                "symbol_count": 20,
                "readme_path": "README.md",
                "manifest_files": ["package.json"],
                "top_level_entries": ["src/"],
                "description": "Example app",
            },
            "history": [
                {"role": "user", "content": "What does this repo do?"},
                {"role": "assistant", "content": "It handles auth."},
            ],
            "plan": {
                "intent": "code_location",
                "intent_label": "code location and usage",
                "answer_shape": "direct location first",
                "focus": ["refresh", "rotation"],
                "is_follow_up": False,
                "evidence_needs": ["declarations, call sites and usages"],
            },
            "personalization": {
                "user_name": "Ada",
                "detail": "thorough",
                "style": "mentor",
                "focus": "security",
            },
            "evidence": [
                {
                    "file_path": "src/auth/refresh.ts",
                    "start_line": 1,
                    "end_line": 12,
                    "symbol": "rotateToken",
                    "kind": "hybrid",
                    "reason": "ranked by RRF",
                    "snippet": "export function rotateToken(raw) { /* ... */ }",
                }
            ],
        },
    )
    assert response.status_code == 200
    body = response.json()
    assert body["grounded"] is True
    assert body["intent"] == "code_location"
    assert body["confidence"] == "high"
    assert body["followups"] == ["Which tests cover rotateToken?", "Where are refresh tokens stored?"]
    system = captured["system"]
    assert "Intent guidance" in system
    assert "Answer detail: thorough" in system
    assert "Communication style: mentor" in system
    assert "User name: Ada" in system
    assert "security" in system
    assert "README path: README.md" in system
    assert "Manifest files: package.json" in system
    assert "Top-level entries: src/" in system
    assert captured["messages"][0]["role"] == "user"
    assert "Where is refresh rotation implemented?" in captured["messages"][-1]["content"]


def test_chat_without_evidence_reports_intent() -> None:
    response = client.post(
        "/v1/chat",
        headers=HEADERS,
        json={
            "question": "What is this repository about?",
            "plan": {"intent": "repository_metadata"},
            "repository": {"full_name": "acme/app", "description": "Auth service"},
        },
    )
    assert response.status_code == 200
    body = response.json()
    assert body["grounded"] is False
    assert body["intent"] == "repository_metadata"
