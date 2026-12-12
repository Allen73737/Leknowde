package store

import (
	"context"
	"database/sql"
	"strings"

	"github.com/leknowde/platform/backend/internal/platform"
)

// SavedSearch is one named query scoped to a workspace and, optionally, a
// repository. Queries are stored verbatim; running one is a normal search call.
type SavedSearch struct {
	ID           string `json:"id"`
	WorkspaceID  string `json:"workspace_id"`
	RepositoryID string `json:"repository_id"`
	Name         string `json:"name"`
	Query        string `json:"query"`
	CreatedAt    string `json:"created_at"`
}

func (s *Store) ListSavedSearches(ctx context.Context, userID, workspaceID string) ([]SavedSearch, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT id, workspace_id, COALESCE(repository_id,''), name, query, created_at
		FROM saved_searches WHERE user_id = ? AND (? = '' OR workspace_id = ?) ORDER BY created_at DESC LIMIT 100`,
		userID, workspaceID, workspaceID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []SavedSearch{}
	for rows.Next() {
		var item SavedSearch
		if err := rows.Scan(&item.ID, &item.WorkspaceID, &item.RepositoryID, &item.Name, &item.Query, &item.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, item)
	}
	return out, rows.Err()
}

func (s *Store) CreateSavedSearch(ctx context.Context, userID, workspaceID, repositoryID, name, query string) (SavedSearch, error) {
	item := SavedSearch{
		ID: NewID(), WorkspaceID: workspaceID, RepositoryID: repositoryID,
		Name: strings.TrimSpace(name), Query: strings.TrimSpace(query), CreatedAt: platform.Now(),
	}
	var repo sql.NullString
	if item.RepositoryID != "" {
		repo = sql.NullString{String: item.RepositoryID, Valid: true}
	}
	_, err := s.DB.ExecContext(ctx, `INSERT INTO saved_searches (id, user_id, workspace_id, repository_id, name, query, created_at)
		VALUES (?,?,?,?,?,?,?)`, item.ID, userID, item.WorkspaceID, repo, item.Name, item.Query, item.CreatedAt)
	return item, err
}

func (s *Store) DeleteSavedSearch(ctx context.Context, userID, id string) error {
	res, err := s.DB.ExecContext(ctx, `DELETE FROM saved_searches WHERE id = ? AND user_id = ?`, id, userID)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}
