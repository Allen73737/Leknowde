-- 0005: account security, session inventory, audit integrity and health trend.
--
-- Every table and column is additive. Existing rows keep working: the audit
-- chain treats pre-0005 rows as legacy, snapshots without a stored score show
-- an unknown health value, and sessions issued before this migration remain
-- valid because their JWTs simply have no session id.

ALTER TABLE users ADD COLUMN totp_secret_enc TEXT;
ALTER TABLE users ADD COLUMN totp_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN totp_recovery_enc TEXT;

ALTER TABLE user_preferences ADD COLUMN density TEXT NOT NULL DEFAULT 'compact';
ALTER TABLE user_preferences ADD COLUMN notification_kinds TEXT NOT NULL DEFAULT '';

ALTER TABLE audit_logs ADD COLUMN prev_hash TEXT NOT NULL DEFAULT '';
ALTER TABLE audit_logs ADD COLUMN entry_hash TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS idx_audit_org_hash ON audit_logs (organization_id, created_at, id);

ALTER TABLE architecture_snapshots ADD COLUMN health_score INTEGER NOT NULL DEFAULT -1;
ALTER TABLE architecture_snapshots ADD COLUMN health_grade TEXT NOT NULL DEFAULT '';
ALTER TABLE architecture_snapshots ADD COLUMN finding_counts TEXT NOT NULL DEFAULT '{}';

CREATE TABLE IF NOT EXISTS user_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  ip TEXT NOT NULL DEFAULT '',
  user_agent TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_user_sessions_user ON user_sessions (user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_user_sessions_token ON user_sessions (token_hash);
