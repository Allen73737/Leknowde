-- 0011: assistant personalisation and advisory record management.
--
-- assistant_preferences stores per-user answer-style preferences so the
-- assistant can adapt detail, tone and focus without changing repository data.
--
-- osv_advisory_history records every import, replace and delete of
-- operator-imported advisory records with an actor and timestamp. It is an
-- audit trail for the local advisory set, not a vulnerability feed.

CREATE TABLE IF NOT EXISTS assistant_preferences (
  user_id TEXT PRIMARY KEY,
  detail TEXT NOT NULL DEFAULT 'balanced',
  style TEXT NOT NULL DEFAULT 'technical',
  focus TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS osv_advisory_history (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL,
  action TEXT NOT NULL,
  advisory_count INTEGER NOT NULL DEFAULT 0,
  details TEXT NOT NULL DEFAULT '',
  actor_id TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_osv_advisory_history_org
  ON osv_advisory_history (organization_id, created_at);
