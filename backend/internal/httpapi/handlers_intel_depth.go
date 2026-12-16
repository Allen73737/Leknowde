package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode"

	"github.com/gin-gonic/gin"
	"github.com/leknowde/platform/backend/internal/models"
	"github.com/leknowde/platform/backend/internal/platform"
	"github.com/leknowde/platform/backend/internal/retrieval"
	"github.com/leknowde/platform/backend/internal/risk"
	"github.com/leknowde/platform/backend/internal/store"
	"github.com/leknowde/platform/backend/internal/supplychain"
)

// ---------------------------------------------------------------------------
// Hybrid retrieval helpers
// ---------------------------------------------------------------------------

// embedder adapts the AI service's /v1/embed endpoint to retrieval.Embedder.
// When no service is configured, or the service reports lexical mode, retrieval
// keeps its deterministic local hashed vectors and labels them as lexical. It
// never silently treats hashed vectors as neural embeddings.
func (s *Server) embedder() retrieval.Embedder {
	if s.ai == nil {
		return nil
	}
	return func(ctx context.Context, texts []string) ([][]float64, string, string, error) {
		callCtx, cancel := context.WithTimeout(ctx, 25*time.Second)
		defer cancel()
		resp, err := s.ai.Embed(callCtx, texts)
		if err != nil {
			return nil, "", "", err
		}
		return resp.Vectors, resp.Model, resp.Mode, nil
	}
}

// chatScopeRequest is the optional question scope. Empty kind means the whole
// indexed project (which is already bounded by the repository path_scope).
type chatScopeRequest struct {
	Kind     string `json:"kind"`
	FilePath string `json:"file_path"`
	Module   string `json:"module"`
	Method   string `json:"method"`
	Route    string `json:"route"`
}

type resolvedScope struct {
	Filter store.PathScopeFilter
	Kind   string `json:"kind"`
	Label  string `json:"label"`
	Notice string `json:"notice,omitempty"`
}

func cleanScopedPath(raw string) (string, error) {
	p := strings.TrimSpace(strings.ReplaceAll(raw, "\\", "/"))
	p = strings.TrimPrefix(p, "./")
	p = strings.TrimLeft(p, "/")
	p = strings.TrimSuffix(p, "/")
	if p == "" || p == "." {
		return "", errors.New("a repository-relative path is required")
	}
	if len(p) > 400 || strings.ContainsRune(p, 0) {
		return "", errors.New("the path is too long or invalid")
	}
	for _, seg := range strings.Split(p, "/") {
		if seg == ".." {
			return "", errors.New("the scope must stay inside the repository")
		}
	}
	return p, nil
}

// resolveQueryScope converts a chat scope filter into a bounded path filter.
// An empty result is never widened silently: a contract or file with no
// indexed match carries NoMatch so retrieval returns no evidence and the
// answer contract reports insufficient evidence.
func (s *Server) resolveQueryScope(ctx context.Context, repo models.Repository, branch string, req chatScopeRequest) (resolvedScope, error) {
	kind := strings.ToLower(strings.TrimSpace(req.Kind))
	projectLabel := "whole project"
	if repo.PathScope != "" {
		projectLabel = "whole project (path scope " + repo.PathScope + ")"
	}
	switch kind {
	case "", "repo":
		return resolvedScope{Kind: "repo", Label: projectLabel}, nil
	case "file":
		p, err := cleanScopedPath(req.FilePath)
		if err != nil {
			return resolvedScope{}, err
		}
		filter := store.PathScopeFilter{Exact: p}
		if _, err := s.store.GetFile(ctx, repo.ID, branch, p); err != nil {
			filter.NoMatch = true
			return resolvedScope{Filter: filter, Kind: "file", Label: "file " + p,
				Notice: "File " + p + " is not in the indexed snapshot for branch " + branch + "; this scope matched nothing."}, nil
		}
		return resolvedScope{Filter: filter, Kind: "file", Label: "file " + p}, nil
	case "module":
		prefix, err := cleanScopedPath(req.Module)
		if err != nil {
			return resolvedScope{}, fmt.Errorf("module scope: %w", err)
		}
		return resolvedScope{Filter: store.PathScopeFilter{Prefix: prefix}, Kind: "module", Label: "module " + prefix + "/"}, nil
	case "contract":
		method := strings.ToUpper(strings.TrimSpace(req.Method))
		route := strings.TrimSpace(req.Route)
		if method == "" || route == "" {
			return resolvedScope{}, errors.New("contract scope needs both method and route")
		}
		if len(method) > 12 || len(route) > 300 {
			return resolvedScope{}, errors.New("contract method or route is too long")
		}
		files, err := s.store.ContractFilesForScope(ctx, repo.ID, method, route)
		if err != nil {
			return resolvedScope{}, err
		}
		label := "contract " + method + " " + route
		if len(files) == 0 {
			return resolvedScope{Filter: store.PathScopeFilter{NoMatch: true}, Kind: "contract", Label: label,
				Notice: "No indexed file exposes or consumes API route " + method + " " + route + "; this scope matched nothing."}, nil
		}
		return resolvedScope{Filter: store.PathScopeFilter{Paths: files}, Kind: "contract", Label: label}, nil
	default:
		return resolvedScope{}, errors.New("scope kind must be repo, file, module or contract")
	}
}

