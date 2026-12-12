package store

import (
	"context"
	"strings"

	"github.com/leknowde/platform/backend/internal/models"
	"github.com/leknowde/platform/backend/internal/platform"
)

// SubscriptionKinds is the set a repository subscription may name. It mirrors
// the notification kinds the product emits, so a preference cannot ask for a
// category that never arrives.
var SubscriptionKinds = []string{"success", "error", "warning", "info"}

func cleanSubscriptionKinds(kinds []string) []string {
	seen := map[string]bool{}
	out := make([]string, 0, len(kinds))
	for _, kind := range kinds {
		kind = strings.TrimSpace(kind)
		if kind == "" || seen[kind] {
			continue
		}
		for _, allowed := range SubscriptionKinds {
			if kind == allowed {
				seen[kind] = true
				out = append(out, kind)
				break
			}
		}
	}
	return out
}

// RepositorySubscription is one user's email preference for one repository.
type RepositorySubscription struct {
	RepositoryID   string   `json:"repository_id"`
	EmailImmediate bool     `json:"email_immediate"`
	EmailDigest    bool     `json:"email_digest"`
	Kinds          []string `json:"kinds"`
}

func (s *Store) GetSubscription(ctx context.Context, userID, repoID string) (RepositorySubscription, error) {
	sub := RepositorySubscription{RepositoryID: repoID, Kinds: []string{}}
	var immediate, digest int
	var kinds string
	err := s.DB.QueryRowContext(ctx, `SELECT email_immediate, email_digest, kinds FROM repository_subscriptions
		WHERE user_id = ? AND repository_id = ?`, userID, repoID).Scan(&immediate, &digest, &kinds)
	if platform.IsNoRows(err) {
		return sub, nil
	}
	if err != nil {
		return sub, err
	}
	sub.EmailImmediate = immediate == 1
	sub.EmailDigest = digest == 1
	for _, kind := range strings.Split(kinds, ",") {
		if kind = strings.TrimSpace(kind); kind != "" {
			sub.Kinds = append(sub.Kinds, kind)
		}
	}
	return sub, nil
}

func (s *Store) SetSubscription(ctx context.Context, userID, repoID string, immediate, digest bool, kinds []string) error {
	clean := cleanSubscriptionKinds(kinds)
	if len(clean) == 0 {
		clean = []string{"success", "error", "warning"}
	}
	toInt := func(v bool) int {
		if v {
			return 1
		}
		return 0
	}
	_, err := s.DB.ExecContext(ctx, `INSERT INTO repository_subscriptions
		(id, user_id, repository_id, email_immediate, email_digest, kinds, created_at)
		VALUES (?,?,?,?,?,?,?)
		ON CONFLICT (user_id, repository_id) DO UPDATE SET
			email_immediate = excluded.email_immediate,
			email_digest = excluded.email_digest,
			kinds = excluded.kinds`,
		NewID(), userID, repoID, toInt(immediate), toInt(digest), strings.Join(clean, ","), platform.Now())
	return err
}

// DeleteSubscription removes an email preference, which is how a user unsubscribes.
func (s *Store) DeleteSubscription(ctx context.Context, userID, repoID string) error {
	_, err := s.DB.ExecContext(ctx, `DELETE FROM repository_subscriptions WHERE user_id = ? AND repository_id = ?`, userID, repoID)
	return err
}

// Subscriber is the minimum needed to address one email.
type Subscriber struct {
	UserID string
	Email  string
	Name   string
}

