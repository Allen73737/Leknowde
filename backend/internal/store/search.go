package store

import (
	"context"
	"encoding/json"
	"strings"

	"github.com/leknowde/platform/backend/internal/models"
	"github.com/leknowde/platform/backend/internal/platform"
)

// ---------------------------------------------------------------------------
// Embeddings
// ---------------------------------------------------------------------------

func (s *Store) UpsertEmbedding(ctx context.Context, repoID, sourceKind, sourceID, filePath string, chunkIndex int, content string, vector []float64, model string) error {
	raw, err := json.Marshal(vector)
	if err != nil {
		return err
	}
	_, err = s.DB.ExecContext(ctx, `INSERT INTO embeddings (id, repository_id, source_kind, source_id, file_path, chunk_index, content, vector, model, dim, created_at)
		VALUES (?,?,?,?,?,?,?,?,?,?,?)
		ON CONFLICT (repository_id, source_kind, source_id, chunk_index) DO UPDATE SET content = excluded.content, vector = excluded.vector, model = excluded.model, dim = excluded.dim`,
		NewID(), repoID, sourceKind, sourceID, filePath, chunkIndex, content, string(raw), model, len(vector), platform.Now())
	return err
}

func (s *Store) DeleteEmbeddingsForSource(ctx context.Context, repoID, sourceKind, sourceID string) error {
	_, err := s.DB.ExecContext(ctx, `DELETE FROM embeddings WHERE repository_id = ? AND source_kind = ? AND source_id = ?`, repoID, sourceKind, sourceID)
	return err
}

