package store

import (
	"context"
	"database/sql"
	"strings"

	"github.com/leknowde/platform/backend/internal/platform"
)

// SourceArchive is the newest uploaded snapshot for a local-source repository.
type SourceArchive struct {
	ID           string `json:"id"`
	RepositoryID string `json:"repository_id"`
	Filename     string `json:"filename"`
	FileCount    int    `json:"file_count"`
	TotalBytes   int    `json:"total_bytes"`
	Skipped      int    `json:"skipped"`
	CreatedAt    string `json:"created_at"`
}

// ArchiveFileInput is one extracted text file ready for the pipeline.
type ArchiveFileInput struct {
	Path    string
	SHA     string
	Content string
	Size    int
}

// ReplaceSourceArchive stores a snapshot and removes the previous one for the
// same repository. The index pipeline reads from these rows, so replacing them
// in one transaction keeps a half-written snapshot unreadable.
func (s *Store) ReplaceSourceArchive(ctx context.Context, repoID, uploadedBy, filename string, files []ArchiveFileInput, skipped int) (SourceArchive, error) {
	now := platform.Now()
	archive := SourceArchive{
		ID: NewID(), RepositoryID: repoID, Filename: filename,
		FileCount: len(files), Skipped: skipped, CreatedAt: now,
	}
	for _, f := range files {
		archive.TotalBytes += f.Size
	}

	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return SourceArchive{}, err
	}
	defer tx.Rollback()

	if _, err := tx.ExecContext(ctx, `DELETE FROM source_archive_files WHERE repository_id = ?`, repoID); err != nil {
		return SourceArchive{}, err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM source_archives WHERE repository_id = ?`, repoID); err != nil {
		return SourceArchive{}, err
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO source_archives (id, repository_id, uploaded_by, filename, file_count, total_bytes, skipped, created_at)
		VALUES (?,?,?,?,?,?,?,?)`,
		archive.ID, repoID, uploadedBy, filename, archive.FileCount, archive.TotalBytes, archive.Skipped, now); err != nil {
		return SourceArchive{}, err
	}
	for _, f := range files {
		if _, err := tx.ExecContext(ctx, `INSERT INTO source_archive_files (archive_id, repository_id, path, sha, size, content)
			VALUES (?,?,?,?,?,?)`, archive.ID, repoID, f.Path, f.SHA, f.Size, f.Content); err != nil {
			return SourceArchive{}, err
		}
	}
	if err := tx.Commit(); err != nil {
		return SourceArchive{}, err
	}
	return archive, nil
}

// SourceArchiveForRepository returns the newest snapshot, or false when the
// repository has none (a Git-hosted repository, for example).
func (s *Store) SourceArchiveForRepository(ctx context.Context, repoID string) (SourceArchive, bool, error) {
	var a SourceArchive
	err := s.DB.QueryRowContext(ctx, `SELECT id, repository_id, filename, file_count, total_bytes, skipped, created_at
		FROM source_archives WHERE repository_id = ? ORDER BY created_at DESC LIMIT 1`, repoID).
		Scan(&a.ID, &a.RepositoryID, &a.Filename, &a.FileCount, &a.TotalBytes, &a.Skipped, &a.CreatedAt)
	if platform.IsNoRows(err) {
		return SourceArchive{}, false, nil
	}
	if err != nil {
		return SourceArchive{}, false, err
	}
	return a, true, nil
}

// ArchiveEntry is a path/hash/size triple used by the pipeline's tree listing.
type ArchiveEntry struct {
	Path string
	SHA  string
	Size int
}

// ListArchiveEntries returns the stored snapshot's files in a stable order.
func (s *Store) ListArchiveEntries(ctx context.Context, repoID string) ([]ArchiveEntry, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT path, sha, size FROM source_archive_files
		WHERE repository_id = ? ORDER BY path ASC`, repoID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []ArchiveEntry{}
	for rows.Next() {
		var e ArchiveEntry
		if err := rows.Scan(&e.Path, &e.SHA, &e.Size); err != nil {
			return nil, err
		}
		out = append(out, e)
	}
	return out, rows.Err()
}

// ArchiveFileContent returns one stored file, truncated to maxBytes. Truncation
// matches the provider contract rather than failing the whole index run.
func (s *Store) ArchiveFileContent(ctx context.Context, repoID, filePath string, maxBytes int64) (string, error) {
	var content string
	err := s.DB.QueryRowContext(ctx, `SELECT content FROM source_archive_files WHERE repository_id = ? AND path = ?`,
		repoID, filePath).Scan(&content)
	if platform.IsNoRows(err) {
		return "", sql.ErrNoRows
	}
	if err != nil {
		return "", err
	}
	if maxBytes > 0 && int64(len(content)) > maxBytes {
		content = strings.ToValidUTF8(content[:maxBytes], "")
	}
	return content, nil
}