// RepositoryEmailSubscribers returns users who asked for immediate mail about
// one repository and have not muted this notification kind. The global
// preference remains authoritative: a muted kind is never emailed.
func (s *Store) RepositoryEmailSubscribers(ctx context.Context, repoID, kind string) ([]Subscriber, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT u.id, u.email, u.name, rs.kinds,
		COALESCE((SELECT p.notification_kinds FROM user_preferences p WHERE p.user_id = u.id), '')
		FROM repository_subscriptions rs JOIN users u ON u.id = rs.user_id
		WHERE rs.repository_id = ? AND rs.email_immediate = 1 AND u.deleted_at IS NULL`, repoID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Subscriber{}
	for rows.Next() {
		var sub Subscriber
		var kinds, muted string
		if err := rows.Scan(&sub.UserID, &sub.Email, &sub.Name, &kinds, &muted); err != nil {
			return nil, err
		}
		if strings.TrimSpace(sub.Email) == "" || !containsKind(kinds, kind) {
			continue
		}
		// An empty global preference list means "all kinds"; otherwise the
		// account-level mute wins over the repository subscription.
		if strings.TrimSpace(muted) != "" && !containsKind(muted, kind) {
			continue
		}
		out = append(out, sub)
	}
	return out, rows.Err()
}

func containsKind(csv, kind string) bool {
	for _, part := range strings.Split(csv, ",") {
		if strings.TrimSpace(part) == kind {
			return true
		}
	}
	return false
}

// DigestUser is one account with unread notifications due for a digest email.
type DigestUser struct {
	UserID string
	Email  string
	Name   string
}

// DigestCandidates lists users who have at least one repository on a digest
// schedule, have unread notifications from the window, and have not received a
// digest in the last 20 hours. The 20-hour floor keeps an hourly loop from
// mailing twice a day by accident.
func (s *Store) DigestCandidates(ctx context.Context, since, lastSentBefore string) ([]DigestUser, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT u.id, u.email, u.name
		FROM users u
		WHERE u.deleted_at IS NULL
		  AND EXISTS (SELECT 1 FROM repository_subscriptions rs WHERE rs.user_id = u.id AND rs.email_digest = 1)
		  AND EXISTS (SELECT 1 FROM notifications n WHERE n.user_id = u.id AND n.read = 0 AND n.created_at >= ?)
		  AND COALESCE((SELECT p.last_digest_at FROM user_preferences p WHERE p.user_id = u.id), '') < ?
		ORDER BY u.created_at ASC LIMIT 200`, since, lastSentBefore)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []DigestUser{}
	for rows.Next() {
		var user DigestUser
		if err := rows.Scan(&user.UserID, &user.Email, &user.Name); err != nil {
			return nil, err
		}
		out = append(out, user)
	}
	return out, rows.Err()
}

// UnreadNotificationsSince returns the messages a digest should mention. It
// honours the account-level mute list, so a kind the person quieted never
// arrives by email either.
func (s *Store) UnreadNotificationsSince(ctx context.Context, userID, since string) ([]models.Notification, error) {
	prefs, err := s.GetPreferencesFull(ctx, userID)
	if err != nil {
		return nil, err
	}
	q := `SELECT id, kind, title, body, link, read, created_at
		FROM notifications WHERE user_id = ? AND read = 0 AND created_at >= ?`
	args := []any{userID, since}
	if len(prefs.NotificationKinds) > 0 {
		placeholders := make([]string, 0, len(prefs.NotificationKinds))
		for _, kind := range prefs.NotificationKinds {
			if validNotificationKind(kind) {
				placeholders = append(placeholders, "?")
				args = append(args, kind)
			}
		}
		if len(placeholders) > 0 {
			q += ` AND kind IN (` + strings.Join(placeholders, ",") + `)`
		}
	}
	q += ` ORDER BY created_at DESC LIMIT 100`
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

func (s *Store) MarkDigestSent(ctx context.Context, userID, at string) error {
	_, err := s.DB.ExecContext(ctx, `INSERT INTO user_preferences (user_id, theme, default_workspace_id, updated_at, last_digest_at)
		VALUES (?, 'dark', '', ?, ?)
		ON CONFLICT (user_id) DO UPDATE SET last_digest_at = excluded.last_digest_at`,
		userID, platform.Now(), at)
	return err
}

// PruneNotifications deletes read notifications older than the cutoff. Unread
// rows are kept so a digest cannot silently lose a message.
func (s *Store) PruneNotifications(ctx context.Context, before string) (int64, error) {
	res, err := s.DB.ExecContext(ctx, `DELETE FROM notifications WHERE read = 1 AND created_at < ?`, before)
	if err != nil {
		return 0, err
	}
	return res.RowsAffected()
}
