package store

import (
	"context"
	"testing"

	"github.com/leknowde/platform/backend/internal/config"
	"github.com/leknowde/platform/backend/internal/platform"
)

// TestDeleteFileRemovesDerivedRows guards a regression where the embeddings
// statement was executed with the wrong argument count, so every delete failed
// silently and stale files survived re-indexing.
func TestDeleteFileRemovesDerivedRows(t *testing.T) {
	db, err := platform.Open(config.Config{DatabaseURL: "file:store-delete-test?mode=memory&cache=shared"})
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	defer db.Close()

	for _, ddl := range []string{
		`CREATE TABLE repository_files (id TEXT PRIMARY KEY, repository_id TEXT, branch TEXT, path TEXT, blob_sha TEXT, size INTEGER, language TEXT, is_binary INTEGER, content_hash TEXT, line_count INTEGER, content TEXT, created_at TEXT, updated_at TEXT)`,
		`CREATE TABLE code_symbols (id TEXT PRIMARY KEY, file_id TEXT)`,
		`CREATE TABLE embeddings (repository_id TEXT, source_id TEXT)`,
		`CREATE TABLE analysis_findings (repository_id TEXT, file_path TEXT)`,
		`CREATE TABLE graph_edges (repository_id TEXT, file_path TEXT)`,
		`CREATE TABLE graph_nodes (repository_id TEXT, file_path TEXT)`,
	} {
		if _, err := db.ExecContext(context.Background(), ddl); err != nil {
			t.Fatalf("schema: %v", err)
		}
	}

	ctx := context.Background()
	repoID, fileID := "repo-1", "file-1"
	mustExec := func(query string, args ...any) {
		t.Helper()
		if _, err := db.ExecContext(ctx, query, args...); err != nil {
			t.Fatalf("seed: %v", err)
		}
	}
	mustExec(`INSERT INTO repository_files (id, repository_id, branch, path) VALUES (?,?,?,?)`, fileID, repoID, "main", "src/a.ts")
	mustExec(`INSERT INTO code_symbols (id, file_id) VALUES ('sym-1', ?)`, fileID)
	mustExec(`INSERT INTO embeddings (repository_id, source_id) VALUES (?, ?)`, repoID, fileID)
	mustExec(`INSERT INTO analysis_findings (repository_id, file_path) VALUES (?, ?)`, repoID, "src/a.ts")
	mustExec(`INSERT INTO graph_edges (repository_id, file_path) VALUES (?, ?)`, repoID, "src/a.ts")
	mustExec(`INSERT INTO graph_nodes (repository_id, file_path) VALUES (?, ?)`, repoID, "src/a.ts")

	s := New(db, nil)
	if err := s.DeleteFile(ctx, repoID, "main", "src/a.ts"); err != nil {
		t.Fatalf("delete file: %v", err)
	}

	for _, table := range []string{"repository_files", "code_symbols", "embeddings", "analysis_findings", "graph_edges", "graph_nodes"} {
		var count int
		if err := db.QueryRowContext(ctx, `SELECT COUNT(1) FROM `+table).Scan(&count); err != nil {
			t.Fatalf("count %s: %v", table, err)
		}
		if count != 0 {
			t.Errorf("%s still has %d row(s) after deleting the file", table, count)
		}
	}
}
