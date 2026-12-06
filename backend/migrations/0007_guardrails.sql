-- 0007: durable architecture guardrails and their run history.
--
-- A policy is the same JSON document the `leknowde check` CLI reads, so a
-- team can define a gate in the interface and use the downloaded file in CI.
-- Runs store the complete deterministic result, including the commit it was
-- evaluated against, so a verdict can be reopened after the index moves on.
--
-- Tables are additive and portable: no SQLite-only types.

CREATE TABLE IF NOT EXISTS repository_policies (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL,
  repository_id TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  config TEXT NOT NULL,
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_policies_natural
  ON repository_policies (repository_id, name);

CREATE INDEX IF NOT EXISTS idx_policies_repo
  ON repository_policies (organization_id, repository_id, updated_at);

CREATE TABLE IF NOT EXISTS policy_runs (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL,
  repository_id TEXT NOT NULL,
  policy_id TEXT NOT NULL,
  branch TEXT NOT NULL,
  commit_sha TEXT NOT NULL DEFAULT '',
  verdict TEXT NOT NULL,
  passed INTEGER NOT NULL,
  health_score INTEGER NOT NULL DEFAULT 0,
  health_grade TEXT NOT NULL DEFAULT '',
  violations INTEGER NOT NULL DEFAULT 0,
  result TEXT NOT NULL,
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_policy_runs_policy
  ON policy_runs (organization_id, repository_id, policy_id, created_at);