func (s *Store) ListEmbeddings(ctx context.Context, repoID string) ([]models.Embedding, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT id, file_path, content, vector, source_kind, model FROM embeddings WHERE repository_id = ?`, repoID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []models.Embedding{}
	for rows.Next() {
		var e models.Embedding
		var vec string
		if err := rows.Scan(&e.ID, &e.FilePath, &e.Content, &vec, &e.Kind, &e.Model); err != nil {
			return nil, err
		}
		_ = json.Unmarshal([]byte(vec), &e.Vector)
		out = append(out, e)
	}
	return out, rows.Err()
}

func (s *Store) CountEmbeddings(ctx context.Context, repoID string) (int, error) {
	var n int
	err := s.DB.QueryRowContext(ctx, `SELECT COUNT(1) FROM embeddings WHERE repository_id = ?`, repoID).Scan(&n)
	return n, err
}

// PathScopeFilter restricts retrieval to a file, a module prefix, or a set of
// contract-linked files. Zero fields mean the whole repository. NoMatch marks
// an explicit empty selection (a contract with no linked files).
type PathScopeFilter struct {
	Exact   string
	Prefix  string
	Paths   []string
	NoMatch bool
}

func (f PathScopeFilter) hasScope() bool {
	return f.Exact != "" || f.Prefix != "" || len(f.Paths) > 0
}

func (f PathScopeFilter) clauses(column string) ([]string, []any) {
	clauses := []string{}
	args := []any{}
	if f.Exact != "" {
		clauses = append(clauses, column+" = ?")
		args = append(args, f.Exact)
	}
	if f.Prefix != "" {
		prefix := strings.TrimSuffix(f.Prefix, "/")
		clauses = append(clauses, "("+column+" = ? OR "+column+" LIKE ?)")
		args = append(args, prefix, prefix+"/%")
	}
	if len(f.Paths) > 0 {
		placeholders := make([]string, len(f.Paths))
		for i, p := range f.Paths {
			placeholders[i] = "?"
			args = append(args, p)
		}
		clauses = append(clauses, column+" IN ("+strings.Join(placeholders, ",")+")")
	}
	return clauses, args
}

// CandidateChunks narrows the vector search space using keyword matching before
// scoring in memory, which keeps retrieval bounded on large repositories.
func (s *Store) CandidateChunks(ctx context.Context, repoID string, terms []string, limit int, filter PathScopeFilter) ([]models.Embedding, error) {
	if filter.NoMatch {
		return []models.Embedding{}, nil
	}
	conditions := make([]string, 0, len(terms)+1)
	args := []any{repoID}
	if filter.hasScope() {
		scopeClauses, scopeArgs := filter.clauses("file_path")
		conditions = append(conditions, "("+strings.Join(scopeClauses, " OR ")+")")
		args = append(args, scopeArgs...)
	}
	termClauses := make([]string, 0, len(terms))
	for _, t := range terms {
		termClauses = append(termClauses, "LOWER(content) LIKE ?")
		args = append(args, "%"+strings.ToLower(t)+"%")
	}
	if len(termClauses) > 0 {
		conditions = append(conditions, "("+strings.Join(termClauses, " OR ")+")")
	}
	q := `SELECT id, file_path, content, vector, source_kind, model FROM embeddings WHERE repository_id = ?`
	if len(conditions) > 0 {
		q += " AND " + strings.Join(conditions, " AND ")
	}
	q += " LIMIT ?"
	args = append(args, limit)
	rows, err := s.DB.QueryContext(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []models.Embedding{}
	for rows.Next() {
		var e models.Embedding
		var vec string
		if err := rows.Scan(&e.ID, &e.FilePath, &e.Content, &vec, &e.Kind, &e.Model); err != nil {
			return nil, err
		}
		_ = json.Unmarshal([]byte(vec), &e.Vector)
		out = append(out, e)
	}
	return out, rows.Err()
}

// ---------------------------------------------------------------------------
// Lexical search fallback (no embeddings / no AI provider required)
// ---------------------------------------------------------------------------

type FileHit struct {
	Path      string `json:"path"`
	Language  string `json:"language"`
	LineCount int    `json:"line_count"`
	Matches   int    `json:"matches"`
	Preview   string `json:"preview"`
	Line      int    `json:"line"`
}

func (s *Store) SearchFiles(ctx context.Context, repoID, branch, query string, limit int, filter PathScopeFilter) ([]FileHit, error) {
	q := strings.TrimSpace(query)
	if q == "" || filter.NoMatch {
		return []FileHit{}, nil
	}
	like := "%" + strings.ToLower(q) + "%"
	where := `repository_id = ? AND branch = ? AND is_binary = 0 AND LOWER(content) LIKE ?`
	args := []any{repoID, branch, like}
	if filter.hasScope() {
		clauses, scopeArgs := filter.clauses("path")
		where += " AND (" + strings.Join(clauses, " OR ") + ")"
		args = append(args, scopeArgs...)
	}
	args = append(args, 100)
	rows, err := s.DB.QueryContext(ctx, `SELECT path, language, line_count, content FROM repository_files
		WHERE `+where+` LIMIT ?`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []FileHit{}
	for rows.Next() {
		var f FileHit
		var content string
		if err := rows.Scan(&f.Path, &f.Language, &f.LineCount, &content); err != nil {
			return nil, err
		}
		firstLine := 1
		preview := ""
		for i, line := range strings.Split(content, "\n") {
			if strings.Contains(strings.ToLower(line), strings.ToLower(q)) {
				f.Matches++
				if preview == "" {
					firstLine = i + 1
					preview = strings.TrimSpace(line)
				}
			}
		}
		f.Line = firstLine
		if len(preview) > 220 {
			preview = preview[:220]
		}
		f.Preview = preview
		out = append(out, f)
	}
	return out, rows.Err()
}

// SearchSymbols ranks declarations whose name or qualified name matches any
// query token.
func (s *Store) SearchSymbols(ctx context.Context, repoID string, terms []string, limit int, filter PathScopeFilter) ([]models.Symbol, error) {
	if len(terms) == 0 || filter.NoMatch {
		return []models.Symbol{}, nil
	}
	conditions := make([]string, 0, len(terms))
	args := []any{repoID}
	for _, t := range terms {
		conditions = append(conditions, "(LOWER(c.name) LIKE ? OR LOWER(c.qualified_name) LIKE ?)")
		like := "%" + strings.ToLower(t) + "%"
		args = append(args, like, like)
	}
	where := `c.repository_id = ? AND (` + strings.Join(conditions, " OR ") + `)`
	if filter.hasScope() {
		clauses, scopeArgs := filter.clauses("f.path")
		where += " AND (" + strings.Join(clauses, " OR ") + ")"
		args = append(args, scopeArgs...)
	}
	q := `SELECT c.id, c.file_id, f.path, c.kind, c.name, c.qualified_name, c.signature, c.start_line, c.end_line,
		c.exported, c.doc_comment, COALESCE(c.parent_symbol_id,'')
		FROM code_symbols c JOIN repository_files f ON f.id = c.file_id
		WHERE ` + where + `
		ORDER BY CASE c.kind WHEN 'function' THEN 0 WHEN 'class' THEN 1 WHEN 'component' THEN 2 ELSE 3 END, c.name ASC LIMIT ?`
	args = append(args, limit)
	rows, err := s.DB.QueryContext(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []models.Symbol{}
	for rows.Next() {
		sy, err := scanSymbol(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, sy)
	}
	return out, rows.Err()
}

// SymbolHit is a symbol plus the repository it belongs to, for org-wide search.
type SymbolHit struct {
	models.Symbol
	RepositoryID   string `json:"repository_id"`
	RepositoryName string `json:"repository_name"`
}

// SearchSymbolsForUser searches symbol names across every repository the user
// can access. This powers the command palette's org-wide search.
func (s *Store) SearchSymbolsForUser(ctx context.Context, userID, query string, limit int) ([]SymbolHit, error) {
	q := strings.TrimSpace(query)
	if len(q) < 2 {
		return []SymbolHit{}, nil
	}
	if limit <= 0 || limit > 50 {
		limit = 20
	}
	like := "%" + strings.ToLower(q) + "%"
	rows, err := s.DB.QueryContext(ctx, `SELECT c.id, c.file_id, f.path, c.kind, c.name, c.qualified_name,
		c.signature, c.start_line, c.end_line, c.exported, c.doc_comment, COALESCE(c.parent_symbol_id,''),
		r.id, r.full_name
		FROM code_symbols c
		JOIN repository_files f ON f.id = c.file_id
		JOIN repositories r ON r.id = c.repository_id
		JOIN workspace_members m ON m.workspace_id = r.workspace_id
		WHERE m.user_id = ? AND r.deleted_at IS NULL
		  AND (LOWER(c.name) LIKE ? OR LOWER(c.qualified_name) LIKE ?)
		ORDER BY CASE WHEN LOWER(c.name) = ? THEN 0 ELSE 1 END,
			CASE c.kind WHEN 'function' THEN 0 WHEN 'class' THEN 1 WHEN 'component' THEN 2 ELSE 3 END,
			LENGTH(c.name) ASC, c.name ASC
		LIMIT ?`, userID, like, like, strings.ToLower(q), limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []SymbolHit{}
	for rows.Next() {
		var hit SymbolHit
		var exported int
		if err := rows.Scan(&hit.ID, &hit.FileID, &hit.FilePath, &hit.Kind, &hit.Name, &hit.QualifiedName,
			&hit.Signature, &hit.StartLine, &hit.EndLine, &exported, &hit.DocComment, &hit.ParentID,
			&hit.RepositoryID, &hit.RepositoryName); err != nil {
			return nil, err
		}
		hit.Exported = exported == 1
		out = append(out, hit)
	}
	return out, rows.Err()
}

// Stats collects repository counters used by dashboards and health reports.
type RepoStats struct {
	Files      int            `json:"files"`
	Symbols    int            `json:"symbols"`
	Functions  int            `json:"functions"`
	Classes    int            `json:"classes"`
	Components int            `json:"components"`
	APIs       int            `json:"apis"`
	Tests      int            `json:"tests"`
	Lines      int            `json:"lines"`
	Edges      int            `json:"edges"`
	Nodes      int            `json:"nodes"`
	Chunks     int            `json:"chunks"`
	Languages  map[string]int `json:"languages"`
	TopFiles   []FileHit      `json:"top_files"`
	DiskBytes  int64          `json:"disk_bytes"`
	Findings   int            `json:"findings"`
	Critical   int            `json:"critical_findings"`
}

func (s *Store) RepoStats(ctx context.Context, repoID, branch string) (RepoStats, error) {
	st := RepoStats{Languages: map[string]int{}, TopFiles: []FileHit{}}
	err := s.DB.QueryRowContext(ctx, `SELECT COUNT(1), COALESCE(SUM(line_count),0), COALESCE(SUM(size),0) FROM repository_files
		WHERE repository_id = ? AND branch = ? AND is_binary = 0`, repoID, branch).Scan(&st.Files, &st.Lines, &st.DiskBytes)
	if err != nil {
		return st, err
	}
	_ = s.DB.QueryRowContext(ctx, `SELECT COUNT(1) FROM code_symbols WHERE repository_id = ?`, repoID).Scan(&st.Symbols)
	_ = s.DB.QueryRowContext(ctx, `SELECT COUNT(1) FROM code_symbols WHERE repository_id = ? AND kind = 'function'`, repoID).Scan(&st.Functions)
	_ = s.DB.QueryRowContext(ctx, `SELECT COUNT(1) FROM code_symbols WHERE repository_id = ? AND kind = 'class'`, repoID).Scan(&st.Classes)
	_ = s.DB.QueryRowContext(ctx, `SELECT COUNT(1) FROM code_symbols WHERE repository_id = ? AND kind = 'component'`, repoID).Scan(&st.Components)
	_ = s.DB.QueryRowContext(ctx, `SELECT COUNT(1) FROM graph_nodes WHERE repository_id = ? AND kind = 'api'`, repoID).Scan(&st.APIs)
	_ = s.DB.QueryRowContext(ctx, `SELECT COUNT(1) FROM repository_files WHERE repository_id = ? AND branch = ? AND (path LIKE ? OR path LIKE ? OR path LIKE ?)`,
		repoID, branch, "%test%", "%spec%", "%__tests__%").Scan(&st.Tests)
	_ = s.DB.QueryRowContext(ctx, `SELECT COUNT(1) FROM graph_edges WHERE repository_id = ?`, repoID).Scan(&st.Edges)
	_ = s.DB.QueryRowContext(ctx, `SELECT COUNT(1) FROM graph_nodes WHERE repository_id = ?`, repoID).Scan(&st.Nodes)
	_ = s.DB.QueryRowContext(ctx, `SELECT COUNT(1) FROM embeddings WHERE repository_id = ?`, repoID).Scan(&st.Chunks)
	_ = s.DB.QueryRowContext(ctx, `SELECT COUNT(1) FROM analysis_findings WHERE repository_id = ?`, repoID).Scan(&st.Findings)
	_ = s.DB.QueryRowContext(ctx, `SELECT COUNT(1) FROM analysis_findings WHERE repository_id = ? AND severity IN ('critical','high')`, repoID).Scan(&st.Critical)

	langRows, err := s.DB.QueryContext(ctx, `SELECT language, COUNT(1) FROM repository_files
		WHERE repository_id = ? AND branch = ? AND is_binary = 0 AND language <> '' GROUP BY language ORDER BY COUNT(1) DESC`, repoID, branch)
	if err == nil {
		defer langRows.Close()
		for langRows.Next() {
			var lang string
			var count int
			if err := langRows.Scan(&lang, &count); err == nil {
				st.Languages[lang] = count
			}
		}
	}
	bigRows, err := s.DB.QueryContext(ctx, `SELECT path, language, line_count FROM repository_files
		WHERE repository_id = ? AND branch = ? AND is_binary = 0 ORDER BY line_count DESC LIMIT 6`, repoID, branch)
	if err == nil {
		defer bigRows.Close()
		for bigRows.Next() {
			var f FileHit
			if err := bigRows.Scan(&f.Path, &f.Language, &f.LineCount); err == nil {
				st.TopFiles = append(st.TopFiles, f)
			}
		}
	}
	return st, nil
}

// DashboardStats aggregates cross-workspace metrics for the main dashboard.
type DashboardStats struct {
	Workspaces    int `json:"workspaces"`
	Repositories  int `json:"repositories"`
	Ready         int `json:"ready_repositories"`
	Files         int `json:"files"`
	Symbols       int `json:"symbols"`
	Findings      int `json:"findings"`
	Critical      int `json:"critical_findings"`
	IndexingJobs  int `json:"active_jobs"`
	Conversations int `json:"conversations"`
	ImpactReports int `json:"impact_reports"`
}

func (s *Store) DashboardStats(ctx context.Context, userID string) (DashboardStats, error) {
	var st DashboardStats
	_ = s.DB.QueryRowContext(ctx, `SELECT COUNT(1) FROM workspace_members WHERE user_id = ?`, userID).Scan(&st.Workspaces)
	_ = s.DB.QueryRowContext(ctx, `SELECT COUNT(1) FROM repositories r JOIN workspace_members m ON m.workspace_id = r.workspace_id
		WHERE m.user_id = ? AND r.deleted_at IS NULL`, userID).Scan(&st.Repositories)
	_ = s.DB.QueryRowContext(ctx, `SELECT COUNT(1) FROM repositories r JOIN workspace_members m ON m.workspace_id = r.workspace_id
		WHERE m.user_id = ? AND r.status = 'ready' AND r.deleted_at IS NULL`, userID).Scan(&st.Ready)
	_ = s.DB.QueryRowContext(ctx, `SELECT COUNT(1) FROM repository_files f JOIN repositories r ON r.id = f.repository_id
		JOIN workspace_members m ON m.workspace_id = r.workspace_id WHERE m.user_id = ? AND f.is_binary = 0`, userID).Scan(&st.Files)
	_ = s.DB.QueryRowContext(ctx, `SELECT COUNT(1) FROM code_symbols c JOIN repositories r ON r.id = c.repository_id
		JOIN workspace_members m ON m.workspace_id = r.workspace_id WHERE m.user_id = ?`, userID).Scan(&st.Symbols)
	_ = s.DB.QueryRowContext(ctx, `SELECT COUNT(1) FROM analysis_findings a JOIN repositories r ON r.id = a.repository_id
		JOIN workspace_members m ON m.workspace_id = r.workspace_id WHERE m.user_id = ?`, userID).Scan(&st.Findings)
	_ = s.DB.QueryRowContext(ctx, `SELECT COUNT(1) FROM analysis_findings a JOIN repositories r ON r.id = a.repository_id
		JOIN workspace_members m ON m.workspace_id = r.workspace_id WHERE m.user_id = ? AND a.severity IN ('critical','high')`, userID).Scan(&st.Critical)
	_ = s.DB.QueryRowContext(ctx, `SELECT COUNT(1) FROM indexing_jobs j JOIN repositories r ON r.id = j.repository_id
		JOIN workspace_members m ON m.workspace_id = r.workspace_id WHERE m.user_id = ? AND j.status IN ('queued','running')`, userID).Scan(&st.IndexingJobs)
	_ = s.DB.QueryRowContext(ctx, `SELECT COUNT(1) FROM conversations WHERE user_id = ?`, userID).Scan(&st.Conversations)
	_ = s.DB.QueryRowContext(ctx, `SELECT COUNT(1) FROM impact_reports i JOIN repositories r ON r.id = i.repository_id
		JOIN workspace_members m ON m.workspace_id = r.workspace_id WHERE m.user_id = ?`, userID).Scan(&st.ImpactReports)
	return st, nil
}
