package store

import (
	"context"

	"github.com/leknowde/platform/backend/internal/models"
	"github.com/leknowde/platform/backend/internal/platform"
)

// RepositoryWebhook is the signing configuration for one repository. The secret
// is stored encrypted; it is returned to the UI only when it is created or
// rotated.
type RepositoryWebhook struct {
	RepositoryID       string `json:"repository_id"`
	Provider           string `json:"provider"`
	CreatedAt          string `json:"created_at"`
	LastDeliveryAt     string `json:"last_delivery_at"`
	LastDeliveryStatus string `json:"last_delivery_status"`
	LastDeliveryNote   string `json:"last_delivery_note"`
}

func (s *Store) GetWebhook(ctx context.Context, repoID string) (RepositoryWebhook, bool, error) {
	var hook RepositoryWebhook
	err := s.DB.QueryRowContext(ctx, `SELECT repository_id, provider, created_at,
		COALESCE(last_delivery_at,''), COALESCE(last_delivery_status,''), COALESCE(last_delivery_note,'')
		FROM repository_webhooks WHERE repository_id = ?`, repoID).
		Scan(&hook.RepositoryID, &hook.Provider, &hook.CreatedAt, &hook.LastDeliveryAt, &hook.LastDeliveryStatus, &hook.LastDeliveryNote)
	if platform.IsNoRows(err) {
		return hook, false, nil
	}
	return hook, err == nil, err
}

// WebhookSecret returns the encrypted secret so the caller can decrypt and
// verify a signature. The value never leaves the server.
func (s *Store) WebhookSecret(ctx context.Context, repoID string) (string, bool, error) {
	var enc string
	err := s.DB.QueryRowContext(ctx, `SELECT secret_enc FROM repository_webhooks WHERE repository_id = ?`, repoID).Scan(&enc)
	if platform.IsNoRows(err) {
		return "", false, nil
	}
	return enc, err == nil, err
}

func (s *Store) SetWebhook(ctx context.Context, repoID, provider, secretEnc string) error {
	_, err := s.DB.ExecContext(ctx, `INSERT INTO repository_webhooks (repository_id, provider, secret_enc, created_at)
		VALUES (?,?,?,?)
		ON CONFLICT (repository_id) DO UPDATE SET provider = excluded.provider, secret_enc = excluded.secret_enc,
			created_at = excluded.created_at, last_delivery_at = '', last_delivery_status = '', last_delivery_note = ''`,
		repoID, provider, secretEnc, platform.Now())
	return err
}

func (s *Store) DeleteWebhook(ctx context.Context, repoID string) error {
	_, err := s.DB.ExecContext(ctx, `DELETE FROM repository_webhooks WHERE repository_id = ?`, repoID)
	return err
}

// RecordWebhookDelivery keeps the last result so the console can show whether
// the host is actually reaching this instance.
func (s *Store) RecordWebhookDelivery(ctx context.Context, repoID, status, note string) {
	if len(note) > 300 {
		note = note[:300]
	}
	_, _ = s.DB.ExecContext(ctx, `UPDATE repository_webhooks SET last_delivery_at = ?, last_delivery_status = ?, last_delivery_note = ? WHERE repository_id = ?`,
		platform.Now(), status, note, repoID)
}

// RepositoryByFullName resolves a provider payload to an indexed repository.
// Matching is case-insensitive because Git hosts preserve display casing while
// API payloads sometimes lower it.
func (s *Store) RepositoryByFullName(ctx context.Context, provider, fullName string) (models.Repository, error) {
	var id string
	err := s.DB.QueryRowContext(ctx, `SELECT id FROM repositories WHERE provider = ? AND LOWER(full_name) = LOWER(?) AND deleted_at IS NULL LIMIT 1`,
		provider, fullName).Scan(&id)
	if platform.IsNoRows(err) {
		return models.Repository{}, ErrNotFound
	}
	if err != nil {
		return models.Repository{}, err
	}
	return s.GetRepository(ctx, id)
}
