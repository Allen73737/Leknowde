-- 0008: saved searches, per-repository email subscriptions, signed webhooks
-- and the step-up re-authentication timestamp.
--
-- All statements are additive. Rows created before this migration simply have
-- an empty last_auth_at, which the step-up check treats as "not recent", so an
-- older session can still browse but must confirm its password before a
-- destructive action.

ALTER TABLE user_sessions ADD COLUMN last_auth_at TEXT NOT NULL DEFAULT '';
ALTER TABLE user_preferences ADD COLUMN last_digest_at TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS saved_searches (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  repository_id TEXT,
  name TEXT NOT NULL,
  query TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_saved_searches_user ON saved_searches (user_id, workspace_id, created_at);

CREATE TABLE IF NOT EXISTS repository_subscriptions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  repository_id TEXT NOT NULL,
  email_immediate INTEGER NOT NULL DEFAULT 0,
  email_digest INTEGER NOT NULL DEFAULT 0,
  kinds TEXT NOT NULL DEFAULT 'success,error,warning',
  created_at TEXT NOT NULL,
  UNIQUE (user_id, repository_id)
);
CREATE INDEX IF NOT EXISTS idx_repository_subscriptions_repo ON repository_subscriptions (repository_id);

CREATE TABLE IF NOT EXISTS repository_webhooks (
  repository_id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  secret_enc TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_delivery_at TEXT NOT NULL DEFAULT '',
  last_delivery_status TEXT NOT NULL DEFAULT '',
  last_delivery_note TEXT NOT NULL DEFAULT ''
);

-- Audit retention anchors. Pruning deletes entries older than the cutoff and
-- records the oldest retained row, whose prev_hash then refers to a deleted row.
-- The verifier treats that one row as an anchor instead of a break.
CREATE TABLE IF NOT EXISTS audit_retention (
  organization_id TEXT PRIMARY KEY,
  anchor_id TEXT NOT NULL,
  anchor_at TEXT NOT NULL,
  pruned INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
