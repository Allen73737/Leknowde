-- 0006: durable code-explanation pins.
--
-- An explanation is derived from an indexed file. When the file is re-indexed
-- the derivation changes, so a review reference would vanish. A pin stores the
-- exact deterministic payload plus the content hash it was built from, letting
-- a reader reopen the same snapshot and see that the file has moved on.
--
-- The table is additive and portable: no SQLite-only types, and the natural
-- key keeps repeated pins of the same snapshot idempotent.

CREATE TABLE IF NOT EXISTS pinned_explanations (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL,
  repository_id TEXT NOT NULL,
  file_path TEXT NOT NULL,
  symbol TEXT NOT NULL DEFAULT '',
  content_sha TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL DEFAULT '',
  payload TEXT NOT NULL,
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_pinned_natural
  ON pinned_explanations (organization_id, repository_id, file_path, symbol, content_sha);

CREATE INDEX IF NOT EXISTS idx_pinned_repo
  ON pinned_explanations (organization_id, repository_id, created_at);
