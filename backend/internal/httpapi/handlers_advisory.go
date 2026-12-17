package httpapi

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/leknowde/platform/backend/internal/models"
	"github.com/leknowde/platform/backend/internal/platform"
	"github.com/leknowde/platform/backend/internal/store"
)

var allowedAdvisoryEcosystems = map[string]bool{
	"npm": true, "pypi": true, "go": true, "crates.io": true, "rubygems": true,
}

// validateAdvisoryRecords normalises and bounds operator-imported advisory
// records. The same validation is used by import and replace so both paths
// enforce identical limits.
func validateAdvisoryRecords(input []models.OSVAdvisory) ([]models.OSVAdvisory, string) {
	if len(input) > 500 {
		return nil, "At most 500 advisory records can be submitted in one request."
	}
	clean := make([]models.OSVAdvisory, 0, len(input))
	for i, a := range input {
		a.ID = ""
		a.ImportedBy = ""
		a.ImportedAt = ""
		a.AdvisoryID = strings.TrimSpace(a.AdvisoryID)
		a.Ecosystem = strings.TrimSpace(a.Ecosystem)
		a.PackageName = strings.TrimSpace(a.PackageName)
		a.Summary = strings.TrimSpace(a.Summary)
		a.Severity = strings.ToLower(strings.TrimSpace(a.Severity))
		a.AffectedVersions = strings.TrimSpace(a.AffectedVersions)
		a.FixedVersion = strings.TrimSpace(a.FixedVersion)
		a.Source = strings.TrimSpace(a.Source)
		if a.PackageName == "" || a.Ecosystem == "" || a.AffectedVersions == "" {
			return nil, fmt.Sprintf("Advisory %d needs ecosystem, package_name and affected_versions.", i+1)
		}
		if !allowedAdvisoryEcosystems[strings.ToLower(a.Ecosystem)] {
			return nil, fmt.Sprintf("Advisory %d has unsupported ecosystem %q; use npm, PyPI, Go, crates.io or RubyGems.", i+1, a.Ecosystem)
		}
		// Normalise ecosystem casing to the canonical values used by manifests.
		switch strings.ToLower(a.Ecosystem) {
		case "npm":
			a.Ecosystem = "npm"
		case "pypi":
			a.Ecosystem = "PyPI"
		case "go":
			a.Ecosystem = "Go"
		case "crates.io":
			a.Ecosystem = "crates.io"
		case "rubygems":
			a.Ecosystem = "RubyGems"
		}
		if len(a.AdvisoryID) > 80 || len(a.PackageName) > 200 || len(a.Summary) > 600 || len(a.AffectedVersions) > 200 || len(a.FixedVersion) > 120 || len(a.Source) > 80 {
			return nil, fmt.Sprintf("Advisory %d exceeds the field length limits (advisory_id 80, package_name 200, summary 600, affected_versions 200, fixed_version 120, source 80).", i+1)
		}
		if a.AdvisoryID == "" {
			a.AdvisoryID = fmt.Sprintf("LOCAL-%d", i+1)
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
	return clean, ""
}

// advisoryWorkspace resolves the workspace and organization for advisory
// management endpoints, enforcing membership and optionally owner/admin role.
func (s *Server) advisoryWorkspace(c *gin.Context, requireAdmin bool) (workspaceID, org string, role string, ok bool) {
	workspaceID = c.Param("id")
	ctx := c.Request.Context()
	role, err := s.store.WorkspaceRole(ctx, workspaceID, userID(c))
	if err != nil {
		fail(c, http.StatusForbidden, "forbidden", "You are not a member of this workspace.")
		return "", "", "", false
	}
	if requireAdmin && role != "owner" && role != "admin" {
		fail(c, http.StatusForbidden, "forbidden", "Only workspace owners or admins can manage advisory records.")
		return "", "", "", false
	}
	org, err = s.store.WorkspaceOrgID(ctx, workspaceID)
	if err != nil {
		fail(c, http.StatusNotFound, "not_found", "Workspace not found.")
		return "", "", "", false
	}
	return workspaceID, org, role, true
}

// handleDeleteAdvisory removes one imported advisory record by row id or
// advisory_id and records the deletion in advisory history.
func (s *Server) handleDeleteAdvisory(c *gin.Context) {
	workspaceID, org, _, allowed := s.advisoryWorkspace(c, true)
	if !allowed {
		return
	}
	identifier := strings.TrimSpace(c.Param("advisoryID"))
	deleted, err := s.store.DeleteOSVAdvisory(c.Request.Context(), org, userID(c), identifier)
	if err != nil {
		if err == store.ErrNotFound {
			fail(c, http.StatusNotFound, "not_found", "Advisory record not found in this organization.")
			return
		}
		fail(c, http.StatusInternalServerError, "delete_failed", "Could not delete the advisory record.")
		return
	}
	s.audit(c, "advisories.delete", "organization", org, auditJSON(map[string]any{
		"workspace": workspaceID, "advisory_id": deleted.AdvisoryID, "ecosystem": deleted.Ecosystem, "package": deleted.PackageName,
	}))
	ok(c, gin.H{
		"deleted":         deleted,
		"advisory_id":     deleted.AdvisoryID,
		"note":            "Advisory record removed. Existing risk reports will reflect the change on the next scan.",
		"workspace":       workspaceID,
		"organization_id": org,
	})
}

// handleReplaceAdvisories replaces the organization's full imported advisory
// set in one transaction. An empty array clears all imported records.
func (s *Server) handleReplaceAdvisories(c *gin.Context) {
	workspaceID, org, _, allowed := s.advisoryWorkspace(c, true)
	if !allowed {
		return
	}
	ctx := c.Request.Context()
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 1<<20)
	raw, err := c.GetRawData()
	if err != nil || len(raw) == 0 {
		fail(c, http.StatusBadRequest, "invalid_request", "Send a JSON object {\"advisories\": [...]} (max 1 MiB).")
		return
	}
	var records []models.OSVAdvisory
	var wrapper struct {
		Advisories []models.OSVAdvisory `json:"advisories"`
	}
	if err := json.Unmarshal(raw, &wrapper); err == nil && wrapper.Advisories != nil {
		records = wrapper.Advisories
	} else if err := json.Unmarshal(raw, &records); err != nil {
		fail(c, http.StatusBadRequest, "invalid_request", "Send a JSON object {\"advisories\": [...]} or a JSON array of advisory records (max 1 MiB).")
		return
	}
	if len(records) > 500 {
		fail(c, http.StatusBadRequest, "too_many", "At most 500 advisory records can be stored in one replace request.")
		return
	}
	clean, validationErr := validateAdvisoryRecords(records)
	if validationErr != "" {
		fail(c, http.StatusBadRequest, "invalid_advisory", validationErr)
		return
	}
	replaced, err := s.store.ReplaceOSVAdvisories(ctx, org, userID(c), clean)
	if err != nil {
		fail(c, http.StatusInternalServerError, "save_failed", "Could not replace the advisory records: "+err.Error())
		return
	}
	s.audit(c, "advisories.replace", "organization", org, auditJSON(map[string]any{
		"workspace": workspaceID, "records": replaced,
	}))
	ok(c, gin.H{
		"replaced":        replaced,
		"organization_id": org,
		"workspace":       workspaceID,
		"replaced_at":     platform.Now(),
		"note":            "The organization's imported advisory set was replaced transactionally. Existing risk reports reflect the change on the next scan; these records are still operator-imported data, not a live feed.",
	})
}

// handleAdvisoryHistory returns the import/replace/delete audit trail for the
// organization's advisory set.
func (s *Server) handleAdvisoryHistory(c *gin.Context) {
	_, org, _, allowed := s.advisoryWorkspace(c, false)
	if !allowed {
		return
	}
	history, err := s.store.ListAdvisoryHistory(c.Request.Context(), org, 50)
	if err != nil {
		fail(c, http.StatusInternalServerError, "load_failed", "Could not load advisory history.")
		return
	}
	ok(c, gin.H{
		"history": history,
		"count":   len(history),
		"notice":  "History records operator import, replace and delete operations on this organization's local advisory set.",
	})
}

// handleAdvisoryFormat documents the exact accepted import/replace format and
// matching semantics so operators do not have to guess.
func (s *Server) handleAdvisoryFormat(c *gin.Context) {
	_, org, _, allowed := s.advisoryWorkspace(c, false)
	if !allowed {
		return
	}
	example := gin.H{
		"advisories": []gin.H{{
			"advisory_id":       "GHSA-xxxx-xxxx-xxxx",
			"ecosystem":         "npm",
			"package_name":      "left-pad",
			"summary":           "Short human-readable explanation of the imported advisory.",
			"severity":          "high",
			"affected_versions": "<1.3.1",
			"fixed_version":     "1.3.1",
			"source":            "operator-import",
		}},
	}
	ok(c, gin.H{
		"organization_id": org,
		"content_type":    "application/json",
		"max_body_bytes":  1 << 20,
		"max_records":     500,
		"endpoints": gin.H{
			"import":  "POST /api/v1/workspaces/:id/advisories/import",
			"replace": "PUT /api/v1/workspaces/:id/advisories",
			"delete":  "DELETE /api/v1/workspaces/:id/advisories/:advisoryID",
			"list":    "GET /api/v1/workspaces/:id/advisories",
			"history": "GET /api/v1/workspaces/:id/advisories/history",
			"export":  "GET /api/v1/workspaces/:id/advisories/export",
			"format":  "GET /api/v1/workspaces/:id/advisories/format",
		},
		"required_fields": []string{"ecosystem", "package_name", "affected_versions"},
		"optional_fields": []string{"advisory_id", "summary", "severity", "fixed_version", "source"},
		"field_limits": gin.H{
			"advisory_id": 80, "ecosystem": 40, "package_name": 200, "summary": 600,
			"affected_versions": 200, "fixed_version": 120, "source": 80,
		},
		"allowed_ecosystems": []string{"npm", "PyPI", "Go", "crates.io", "RubyGems"},
		"allowed_severities": []string{"critical", "high", "medium", "low"},
		"severity_default":   "medium",
		"source_values":      []string{"osv-import", "operator-import"},
		"source_rule":        "Unknown source values are normalised to operator-import.",
		"advisory_id_rule":   "Missing advisory_id values are assigned LOCAL-<row> for the request.",
		"affected_versions_syntax": gin.H{
			"description": "Comma-separated comparator clauses; all clauses must hold. Unparseable clauses never match.",
			"supported":   []string{"<1.2.3", "<=1.2.3", ">1.2.3", ">=1.2.3", "=1.2.3", "1.2.x (prefix wildcard)", "*"},
			"example":     ">=1.0.0, <1.4.0",
		},
		"matching": "Exact case-insensitive ecosystem and package-name match against dependencies parsed from supported lockfiles, then version comparator evaluation. Advisory records are stored with imported_at and imported_by; LeKnowde never queries a live vulnerability feed.",
		"example":  example,
		"notice":   "Replace sends the complete desired advisory set for the organization; import upserts records by (advisory_id, ecosystem, package_name).",
	})
}
