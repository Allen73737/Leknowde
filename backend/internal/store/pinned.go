package store

import (
	"context"
	"strings"

	"github.com/leknowde/platform/backend/internal/models"
	"github.com/leknowde/platform/backend/internal/platform"
)

// CreatePinnedExplanation stores one explanation snapshot. The natural key
// makes a repeated pin of the same file revision idempotent: the existing row
// is returned instead of a duplicate.
func (s *Store) CreatePinnedExplanation(ctx context.Context, pin models.PinnedExplanation) (models.PinnedExplanation, error) {
	if pin.ID == "" {
		pin.ID = NewID()
	}
	pin.CreatedAt = platform.Now()
	_, err := s.DB.ExecContext(ctx, `INSERT INTO pinned_explanations
		(id, organization_id, repository_id, file_path, symbol, content_sha, title, payload, created_by, created_at)
		VALUES (?,?,?,?,?,?,?,?,?,?)
		ON CONFLICT (organization_id, repository_id, file_path, symbol, content_sha) DO NOTHING`,
		pin.ID, pin.OrganizationID, pin.RepositoryID, pin.FilePath, pin.Symbol, pin.ContentSHA,
		pin.Title, pin.Payload, pin.CreatedBy, pin.CreatedAt)
	if err != nil {
		return pin, err
	}
	return s.pinnedExplanationByNatural(ctx, pin.OrganizationID, pin.RepositoryID, pin.FilePath, pin.Symbol, pin.ContentSHA)
}

func (s *Store) pinnedExplanationByNatural(ctx context.Context, orgID, repoID, filePath, symbol, sha string) (models.PinnedExplanation, error) {
	var pin models.PinnedExplanation
	err := s.DB.QueryRowContext(ctx, `SELECT id, organization_id, repository_id, file_path, symbol, content_sha, title, payload, created_by, created_at
		FROM pinned_explanations
		WHERE organization_id = ? AND repository_id = ? AND file_path = ? AND symbol = ? AND content_sha = ?`,
		orgID, repoID, filePath, symbol, sha).
		Scan(&pin.ID, &pin.OrganizationID, &pin.RepositoryID, &pin.FilePath, &pin.Symbol,
			&pin.ContentSHA, &pin.Title, &pin.Payload, &pin.CreatedBy, &pin.CreatedAt)
	if platform.IsNoRows(err) {
		return pin, ErrNotFound
	}
	return pin, err
}

// ListPinnedExplanations returns metadata only; payloads can be large and are
// fetched one at a time when a reader opens a snapshot.
func (s *Store) ListPinnedExplanations(ctx context.Context, orgID, repoID string, limit int) ([]models.PinnedExplanation, error) {
	if limit <= 0 || limit > 200 {
		limit = 100
	}
	rows, err := s.DB.QueryContext(ctx, `SELECT id, organization_id, repository_id, file_path, symbol, content_sha, title, created_by, created_at
		FROM pinned_explanations
		WHERE organization_id = ? AND repository_id = ?
		ORDER BY created_at DESC LIMIT ?`, orgID, repoID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []models.PinnedExplanation{}
	for rows.Next() {
		var pin models.PinnedExplanation
		if err := rows.Scan(&pin.ID, &pin.OrganizationID, &pin.RepositoryID, &pin.FilePath,
			&pin.Symbol, &pin.ContentSHA, &pin.Title, &pin.CreatedBy, &pin.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, pin)
	}
	return out, rows.Err()
}

func (s *Store) GetPinnedExplanation(ctx context.Context, orgID, repoID, pinID string) (models.PinnedExplanation, error) {
	var pin models.PinnedExplanation
	err := s.DB.QueryRowContext(ctx, `SELECT id, organization_id, repository_id, file_path, symbol, content_sha, title, payload, created_by, created_at
		FROM pinned_explanations
		WHERE organization_id = ? AND repository_id = ? AND id = ?`, orgID, repoID, pinID).
		Scan(&pin.ID, &pin.OrganizationID, &pin.RepositoryID, &pin.FilePath, &pin.Symbol,
			&pin.ContentSHA, &pin.Title, &pin.Payload, &pin.CreatedBy, &pin.CreatedAt)
	if platform.IsNoRows(err) {
		return pin, ErrNotFound
	}
	return pin, err
}

func (s *Store) DeletePinnedExplanation(ctx context.Context, orgID, repoID, pinID string) error {
	result, err := s.DB.ExecContext(ctx, `DELETE FROM pinned_explanations WHERE organization_id = ? AND repository_id = ? AND id = ?`,
		orgID, repoID, pinID)
	if err != nil {
		return err
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if affected == 0 {
		return ErrNotFound
	}
	return nil
}

// PinTitle is the human label stored with a snapshot: the path plus the
// symbol when one was selected.
func PinTitle(path, symbol string) string {
	if strings.TrimSpace(symbol) == "" {
		return path
	}
	return path + " · " + symbol
}
