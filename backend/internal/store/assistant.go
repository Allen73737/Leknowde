package store

import (
	"context"
	"strings"

	"github.com/leknowde/platform/backend/internal/models"
	"github.com/leknowde/platform/backend/internal/platform"
)

// AssistantPreferences returns the user's saved assistant style. Defaults are
// returned for users who have never saved preferences so callers never see
// zero-value enums.
func (s *Store) GetAssistantPreferences(ctx context.Context, userID string) (models.AssistantPreferences, error) {
	p := models.AssistantPreferences{Detail: "balanced", Style: "technical"}
	err := s.DB.QueryRowContext(ctx, `SELECT detail, style, focus, updated_at FROM assistant_preferences WHERE user_id = ?`, userID).
		Scan(&p.Detail, &p.Style, &p.Focus, &p.UpdatedAt)
	if platform.IsNoRows(err) {
		return p, nil
	}
	if err != nil {
		return p, err
	}
	p.Detail = normalizeAssistantDetail(p.Detail)
	p.Style = normalizeAssistantStyle(p.Style)
	p.Focus = strings.TrimSpace(p.Focus)
	return p, nil
}

// SetAssistantPreferences validates and upserts the user's assistant style.
func (s *Store) SetAssistantPreferences(ctx context.Context, userID string, p models.AssistantPreferences) (models.AssistantPreferences, error) {
	p.Detail = normalizeAssistantDetail(p.Detail)
	p.Style = normalizeAssistantStyle(p.Style)
	p.Focus = strings.TrimSpace(p.Focus)
	if len(p.Focus) > 400 {
		p.Focus = p.Focus[:400]
	}
	p.UpdatedAt = platform.Now()
	_, err := s.DB.ExecContext(ctx, `INSERT INTO assistant_preferences (user_id, detail, style, focus, updated_at)
		VALUES (?,?,?,?,?)
		ON CONFLICT (user_id) DO UPDATE SET detail = excluded.detail, style = excluded.style,
			focus = excluded.focus, updated_at = excluded.updated_at`,
		userID, p.Detail, p.Style, p.Focus, p.UpdatedAt)
	return p, err
}

func normalizeAssistantDetail(value string) string {
	switch strings.ToLower(strings.TrimSpace(value)) {
	case "concise", "brief":
		return "concise"
	case "thorough", "detailed", "deep":
		return "thorough"
	default:
		return "balanced"
	}
}

func normalizeAssistantStyle(value string) string {
	switch strings.ToLower(strings.TrimSpace(value)) {
	case "mentor", "beginner", "plain", "plain-spoken", "plain spoken", "plain-language", "plain language":
		return "mentor"
	case "executive", "summary":
		return "executive"
	default:
		return "technical"
	}
}

// AdvisoryHistoryEntry records one import, replace or delete operation on the
// organization's locally imported advisory set.
type AdvisoryHistoryEntry struct {
	ID            string `json:"id"`
	Action        string `json:"action"`
	AdvisoryCount int    `json:"advisory_count"`
	Details       string `json:"details"`
	ActorID       string `json:"actor_id,omitempty"`
	CreatedAt     string `json:"created_at"`
}

func (s *Store) recordAdvisoryHistory(ctx context.Context, orgID, actorID, action string, count int, details string) error {
	_, err := s.DB.ExecContext(ctx, `INSERT INTO osv_advisory_history
		(id, organization_id, action, advisory_count, details, actor_id, created_at)
		VALUES (?,?,?,?,?,?,?)`,
		NewID(), orgID, action, count, details, actorID, platform.Now())
	return err
}

// ListAdvisoryHistory returns recent advisory-set operations, newest first.
func (s *Store) ListAdvisoryHistory(ctx context.Context, orgID string, limit int) ([]AdvisoryHistoryEntry, error) {
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	rows, err := s.DB.QueryContext(ctx, `SELECT id, action, advisory_count, details, actor_id, created_at
		FROM osv_advisory_history WHERE organization_id = ? ORDER BY created_at DESC, id DESC LIMIT ?`, orgID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []AdvisoryHistoryEntry{}
	for rows.Next() {
		var entry AdvisoryHistoryEntry
		if err := rows.Scan(&entry.ID, &entry.Action, &entry.AdvisoryCount, &entry.Details, &entry.ActorID, &entry.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, entry)
	}
	return out, rows.Err()
}

// DeleteOSVAdvisory removes one imported advisory record by row id or
// advisory_id and records the deletion in advisory history.
func (s *Store) DeleteOSVAdvisory(ctx context.Context, orgID, actorID, identifier string) (models.OSVAdvisory, error) {
	identifier = strings.TrimSpace(identifier)
	if identifier == "" {
		return models.OSVAdvisory{}, ErrNotFound
	}
	var deleted models.OSVAdvisory
	err := s.DB.QueryRowContext(ctx, `SELECT id, advisory_id, ecosystem, package_name, summary, severity, affected_versions, fixed_version, source, imported_by, imported_at
		FROM osv_advisories WHERE organization_id = ? AND (id = ? OR advisory_id = ?) ORDER BY imported_at DESC LIMIT 1`,
		orgID, identifier, identifier).
		Scan(&deleted.ID, &deleted.AdvisoryID, &deleted.Ecosystem, &deleted.PackageName, &deleted.Summary, &deleted.Severity,
			&deleted.AffectedVersions, &deleted.FixedVersion, &deleted.Source, &deleted.ImportedBy, &deleted.ImportedAt)
	if platform.IsNoRows(err) {
		return deleted, ErrNotFound
	}
	if err != nil {
		return deleted, err
	}
	res, err := s.DB.ExecContext(ctx, `DELETE FROM osv_advisories WHERE organization_id = ? AND id = ?`, orgID, deleted.ID)
	if err != nil {
		return deleted, err
	}
	affected, _ := res.RowsAffected()
	if affected == 0 {
		return deleted, ErrNotFound
	}
	// History is best-effort here: the delete has already committed, and the
	// caller reports the removal.
	_ = s.recordAdvisoryHistory(ctx, orgID, actorID, "delete", 1,
		deleted.AdvisoryID+"|"+deleted.Ecosystem+"|"+deleted.PackageName)
	return deleted, nil
}

// ReplaceOSVAdvisories replaces the organization's complete imported advisory
// set with the supplied records inside one transaction and records the change
// in history. The supplied records must already be validated by the caller.
func (s *Store) ReplaceOSVAdvisories(ctx context.Context, orgID, userID string, list []models.OSVAdvisory) (int, error) {
	if orgID == "" {
		return 0, ErrNotFound
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, `DELETE FROM osv_advisories WHERE organization_id = ?`, orgID); err != nil {
		return 0, err
	}
	count, err := importOSVAdvisoriesTx(ctx, tx, orgID, userID, list)
	if err != nil {
		return 0, err
	}
	now := platform.Now()
	if _, err := tx.ExecContext(ctx, `INSERT INTO osv_advisory_history
		(id, organization_id, action, advisory_count, details, actor_id, created_at)
		VALUES (?,?,?,?,?,?,?)`,
		NewID(), orgID, "replace", count, "replaced complete advisory set", userID, now); err != nil {
		return 0, err
	}
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	return count, nil
}
