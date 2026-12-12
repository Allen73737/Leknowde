package store

import (
	"context"
	"database/sql"

	"github.com/leknowde/platform/backend/internal/models"
	"github.com/leknowde/platform/backend/internal/platform"
)

// CreateSession records an issued login token. Only the SHA-256 digest of the
// token is stored, so the table cannot be used to replay a credential.
func (s *Store) CreateSession(ctx context.Context, userID, ip, ua string) (string, error) {
	id := NewID()
	now := platform.Now()
	// Keep the user-agent column bounded; some clients send very long strings.
	if len(ua) > 400 {
		ua = ua[:400]
	}
	if len(ip) > 64 {
		ip = ip[:64]
	}
	_, err := s.DB.ExecContext(ctx,
		`INSERT INTO user_sessions (id, user_id, token_hash, ip, user_agent, created_at, last_seen_at, last_auth_at)
		 VALUES (?,?,?,?,?,?,?,?)`, id, userID, "", ip, ua, now, now, now)
	return id, err
}

// MarkSessionAuthenticated records that the person behind this session just
// proved the password again, which unlocks destructive actions for a short
// window without asking on every click.
func (s *Store) MarkSessionAuthenticated(ctx context.Context, sessionID string) {
	if sessionID == "" {
		return
	}
	_, _ = s.DB.ExecContext(ctx, `UPDATE user_sessions SET last_auth_at = ? WHERE id = ? AND revoked_at IS NULL`,
		platform.Now(), sessionID)
}

// SessionAuthenticatedWithin reports whether the session performed a step-up
// inside the window. Sessions issued before the column existed have an empty
// value and therefore do not pass until the person confirms once.
func (s *Store) SessionAuthenticatedWithin(ctx context.Context, sessionID, since string) bool {
	if sessionID == "" {
		return false
	}
	var last string
	err := s.DB.QueryRowContext(ctx, `SELECT COALESCE(last_auth_at,'') FROM user_sessions WHERE id = ? AND revoked_at IS NULL`, sessionID).Scan(&last)
	if err != nil || last == "" {
		return false
	}
	return last >= since
}

// SetSessionToken records the digest of the issued token. The raw token is
// never persisted.
func (s *Store) SetSessionToken(ctx context.Context, sessionID, tokenHash string) error {
	_, err := s.DB.ExecContext(ctx, `UPDATE user_sessions SET token_hash = ? WHERE id = ?`, tokenHash, sessionID)
	return err
}

// SessionActive reports whether a session id is still valid. Sessions created
// before this table existed are not tracked and therefore have no id.
func (s *Store) SessionActive(ctx context.Context, sessionID string) bool {
	if sessionID == "" {
		return true
	}
	var revoked sql.NullString
	err := s.DB.QueryRowContext(ctx, `SELECT revoked_at FROM user_sessions WHERE id = ?`, sessionID).Scan(&revoked)
	if platform.IsNoRows(err) {
		// Unknown ids are rejected: a signed token whose session row was
		// deleted must not stay usable.
		return false
	}
	if err != nil {
		return false
	}
	return !revoked.Valid || revoked.String == ""
}

func (s *Store) TouchSession(ctx context.Context, sessionID string) {
	if sessionID == "" {
		return
	}
	_, _ = s.DB.ExecContext(ctx, `UPDATE user_sessions SET last_seen_at = ? WHERE id = ? AND revoked_at IS NULL`,
		platform.Now(), sessionID)
}

func (s *Store) ListSessions(ctx context.Context, userID, currentID string) ([]models.Session, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT id, COALESCE(ip,''), COALESCE(user_agent,''), created_at, last_seen_at
		FROM user_sessions WHERE user_id = ? AND revoked_at IS NULL ORDER BY last_seen_at DESC LIMIT 50`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []models.Session{}
	for rows.Next() {
		var sess models.Session
		if err := rows.Scan(&sess.ID, &sess.IP, &sess.UserAgent, &sess.CreatedAt, &sess.LastSeenAt); err != nil {
			return nil, err
		}
		sess.Current = sess.ID == currentID
		out = append(out, sess)
	}
	return out, rows.Err()
}

// RevokeSession revokes one session, or every other session when id is empty.
func (s *Store) RevokeSession(ctx context.Context, userID, id, currentID string) error {
	now := platform.Now()
	if id == "" {
		_, err := s.DB.ExecContext(ctx, `UPDATE user_sessions SET revoked_at = ? WHERE user_id = ? AND id <> ? AND revoked_at IS NULL`,
			now, userID, currentID)
		return err
	}
	_, err := s.DB.ExecContext(ctx, `UPDATE user_sessions SET revoked_at = ? WHERE user_id = ? AND id = ? AND revoked_at IS NULL`,
		now, userID, id)
	return err
}

// RevokeAllSessions is used when a password is reset or TOTP is enabled: every
// existing token must be re-established.
func (s *Store) RevokeAllSessions(ctx context.Context, userID string) {
	_, _ = s.DB.ExecContext(ctx, `UPDATE user_sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL`,
		platform.Now(), userID)
}

// CountSessions reports how many live sessions a user has.
func (s *Store) CountSessions(ctx context.Context, userID string) (int, error) {
	var n int
	err := s.DB.QueryRowContext(ctx, `SELECT COUNT(1) FROM user_sessions WHERE user_id = ? AND revoked_at IS NULL`, userID).Scan(&n)
	return n, err
}