// ---------------------------------------------------------------------------
// Monorepo path scope
// ---------------------------------------------------------------------------

// handleSetRepositoryScope moves a logical project to a different repository
// subdirectory and queues a fresh index. Existing rows are replaced only when
// the pipeline finishes, and stale paths are pruned by the normal index pass.
func (s *Server) handleSetRepositoryScope(c *gin.Context) {
	repo, okRepo := s.requireRepository(c)
	if !okRepo {
		return
	}
	var req struct {
		PathScope string `json:"path_scope"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		fail(c, http.StatusBadRequest, "invalid_request", "Send {\"path_scope\": \"...\"} with an empty string for the repository root.")
		return
	}
	if _, err := store.NormalizePathScope(req.PathScope); err != nil {
		fail(c, http.StatusBadRequest, "invalid_scope", err.Error())
		return
	}
	ctx := c.Request.Context()
	updated, err := s.store.SetRepositoryScope(ctx, repo, req.PathScope)
	if err != nil {
		switch {
		case strings.Contains(err.Error(), "already indexes"):
			fail(c, http.StatusConflict, "scope_conflict", err.Error())
		case strings.Contains(err.Error(), "path scope"):
			fail(c, http.StatusBadRequest, "invalid_scope", err.Error())
		default:
			fail(c, http.StatusInternalServerError, "save_failed", "Could not update the path scope.")
		}
		return
	}
	job, err := s.store.CreateJob(ctx, updated.ID, updated.DefaultBranch, "index")
	if err != nil {
		fail(c, http.StatusInternalServerError, "queue_failed", "Scope saved but re-indexing could not be queued.")
		return
	}
	s.audit(c, "repository.scope", "repository", updated.ID, auditJSON(map[string]any{
		"previous": repo.PathScope, "path_scope": updated.PathScope,
	}))
	c.JSON(http.StatusAccepted, gin.H{
		"repository": updated,
		"job":        job,
		"note":       "Scope saved. The repository re-indexes files under the new prefix and stores their paths relative to it; modules, tests, ownership and policies follow the scoped tree. Until the job completes, the previous index is still what answers queries.",
	})
}

// ---------------------------------------------------------------------------
// Supply chain: SBOM, licence inventory, risk pattern scan
// ---------------------------------------------------------------------------

func (s *Server) textFilesForScope(ctx context.Context, repoID, branch string) ([]store.TextFile, error) {
	return s.store.ListTextFiles(ctx, repoID, branch)
}

func manifestSources(files []store.TextFile) []supplychain.Source {
	sources := make([]supplychain.Source, 0, 4)
	for _, f := range files {
		if supplychain.IsManifest(f.Path) {
			sources = append(sources, supplychain.Source{Path: f.Path, Content: f.Content})
		}
	}
	return sources
}

func safeDownloadName(value string) string {
	b := make([]rune, 0, len(value))
	lastDash := false
	for _, r := range value {
		if unicode.IsLetter(r) || unicode.IsDigit(r) || r == '.' || r == '_' {
			b = append(b, r)
			lastDash = false
		} else if !lastDash && len(b) > 0 && r != '/' && r != '\\' {
			b = append(b, '-')
			lastDash = true
		}
		if len(b) >= 80 {
			break
		}
	}
	out := strings.Trim(string(b), "-.")
	if out == "" {
		return "repository"
	}
	return out
}

// handleSBOM renders a CycloneDX 1.5 document from indexed lockfiles. JSON is
// the default; format=xml returns the XML rendering. It is labelled as
// lockfile-derived and carries the parser's limitations inside the BOM.
func (s *Server) handleSBOM(c *gin.Context) {
	repo, okRepo := s.requireRepository(c)
	if !okRepo {
		return
	}
	ctx := c.Request.Context()
	branch := branchOrDefault(c, repo)
	format := strings.ToLower(strings.TrimSpace(c.DefaultQuery("format", "json")))
	if format != "json" && format != "xml" {
		fail(c, http.StatusBadRequest, "invalid_format", "format must be json or xml.")
		return
	}
	files, err := s.textFilesForScope(ctx, repo.ID, branch)
	if err != nil {
		fail(c, http.StatusInternalServerError, "load_failed", "Could not load indexed files.")
		return
	}
	inventory := supplychain.BuildInventory(manifestSources(files))
	if len(inventory.ManifestFiles) == 0 {
		fail(c, http.StatusNotFound, "no_manifests",
			"No indexed lockfile or manifest is supported in this snapshot (package-lock.json, yarn.lock, pnpm-lock.yaml, requirements*.txt, go.mod, Cargo.lock, Gemfile.lock).")
		return
	}
	opts := supplychain.BOMOptions{Name: repo.FullName, Version: branch, Timestamp: platform.Now()}
	var raw []byte
	var contentType, ext string
	if format == "xml" {
		raw, err = inventory.CycloneDXXML(opts)
		contentType, ext = "application/vnd.cyclonedx+xml", "xml"
	} else {
		raw, err = inventory.CycloneDXJSON(opts)
		contentType, ext = "application/vnd.cyclonedx+json", "json"
	}
	if err != nil {
		fail(c, http.StatusInternalServerError, "encode_failed", "Could not render the SBOM.")
		return
	}
	filename := safeDownloadName(repo.FullName) + "-sbom.cdx." + ext
	s.audit(c, "sbom.export", "repository", repo.ID, auditJSON(map[string]any{
		"format": format, "components": len(inventory.Dependencies), "manifests": len(inventory.ManifestFiles),
	}))
	c.Header("Content-Disposition", `attachment; filename="`+filename+`"`)
	c.Header("X-LEKnowde-Method", "lockfile-derived CycloneDX 1.5; see bom properties for limitations")
	c.Data(http.StatusOK, contentType, raw)
}

// handleLicenses returns the deterministic licence inventory derived from
// indexed lockfiles. Missing licence metadata is reported as UNKNOWN rather
// than guessed from a package or registry.
func (s *Server) handleLicenses(c *gin.Context) {
	repo, okRepo := s.requireRepository(c)
	if !okRepo {
		return
	}
	ctx := c.Request.Context()
	branch := branchOrDefault(c, repo)
	files, err := s.textFilesForScope(ctx, repo.ID, branch)
	if err != nil {
		fail(c, http.StatusInternalServerError, "load_failed", "Could not load indexed files.")
		return
	}
	inventory := supplychain.BuildInventory(manifestSources(files))
	deps := inventory.Dependencies
	truncated := false
	if len(deps) > 2000 {
		deps = deps[:2000]
		truncated = true
	}
	ok(c, gin.H{
		"branch":           branch,
		"path_scope":       repo.PathScope,
		"license_count":    inventory.LicenseCount,
		"unknown_license":  inventory.UnknownLicense,
		"licenses":         inventory.Licenses,
		"dependencies":     deps,
		"dependency_count": len(inventory.Dependencies),
		"truncated":        truncated,
		"manifest_files":   inventory.ManifestFiles,
		"limitations":      inventory.Limitations,
		"notice":           "Licence values come only from declarations present in indexed lockfiles or manifests. UNKNOWN means the file did not state a licence; it is never inferred.",
	})
}

func severityWeight(s string) int {
	switch strings.ToLower(strings.TrimSpace(s)) {
	case "critical":
		return 4
	case "high":
		return 3
	case "medium":
		return 2
	case "low":
		return 1
	default:
		return 0
	}
}

// handleRiskReport runs the deterministic pattern-based scanner plus matching
// against operator-imported advisory records. It is never labelled full SAST
// and never claims to query a live vulnerability feed.
func (s *Server) handleRiskReport(c *gin.Context) {
	repo, okRepo := s.requireRepository(c)
	if !okRepo {
		return
	}
	ctx := c.Request.Context()
	branch := branchOrDefault(c, repo)
	files, err := s.textFilesForScope(ctx, repo.ID, branch)
	if err != nil {
		fail(c, http.StatusInternalServerError, "load_failed", "Could not load indexed files.")
		return
	}
	findings := risk.ScanFiles(files)
	advisories, aerr := s.store.AdvisoriesForRepository(ctx, repo.ID)
	advisoryMatches := 0
	if aerr == nil && len(advisories) > 0 {
		inventory := supplychain.BuildInventory(manifestSources(files))
		matches := supplychain.MatchAdvisories(inventory, advisories)
		advisoryMatches = len(matches)
		findings = append(findings, risk.AdvisoryFindings(matches)...)
	}
	sort.SliceStable(findings, func(i, j int) bool {
		if severityWeight(findings[i].Severity) != severityWeight(findings[j].Severity) {
			return severityWeight(findings[i].Severity) > severityWeight(findings[j].Severity)
		}
		if findings[i].FilePath != findings[j].FilePath {
			return findings[i].FilePath < findings[j].FilePath
		}
		if findings[i].StartLine != findings[j].StartLine {
			return findings[i].StartLine < findings[j].StartLine
		}
		return findings[i].Kind < findings[j].Kind
	})
	bySeverity := map[string]int{"critical": 0, "high": 0, "medium": 0, "low": 0}
	byKind := map[string]int{}
	for _, f := range findings {
		bySeverity[strings.ToLower(f.Severity)]++
		byKind[f.Kind]++
	}
	ok(c, gin.H{
		"branch":              branch,
		"path_scope":          repo.PathScope,
		"method":              "pattern-based scan + imported-advisory match",
		"notice":              "Pattern-based scan: fixed regular expressions plus entropy checks for credential-shaped strings, dangerous constructs, and exact matching against operator-imported advisory records. It is not full SAST, executes no code, and does not query a live vulnerability database. Findings are review candidates, not confirmed vulnerabilities.",
		"files_scanned":       len(files),
		"findings":            findings,
		"counts":              gin.H{"severity": bySeverity, "by_kind": byKind, "total": len(findings)},
		"advisories_imported": len(advisories),
		"advisory_matches":    advisoryMatches,
		"generated_at":        platform.Now(),
		"limitations": []string{
			"Regular expressions and a character-entropy threshold catch common credential shapes; they cannot prove whether a value is live.",
			"Matched secret literals are redacted and never stored in findings or returned here.",
			"Dangerous-construct rules point to review locations; they do not establish exploitability.",
			"Advisory matching only uses records an operator imported into this organization; check the import timestamps before relying on them.",
			"Files under node_modules/, vendor/, dist/, generated binaries and files larger than 900 KB are skipped.",
		},
	})
}

// handleListAdvisories lists operator-imported advisory records for the
// organization that owns a workspace.
func (s *Server) handleListAdvisories(c *gin.Context) {
	workspaceID := c.Param("id")
	if _, err := s.store.WorkspaceRole(c.Request.Context(), workspaceID, userID(c)); err != nil {
		fail(c, http.StatusForbidden, "forbidden", "You are not a member of this workspace.")
		return
	}
	orgIDValue, err := s.store.WorkspaceOrgID(c.Request.Context(), workspaceID)
	if err != nil {
		fail(c, http.StatusNotFound, "not_found", "Workspace not found.")
		return
	}
	list, err := s.store.ListOSVAdvisories(c.Request.Context(), orgIDValue)
	if err != nil {
		fail(c, http.StatusInternalServerError, "load_failed", "Could not load imported advisories.")
		return
	}
	ok(c, gin.H{
		"advisories": list,
		"count":      len(list),
		"notice":     "These are operator-imported advisory records with their original import timestamps. They are not a live vulnerability feed.",
	})
}

// handleImportAdvisories imports explicit advisory records into the
// organization. Workspace owners and admins only, bounded in batch size and
// field length, and every record keeps its import time.
func (s *Server) handleImportAdvisories(c *gin.Context) {
	workspaceID := c.Param("id")
	ctx := c.Request.Context()
	role, err := s.store.WorkspaceRole(ctx, workspaceID, userID(c))
	if err != nil {
		fail(c, http.StatusForbidden, "forbidden", "You are not a member of this workspace.")
		return
	}
	if role != "owner" && role != "admin" {
		fail(c, http.StatusForbidden, "forbidden", "Only workspace owners or admins can import advisory records.")
		return
	}
	orgIDValue, err := s.store.WorkspaceOrgID(ctx, workspaceID)
	if err != nil {
		fail(c, http.StatusNotFound, "not_found", "Workspace not found.")
		return
	}
	var req struct {
		Advisories []models.OSVAdvisory `json:"advisories"`
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 1<<20)
	if err := c.ShouldBindJSON(&req); err != nil {
		fail(c, http.StatusBadRequest, "invalid_request", "Send {\"advisories\": [...]} as JSON (max 1 MiB).")
		return
	}
	if len(req.Advisories) == 0 {
		fail(c, http.StatusBadRequest, "invalid_request", "At least one advisory record is required.")
		return
	}
	if len(req.Advisories) > 500 {
		fail(c, http.StatusBadRequest, "too_many", "At most 500 advisory records can be imported in one request.")
		return
	}
	allowedEcosystems := map[string]bool{"npm": true, "pypi": true, "go": true, "crates.io": true, "rubygems": true}
	clean := make([]models.OSVAdvisory, 0, len(req.Advisories))
	for i, a := range req.Advisories {
		a.AdvisoryID = strings.TrimSpace(a.AdvisoryID)
		a.Ecosystem = strings.TrimSpace(a.Ecosystem)
		a.PackageName = strings.TrimSpace(a.PackageName)
		a.Summary = strings.TrimSpace(a.Summary)
		a.Severity = strings.ToLower(strings.TrimSpace(a.Severity))
		a.AffectedVersions = strings.TrimSpace(a.AffectedVersions)
		a.FixedVersion = strings.TrimSpace(a.FixedVersion)
		a.Source = strings.TrimSpace(a.Source)
		if a.PackageName == "" || a.Ecosystem == "" || a.AffectedVersions == "" {
			fail(c, http.StatusBadRequest, "invalid_advisory", fmt.Sprintf("Advisory %d needs ecosystem, package_name and affected_versions.", i+1))
			return
		}
		if !allowedEcosystems[strings.ToLower(a.Ecosystem)] {
			fail(c, http.StatusBadRequest, "invalid_advisory", fmt.Sprintf("Advisory %d has unsupported ecosystem %q; use npm, PyPI, Go, crates.io or RubyGems.", i+1, a.Ecosystem))
			return
		}
		if len(a.AdvisoryID) > 80 || len(a.PackageName) > 200 || len(a.Summary) > 600 || len(a.AffectedVersions) > 200 || len(a.FixedVersion) > 120 || len(a.Source) > 80 {
			fail(c, http.StatusBadRequest, "invalid_advisory", fmt.Sprintf("Advisory %d exceeds the field length limits.", i+1))
			return
		}
		if a.AdvisoryID == "" {
			a.AdvisoryID = "LOCAL-" + strconv.Itoa(i+1)
		}
		switch a.Severity {
		case "critical", "high", "medium", "low":
		default:
			a.Severity = "medium"
		}
		if a.Source == "" {
			a.Source = "osv-import"
		}
		if a.Source != "osv-import" && a.Source != "operator-import" {
			a.Source = "operator-import"
		}
		clean = append(clean, a)
	}
	imported, err := s.store.ImportOSVAdvisories(ctx, orgIDValue, userID(c), clean)
	if err != nil {
		fail(c, http.StatusInternalServerError, "save_failed", "Could not store the advisory records: "+err.Error())
		return
	}
	s.audit(c, "advisories.import", "organization", orgIDValue, auditJSON(map[string]any{
		"workspace": workspaceID, "records": imported,
	}))
	c.JSON(http.StatusCreated, gin.H{
		"imported":        imported,
		"organization_id": orgIDValue,
		"imported_at":     platform.Now(),
		"note":            "Advisory records are stored with their import time and matched deterministically against lockfiles. They are never presented as a live vulnerability feed.",
	})
}

// advisoryExport is a small deterministic JSON rendering used by clients that
// want the imported records as a file. Keeping this in the API avoids clients
// reconstructing timestamps.
func (s *Server) handleExportAdvisories(c *gin.Context) {
	workspaceID := c.Param("id")
	if _, err := s.store.WorkspaceRole(c.Request.Context(), workspaceID, userID(c)); err != nil {
		fail(c, http.StatusForbidden, "forbidden", "You are not a member of this workspace.")
		return
	}
	orgIDValue, err := s.store.WorkspaceOrgID(c.Request.Context(), workspaceID)
	if err != nil {
		fail(c, http.StatusNotFound, "not_found", "Workspace not found.")
		return
	}
	list, err := s.store.ListOSVAdvisories(c.Request.Context(), orgIDValue)
	if err != nil {
		fail(c, http.StatusInternalServerError, "load_failed", "Could not load imported advisories.")
		return
	}
	payload, _ := json.MarshalIndent(gin.H{
		"exported_at": platform.Now(),
		"notice":      "Operator-imported advisory records. Not a live vulnerability feed.",
		"advisories":  list,
	}, "", "  ")
	c.Header("Content-Disposition", `attachment; filename="leknowde-advisories.json"`)
	c.Data(http.StatusOK, "application/json", payload)
}
