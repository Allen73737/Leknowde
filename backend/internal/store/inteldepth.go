package store

import (
	"context"
	"fmt"
	"path"
	"strings"

	"github.com/leknowde/platform/backend/internal/models"
	"github.com/leknowde/platform/backend/internal/platform"
)

// NormalizePathScope turns operator input into a safe repository-relative
// subdirectory. Empty input (or ".") means the repository root. Absolute paths
// and any ".." segment are rejected rather than silently rewritten.
func NormalizePathScope(raw string) (string, error) {
	s := strings.ReplaceAll(strings.TrimSpace(raw), "\\", "/")
	s = strings.TrimSpace(s)
	if s == "" || s == "." || s == "/" {
		return "", nil
	}
	if strings.HasPrefix(s, "/") {
		return "", fmt.Errorf("path scope must be relative to the repository root")
	}
	if strings.ContainsRune(s, 0) || len(s) > 200 {
		return "", fmt.Errorf("path scope is invalid or longer than 200 characters")
	}
	for _, segment := range strings.Split(s, "/") {
		if strings.TrimSpace(segment) == ".." {
			return "", fmt.Errorf("path scope must not contain '..'")
		}
	}
	cleaned := path.Clean(s)
	if cleaned == "." || cleaned == "" {
		return "", nil
	}
	if cleaned == ".." || strings.HasPrefix(cleaned, "../") || strings.HasPrefix(cleaned, "/") {
		return "", fmt.Errorf("path scope escapes the repository root")
	}
	return cleaned, nil
}

// SetRepositoryScope moves a logical project to a different subdirectory and
// updates its unique display name. The caller is responsible for queuing a
// re-index so the stored files match the new scope.
func (s *Store) SetRepositoryScope(ctx context.Context, repo models.Repository, rawScope string) (models.Repository, error) {
	scope, err := NormalizePathScope(rawScope)
	if err != nil {
		return repo, err
	}
	fullName := LogicalFullName(repo.Owner, repo.Name, scope)
	var conflict string
	if err := s.DB.QueryRowContext(ctx, `SELECT id FROM repositories WHERE workspace_id = ? AND full_name = ? AND id <> ? AND deleted_at IS NULL`,
		repo.WorkspaceID, fullName, repo.ID).Scan(&conflict); err == nil {
		return repo, fmt.Errorf("another repository in this workspace already indexes %q", scope)
	}
	if _, err := s.DB.ExecContext(ctx, `UPDATE repositories SET path_scope = ?, full_name = ?, status = 'pending', updated_at = ? WHERE id = ?`,
		scope, fullName, platform.Now(), repo.ID); err != nil {
		return repo, err
	}
	return s.GetRepository(ctx, repo.ID)
}

// TextFile is a lightweight source row used by deterministic scanners and
// lockfile parsers. Binary rows are excluded by the query.
type TextFile struct {
	Path      string
	Language  string
	Content   string
	Size      int
	LineCount int
}

// ListTextFiles returns every indexed text file on a branch in stable path
// order. Callers that only need manifests can still filter by basename.
func (s *Store) ListTextFiles(ctx context.Context, repoID, branch string) ([]TextFile, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT path, language, content, size, line_count FROM repository_files
		WHERE repository_id = ? AND branch = ? AND is_binary = 0 ORDER BY path ASC`, repoID, branch)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []TextFile{}
	for rows.Next() {
		var f TextFile
		if err := rows.Scan(&f.Path, &f.Language, &f.Content, &f.Size, &f.LineCount); err != nil {
			return nil, err
		}
		out = append(out, f)
	}
	return out, rows.Err()
}

// ImportOSVAdvisories upserts operator-supplied advisory records for an
// organization and returns how many rows were written. Advisory IDs are
// normalised; empty package names are rejected by the HTTP layer.
func (s *Store) ImportOSVAdvisories(ctx context.Context, orgID, userID string, list []models.OSVAdvisory) (int, error) {
	if orgID == "" {
		return 0, fmt.Errorf("organization is required")
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	count, err := importOSVAdvisoriesTx(ctx, tx, orgID, userID, list)
	if err != nil {
		return 0, err
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO osv_advisory_history
		(id, organization_id, action, advisory_count, details, actor_id, created_at)
		VALUES (?,?,?,?,?,?,?)`,
		NewID(), orgID, "import", count, "imported or updated advisory records", userID, platform.Now()); err != nil {
		return 0, err
	}
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	return count, nil
}

