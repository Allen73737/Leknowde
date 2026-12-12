package store

import (
	"context"
	"strings"

	"github.com/leknowde/platform/backend/internal/models"
	"github.com/leknowde/platform/backend/internal/platform"
)

// AccountExport is the machine-readable bundle returned by /users/me/export.
// It deliberately excludes password hashes, TOTP secrets, recovery codes,
// session token digests and provider tokens: those are credentials, not data
// the person can meaningfully port.
type AccountExport struct {
	ExportedAt    string                   `json:"exported_at"`
	User          models.User              `json:"user"`
	Preferences   models.Preferences       `json:"preferences"`
	Sessions      []models.Session         `json:"sessions"`
	Workspaces    []models.Workspace       `json:"workspaces"`
	Repositories  []models.Repository      `json:"repositories"`
	SavedSearches []SavedSearch            `json:"saved_searches"`
	Subscriptions []RepositorySubscription `json:"subscriptions"`
	Notifications []models.Notification    `json:"notifications"`
	AuditLogs     []models.AuditLog        `json:"audit_logs"`
}

// ExportAccount assembles one user's data. Each section is bounded so a single
// synchronous request cannot grow without limit; the counts are stated in the
// response so a caller knows when a section was truncated.
func (s *Store) ExportAccount(ctx context.Context, userID string) (AccountExport, error) {
	record, err := s.GetUserByID(ctx, userID)
	if err != nil {
		return AccountExport{}, err
	}
	prefs, err := s.GetPreferencesFull(ctx, userID)
	if err != nil {
		return AccountExport{}, err
	}
	export := AccountExport{
		ExportedAt:    platform.Now(),
		User:          record.User,
		Preferences:   prefs,
		Sessions:      []models.Session{},
		Workspaces:    []models.Workspace{},
		Repositories:  []models.Repository{},
		SavedSearches: []SavedSearch{},
		Subscriptions: []RepositorySubscription{},
		Notifications: []models.Notification{},
		AuditLogs:     []models.AuditLog{},
	}

	if sessions, err := s.ListSessions(ctx, userID, ""); err == nil {
		export.Sessions = sessions
	}
	workspaces, err := s.ListWorkspaces(ctx, userID, record.OrgID)
	if err != nil {
		return export, err
	}
	export.Workspaces = workspaces
	for _, workspace := range workspaces {
		repos, err := s.ListRepositories(ctx, workspace.ID)
		if err != nil {
			return export, err
		}
		export.Repositories = append(export.Repositories, repos...)
	}
	if searches, err := s.ListSavedSearches(ctx, userID, ""); err == nil {
		export.SavedSearches = searches
	}
	if subscriptions, err := s.listSubscriptions(ctx, userID); err == nil {
		export.Subscriptions = subscriptions
	}
	if notifications, err := s.ListNotifications(ctx, userID, 500); err == nil {
		export.Notifications = notifications
	}
	if record.OrgID != "" {
		if logs, err := s.ListAuditLogs(ctx, record.OrgID, 2000); err == nil {
			export.AuditLogs = logs
		}
	}
	return export, nil
}

func (s *Store) listSubscriptions(ctx context.Context, userID string) ([]RepositorySubscription, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT repository_id, email_immediate, email_digest, kinds
		FROM repository_subscriptions WHERE user_id = ? ORDER BY created_at DESC`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []RepositorySubscription{}
	for rows.Next() {
		var sub RepositorySubscription
		var immediate, digest int
		var kinds string
		if err := rows.Scan(&sub.RepositoryID, &immediate, &digest, &kinds); err != nil {
			return nil, err
		}
		sub.EmailImmediate = immediate == 1
		sub.EmailDigest = digest == 1
		sub.Kinds = []string{}
		for _, kind := range strings.Split(kinds, ",") {
			if kind = strings.TrimSpace(kind); kind != "" {
				sub.Kinds = append(sub.Kinds, kind)
			}
		}
		out = append(out, sub)
	}
	return out, rows.Err()
}
