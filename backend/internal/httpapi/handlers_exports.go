package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/leknowde/platform/backend/internal/check"
	"github.com/leknowde/platform/backend/internal/models"
	"github.com/leknowde/platform/backend/internal/platform"
	"github.com/leknowde/platform/backend/internal/risk"
	"github.com/leknowde/platform/backend/internal/store"
	"github.com/leknowde/platform/backend/internal/supplychain"
)

// riskScan executes the deterministic pattern scan and imported-advisory
// matching for one indexed repository branch. It is shared by the JSON report
// and the SARIF/CI exports so all three describe the same snapshot.
func (s *Server) riskScan(ctx context.Context, repo models.Repository, branch string, files []store.TextFile) ([]models.Finding, int, int) {
	findings := risk.ScanFiles(files)
	advisories, aerr := s.store.AdvisoriesForRepository(ctx, repo.ID)
	advisoryMatches := 0
	if aerr == nil && len(advisories) > 0 {
		inventory := supplychain.BuildInventory(manifestSources(files))
		matches := supplychain.MatchAdvisories(inventory, advisories)
		advisoryMatches = len(matches)
		findings = append(findings, risk.AdvisoryFindings(matches)...)
	}
	return findings, len(advisories), advisoryMatches
}

// handleRiskExport renders the pattern-based risk scan as SARIF 2.1.0 or as a
// CI-friendly JSON envelope. Both keep the pattern-based-scan label and
// redaction guarantees of the JSON report.
func (s *Server) handleRiskExport(c *gin.Context) {
	repo, okRepo := s.requireRepository(c)
	if !okRepo {
		return
	}
	ctx := c.Request.Context()
	format := strings.ToLower(strings.TrimSpace(c.DefaultQuery("format", "sarif")))
	if format != "sarif" && format != "json" {
		fail(c, http.StatusBadRequest, "invalid_format", "format must be sarif or json.")
		return
	}
	branch := branchOrDefault(c, repo)
	files, err := s.textFilesForScope(ctx, repo.ID, branch)
	if err != nil {
		fail(c, http.StatusInternalServerError, "load_failed", "Could not load indexed files.")
		return
	}
	findings, imported, matches := s.riskScan(ctx, repo, branch, files)
	meta := risk.ExportMeta{
		Repository: repo.FullName, RepositoryID: repo.ID, Branch: branch, PathScope: repo.PathScope,
		GeneratedAt: platform.Now(), FilesScanned: len(files), AdvisoriesImported: imported, AdvisoryMatches: matches,
	}
	var doc map[string]any
	ext, contentType := "sarif", "application/sarif+json"
	if format == "json" {
		doc = risk.CIJSON(meta, findings)
		ext, contentType = "json", "application/json"
	} else {
		doc = risk.SARIF(meta, findings)
	}
	raw, err := json.MarshalIndent(doc, "", "  ")
	if err != nil {
		fail(c, http.StatusInternalServerError, "encode_failed", "Could not encode the risk export.")
		return
	}
	filename := safeDownloadName(repo.FullName) + "-risk." + ext
	s.audit(c, "risk.export", "repository", repo.ID, auditJSON(map[string]any{
		"format": format, "findings": len(findings), "branch": branch,
	}))
	c.Header("Content-Disposition", `attachment; filename="`+filename+`"`)
	c.Header("X-LEKnowde-Method", "pattern-based scan + imported-advisory match; not full SAST")
	c.Data(http.StatusOK, contentType, raw)
}

// storedRunResult parses the stored JSON result of a policy run.
func storedRunResult(run models.PolicyRun) (check.Result, error) {
	var result check.Result
	err := json.Unmarshal([]byte(run.Result), &result)
	return result, err
}

// handlePolicyRunExport renders a stored guardrail run as SARIF 2.1.0 or JSON.
func (s *Server) handlePolicyRunExport(c *gin.Context) {
	repo, okRepo := s.requireRepository(c)
	if !okRepo {
		return
	}
	ctx := c.Request.Context()
	format := strings.ToLower(strings.TrimSpace(c.DefaultQuery("format", "sarif")))
	if format != "sarif" && format != "json" {
		fail(c, http.StatusBadRequest, "invalid_format", "format must be sarif or json.")
		return
	}
	policy, err := s.store.GetRepositoryPolicy(ctx, orgID(c), repo.ID, c.Param("policyID"))
	if err != nil {
		fail(c, http.StatusNotFound, "not_found", "Policy not found.")
		return
	}
	run, err := s.store.GetPolicyRun(ctx, orgID(c), repo.ID, c.Param("runID"))
	if err != nil {
		if err == store.ErrNotFound {
			fail(c, http.StatusNotFound, "not_found", "Run not found.")
			return
		}
		fail(c, http.StatusInternalServerError, "load_failed", "Could not load the run.")
		return
	}
	if run.PolicyID != policy.ID {
		fail(c, http.StatusNotFound, "not_found", "Run not found for this policy.")
		return
	}
	result, err := storedRunResult(run)
	if err != nil {
		fail(c, http.StatusInternalServerError, "invalid_run", "The stored run result could not be decoded.")
		return
	}
	meta := check.ExportMeta{
		RepositoryFullName: repo.FullName, RepositoryID: repo.ID, Branch: run.Branch, CommitSHA: run.CommitSHA,
		PolicyID: policy.ID, PolicyName: policy.Name, RunID: run.ID, Source: "stored-policy-run",
		GeneratedAt: run.CreatedAt,
	}
	if meta.GeneratedAt == "" {
		meta.GeneratedAt = result.GeneratedAt
	}
	var doc map[string]any
	ext, contentType := "sarif", "application/sarif+json"
	if format == "json" {
		doc = check.CIJSON(meta, result)
		ext, contentType = "json", "application/json"
	} else {
		doc = check.SARIF(result)
	}
	raw, err := json.MarshalIndent(doc, "", "  ")
	if err != nil {
		fail(c, http.StatusInternalServerError, "encode_failed", "Could not encode the run export.")
		return
	}
	filename := safeDownloadName(repo.FullName+"-"+policy.Name+"-"+run.ID[:minInt(len(run.ID), 8)]) + "-guardrail." + ext
	s.audit(c, "policy.run.export", "repository", repo.ID, auditJSON(map[string]any{
		"format": format, "policy": policy.ID, "run": run.ID,
	}))
	c.Header("Content-Disposition", `attachment; filename="`+filename+`"`)
	c.Header("X-LEKnowde-Method", "deterministic guardrail gate over indexed snapshot")
	c.Data(http.StatusOK, contentType, raw)
}

func minInt(a, b int) int {
	if a < b {
		return a
	}
	return b
}