// importOSVAdvisoriesTx upserts normalized advisory records on an existing
// transaction and returns how many records were written.
func importOSVAdvisoriesTx(ctx context.Context, tx *platform.Tx, orgID, userID string, list []models.OSVAdvisory) (int, error) {
	now := platform.Now()
	count := 0
	for _, a := range list {
		a.AdvisoryID = strings.TrimSpace(a.AdvisoryID)
		a.Ecosystem = strings.TrimSpace(a.Ecosystem)
		a.PackageName = strings.TrimSpace(a.PackageName)
		if a.PackageName == "" {
			continue
		}
		if a.AdvisoryID == "" {
			a.AdvisoryID = "unlabelled"
		}
		a.Severity = normalizeSeverity(a.Severity)
		source := strings.TrimSpace(a.Source)
		if source == "" {
			source = "osv-import"
		}
		_, err := tx.ExecContext(ctx, `INSERT INTO osv_advisories (id, organization_id, advisory_id, ecosystem, package_name, summary, severity, affected_versions, fixed_version, source, imported_by, imported_at)
			VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
			ON CONFLICT (organization_id, advisory_id, ecosystem, package_name) DO UPDATE SET
				summary = excluded.summary, severity = excluded.severity, affected_versions = excluded.affected_versions,
				fixed_version = excluded.fixed_version, source = excluded.source, imported_by = excluded.imported_by, imported_at = excluded.imported_at`,
			NewID(), orgID, a.AdvisoryID, a.Ecosystem, a.PackageName, a.Summary, a.Severity, a.AffectedVersions, a.FixedVersion, source, userID, now)
		if err != nil {
			// Older databases may predate the unique index; fall back to update-or-insert.
			res, uerr := tx.ExecContext(ctx, `UPDATE osv_advisories SET summary = ?, severity = ?, affected_versions = ?, fixed_version = ?, source = ?, imported_by = ?, imported_at = ?
				WHERE organization_id = ? AND advisory_id = ? AND LOWER(ecosystem) = LOWER(?) AND LOWER(package_name) = LOWER(?)`,
				a.Summary, a.Severity, a.AffectedVersions, a.FixedVersion, source, userID, now, orgID, a.AdvisoryID, a.Ecosystem, a.PackageName)
			if uerr != nil {
				return 0, err
			}
			if n, _ := res.RowsAffected(); n == 0 {
				if _, ierr := tx.ExecContext(ctx, `INSERT INTO osv_advisories (id, organization_id, advisory_id, ecosystem, package_name, summary, severity, affected_versions, fixed_version, source, imported_by, imported_at)
					VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
					NewID(), orgID, a.AdvisoryID, a.Ecosystem, a.PackageName, a.Summary, a.Severity, a.AffectedVersions, a.FixedVersion, source, userID, now); ierr != nil {
					return 0, ierr
				}
			}
		}
		count++
	}
	return count, nil
}

func normalizeSeverity(value string) string {
	switch strings.ToLower(strings.TrimSpace(value)) {
	case "critical", "high", "medium", "low":
		return strings.ToLower(strings.TrimSpace(value))
	default:
		return "medium"
	}
}

func (s *Store) ListOSVAdvisories(ctx context.Context, orgID string) ([]models.OSVAdvisory, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT id, advisory_id, ecosystem, package_name, summary, severity, affected_versions, fixed_version, source, imported_by, imported_at
		FROM osv_advisories WHERE organization_id = ? ORDER BY package_name ASC, advisory_id ASC`, orgID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []models.OSVAdvisory{}
	for rows.Next() {
		var a models.OSVAdvisory
		if err := rows.Scan(&a.ID, &a.AdvisoryID, &a.Ecosystem, &a.PackageName, &a.Summary, &a.Severity, &a.AffectedVersions, &a.FixedVersion, &a.Source, &a.ImportedBy, &a.ImportedAt); err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

// AdvisoriesForRepository resolves the organization that owns the repository's
// workspace so background indexing can apply the operator's imports.
func (s *Store) AdvisoriesForRepository(ctx context.Context, repoID string) ([]models.OSVAdvisory, error) {
	var orgID string
	err := s.DB.QueryRowContext(ctx, `SELECT w.organization_id FROM repositories r JOIN workspaces w ON w.id = r.workspace_id WHERE r.id = ?`, repoID).Scan(&orgID)
	if platform.IsNoRows(err) {
		return []models.OSVAdvisory{}, nil
	}
	if err != nil {
		return nil, err
	}
	return s.ListOSVAdvisories(ctx, orgID)
}

// ContractFilesForScope returns indexed files that expose or consume an API
// route, used to scope assistant questions to one contract.
func (s *Store) ContractFilesForScope(ctx context.Context, repoID, method, routePath string) ([]string, error) {
	key := "api:" + strings.ToUpper(strings.TrimSpace(method)) + ":" + strings.TrimSpace(routePath)
	rows, err := s.DB.QueryContext(ctx, `SELECT DISTINCT file_path FROM graph_edges
		WHERE repository_id = ? AND relation IN ('EXPOSES','CONSUMES') AND (from_key = ? OR to_key = ?) AND file_path <> ''
		ORDER BY file_path ASC LIMIT 80`, repoID, key, key)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []string{}
	for rows.Next() {
		var p string
		if err := rows.Scan(&p); err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}
