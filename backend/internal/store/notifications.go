package store

import (
	"context"
	"strings"

	"github.com/leknowde/platform/backend/internal/models"
	"github.com/leknowde/platform/backend/internal/platform"
)

// NotificationKinds is the set of kinds the product actually emits. The
// settings UI renders exactly these, so the preference list cannot drift from
// the rows in the notifications table. These are outcome tones rather than
// feature names because that is what Notify stores.
var NotificationKinds = []string{"success", "error", "warning", "info"}

func validNotificationKind(kind string) bool {
	for _, k := range NotificationKinds {
		if k == kind {
			return true
		}
	}
	return false
}

// Notify inserts a notification unless the user has muted its kind. Delivery is
// best-effort: notifications never fail the operation that triggered them.
func (s *Store) Notify(ctx context.Context, userID, workspaceID, kind, title, body, link string) {
	prefs, err := s.GetPreferencesFull(ctx, userID)
	if err == nil && len(prefs.NotificationKinds) > 0 {
		allowed := false
		for _, k := range prefs.NotificationKinds {
			if k == kind {
				allowed = true
				break
			}
		}
		if !allowed {
			return
		}
	}
	_, _ = s.DB.ExecContext(ctx, `INSERT INTO notifications (id, user_id, workspace_id, kind, title, body, link, created_at) VALUES (?,?,?,?,?,?,?,?)`,
		NewID(), userID, workspaceID, kind, title, body, link, platform.Now())
}

// ListNotifications returns the user's notifications filtered by their muted
// kinds. An empty preference list means "all kinds".
func (s *Store) ListNotifications(ctx context.Context, userID string, limit int) ([]models.Notification, error) {
	prefs, err := s.GetPreferencesFull(ctx, userID)
	if err != nil {
		return nil, err
	}
	q := `SELECT id, kind, title, body, link, read, created_at FROM notifications WHERE user_id = ?`
	args := []any{userID}
	if len(prefs.NotificationKinds) > 0 {
		placeholders := make([]string, 0, len(prefs.NotificationKinds))
		for _, k := range prefs.NotificationKinds {
			if validNotificationKind(k) {
				placeholders = append(placeholders, "?")
				args = append(args, k)
			}
		}
		if len(placeholders) > 0 {
			q += ` AND kind IN (` + strings.Join(placeholders, ",") + `)`
		}
	}
	q += ` ORDER BY created_at DESC LIMIT ?`
	args = append(args, limit)
	rows, err := s.DB.QueryContext(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []models.Notification{}
	for rows.Next() {
		var n models.Notification
		var read int
		if err := rows.Scan(&n.ID, &n.Kind, &n.Title, &n.Body, &n.Link, &read, &n.CreatedAt); err != nil {
			return nil, err
		}
		n.Read = read == 1
		out = append(out, n)
	}
	return out, rows.Err()
}

// MarkNotificationsRead marks one notification (or all when id is empty) read
// or unread. Unread is a real state change, not a client-side illusion.
func (s *Store) MarkNotificationsRead(ctx context.Context, userID, id string, read bool) error {
	value := 0
	if read {
		value = 1
	}
	if id == "" {
		_, err := s.DB.ExecContext(ctx, `UPDATE notifications SET read = ? WHERE user_id = ?`, value, userID)
		return err
	}
	_, err := s.DB.ExecContext(ctx, `UPDATE notifications SET read = ? WHERE user_id = ? AND id = ?`, value, userID, id)
	return err
}
