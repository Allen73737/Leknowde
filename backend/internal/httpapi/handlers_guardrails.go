package httpapi

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/leknowde/platform/backend/internal/check"
	"github.com/leknowde/platform/backend/internal/models"
	"github.com/leknowde/platform/backend/internal/store"
)

// policyView exposes the stored config as a JSON object rather than an escaped
// string, and folds in the newest run so the list needs one request.
type policyView struct {
	models.RepositoryPolicy
	ConfigJSON json.RawMessage   `json:"config"`
	LatestRun  *models.PolicyRun `json:"latest_run,omitempty"`
	RunCount   int               `json:"run_count"`
}

type policyRunView struct {
	models.PolicyRun
	Result json.RawMessage `json:"result,omitempty"`
}

func newPolicyView(p models.RepositoryPolicy, latest *models.PolicyRun, runCount int) policyView {
	view := policyView{RepositoryPolicy: p, ConfigJSON: json.RawMessage(p.Config), RunCount: runCount}
	if latest != nil {
		view.LatestRun = latest
	}
	return view
}

var allowedFailOn = map[string]bool{
	"none": true, "info": true, "low": true, "medium": true, "high": true, "critical": true,
}

var allowedSeverity = map[string]bool{
	"info": true, "low": true, "medium": true, "high": true, "critical": true,
}

// decodePolicy parses the shared policy document and enforces the bounds the
// UI and CLI both rely on. Bounds are deliberately generous: the goal is to
// reject malformed or pathological input, not to second-guess a team's gate.
func decodePolicy(raw []byte) (check.Config, error) {
	cfg, err := check.ParseConfig(raw)
	if err != nil {
		return cfg, errors.New("policy is not valid JSON for a fitness policy")
	}
	cfg.FailOn = strings.ToLower(strings.TrimSpace(cfg.FailOn))
	if cfg.FailOn == "" {
		cfg.FailOn = "high"
	}
	if !allowedFailOn[cfg.FailOn] {
		return cfg, errors.New("fail_on must be one of none, info, low, medium, high or critical")
	}
	if cfg.MinHealth < 0 || cfg.MinHealth > 100 {
		return cfg, errors.New("min_health must be between 0 and 100")
	}
	if cfg.MaxCycles < -1 || cfg.MaxCycles > 500 {
		return cfg, errors.New("max_cycles must be -1 (unlimited) or between 0 and 500")
	}
	if cfg.MaxModuleFanout < 0 || cfg.MaxModuleFanout > 1000 {
		return cfg, errors.New("max_module_fanout must be between 0 and 1000")
	}
	if cfg.MinBusFactor < 0 || cfg.MinBusFactor > 100 {
		return cfg, errors.New("min_bus_factor must be between 0 and 100")
	}
	if len(cfg.MaxFindings) > len(allowedSeverity) {
		return cfg, errors.New("max_findings may only contain info, low, medium, high and critical")
	}
	findings := map[string]int{}
	for severity, limit := range cfg.MaxFindings {
		severity = strings.ToLower(strings.TrimSpace(severity))
		if !allowedSeverity[severity] {
			return cfg, errors.New("max_findings keys must be finding severities")
		}
		if limit < 0 || limit > 100000 {
			return cfg, errors.New("max_findings values must be between 0 and 100000")
		}
		findings[severity] = limit
	}
	cfg.MaxFindings = findings

	if len(cfg.ForbiddenDependencies) > 30 {
		return cfg, errors.New("at most 30 forbidden dependencies can be declared")
	}
	deps := make([]check.ForbiddenDependency, 0, len(cfg.ForbiddenDependencies))
	for _, dep := range cfg.ForbiddenDependencies {
		dep.From = strings.TrimSpace(dep.From)
		dep.To = strings.TrimSpace(dep.To)
		dep.Reason = strings.TrimSpace(dep.Reason)
		if dep.From == "" || dep.To == "" {
			return cfg, errors.New("each forbidden dependency needs both a from and a to pattern")
		}
		if len(dep.From) > 200 || len(dep.To) > 200 || len(dep.Reason) > 300 {
			return cfg, errors.New("forbidden dependency patterns are limited to 200 characters and reasons to 300")
		}
		deps = append(deps, dep)
	}
	cfg.ForbiddenDependencies = deps

	if len(cfg.IgnorePaths) > 50 {
		return cfg, errors.New("at most 50 ignored paths can be declared")
	}
	paths := make([]string, 0, len(cfg.IgnorePaths))
	for _, path := range cfg.IgnorePaths {
		path = strings.TrimSpace(path)
		if path == "" {
			continue
		}
		if len(path) > 300 {
			return cfg, errors.New("ignored paths are limited to 300 characters")
		}
		paths = append(paths, path)
	}
	cfg.IgnorePaths = paths

	if len(cfg.LicenseAllow) > 40 || len(cfg.LicenseDeny) > 40 {
		return cfg, errors.New("at most 40 licence patterns can be declared in an allow or deny list")
	}
	cleanLicenses := func(list []string) ([]string, error) {
		out := make([]string, 0, len(list))
		seen := map[string]bool{}
		for _, item := range list {
			item = strings.TrimSpace(item)
			if item == "" {
				continue
			}
			if len(item) > 100 {
				return nil, errors.New("licence patterns are limited to 100 characters")
			}
			key := strings.ToLower(item)
			if seen[key] {
				continue
			}
			seen[key] = true
			out = append(out, item)
		}
		return out, nil
	}
	allow, err := cleanLicenses(cfg.LicenseAllow)
	if err != nil {
		return cfg, err
	}
	deny, err := cleanLicenses(cfg.LicenseDeny)
	if err != nil {
		return cfg, err
	}
	cfg.LicenseAllow = allow
	cfg.LicenseDeny = deny
	return cfg, nil
}

func (s *Server) handleListPolicies(c *gin.Context) {
	repo, okRepo := s.requireRepository(c)
	if !okRepo {
		return
	}
	ctx := c.Request.Context()
	policies, err := s.store.ListRepositoryPolicies(ctx, orgID(c), repo.ID)
	if err != nil {
		fail(c, http.StatusInternalServerError, "load_failed", "Could not load guardrail policies.")
		return
	}
	views := make([]policyView, 0, len(policies))
	for _, policy := range policies {
		runs, runErr := s.store.ListPolicyRuns(ctx, orgID(c), repo.ID, policy.ID, 1)
		var latest *models.PolicyRun
		if runErr == nil && len(runs) > 0 {
			latest = &runs[0]
		}
		count, _ := s.store.CountPolicyRuns(ctx, orgID(c), repo.ID, policy.ID)
		views = append(views, newPolicyView(policy, latest, count))
	}
	ok(c, gin.H{"repository": repo, "branch": repo.DefaultBranch, "policies": views})
}

func (s *Server) handleGetPolicy(c *gin.Context) {
	repo, okRepo := s.requireRepository(c)
	if !okRepo {
		return
	}
	policy, err := s.store.GetRepositoryPolicy(c.Request.Context(), orgID(c), repo.ID, c.Param("policyID"))
	if err != nil {
		if err == store.ErrNotFound {
			fail(c, http.StatusNotFound, "not_found", "Policy not found.")
			return
		}
		fail(c, http.StatusInternalServerError, "load_failed", "Could not load the policy.")
		return
	}
	ok(c, gin.H{"policy": newPolicyView(policy, nil, 0)})
}

func (s *Server) handleSavePolicy(c *gin.Context) {
	repo, okRepo := s.requireRepository(c)
	if !okRepo {
		return
	}
	var body struct {
		ID          string          `json:"id"`
		Name        string          `json:"name"`
		Description string          `json:"description"`
		Config      json.RawMessage `json:"config"`
	}
	if err := c.ShouldBindJSON(&body); err != nil {
		fail(c, http.StatusBadRequest, "invalid_request", "A name and a policy config object are required.")
		return
	}
	name := strings.TrimSpace(body.Name)
	if name == "" || len(name) > 80 {
		fail(c, http.StatusBadRequest, "invalid_request", "Policy name must be between 1 and 80 characters.")
		return
	}
	description := strings.TrimSpace(body.Description)
	if len(description) > 400 {
		fail(c, http.StatusBadRequest, "invalid_request", "Policy description is limited to 400 characters.")
		return
	}
	if len(body.Config) == 0 {
		fail(c, http.StatusBadRequest, "invalid_request", "A policy config object is required.")
		return
	}
	cfg, err := decodePolicy(body.Config)
	if err != nil {
		fail(c, http.StatusBadRequest, "invalid_policy", err.Error())
		return
	}
	canonical, err := json.Marshal(cfg)
	if err != nil {
		fail(c, http.StatusInternalServerError, "encode_failed", "Could not encode the policy.")
		return
	}
	ctx := c.Request.Context()
	record := models.RepositoryPolicy{
		ID:             strings.TrimSpace(body.ID),
		OrganizationID: orgID(c),
		RepositoryID:   repo.ID,
		Name:           name,
		Description:    description,
		Config:         string(canonical),
		CreatedBy:      userID(c),
	}
	var saved models.RepositoryPolicy
	if record.ID == "" {
		saved, err = s.store.SaveRepositoryPolicy(ctx, record)
	} else {
		saved, err = s.store.UpdateRepositoryPolicy(ctx, record)
	}
	if err != nil {
		switch {
		case errors.Is(err, store.ErrPolicyNameTaken):
			fail(c, http.StatusConflict, "name_taken", "A policy with this name already exists in the repository.")
		case errors.Is(err, store.ErrNotFound):
			fail(c, http.StatusNotFound, "not_found", "Policy not found.")
		default:
			fail(c, http.StatusInternalServerError, "save_failed", "Could not save the policy.")
		}
		return
	}
	s.audit(c, "policy.save", "repository", repo.ID, auditJSON(map[string]any{"policy": saved.ID, "name": saved.Name}))
	c.JSON(http.StatusOK, gin.H{"policy": newPolicyView(saved, nil, 0)})
}

func (s *Server) handleDeletePolicy(c *gin.Context) {
	repo, okRepo := s.requireRepository(c)
	if !okRepo {
		return
	}
	policyID := c.Param("policyID")
	err := s.store.DeleteRepositoryPolicy(c.Request.Context(), orgID(c), repo.ID, policyID)
	if err != nil {
		if err == store.ErrNotFound {
			fail(c, http.StatusNotFound, "not_found", "Policy not found.")
			return
		}
		fail(c, http.StatusInternalServerError, "delete_failed", "Could not delete the policy.")
		return
	}
	s.audit(c, "policy.delete", "repository", repo.ID, `{"policy":"`+policyID+`"}`)
	c.Status(http.StatusNoContent)
}

func (s *Server) handleRunPolicy(c *gin.Context) {
	repo, okRepo := s.requireRepository(c)
	if !okRepo {
		return
	}
	if repo.Status != "ready" {
		fail(c, http.StatusConflict, "not_indexed", "Index the repository before running a guardrail policy.")
		return
	}
	ctx := c.Request.Context()
	policy, err := s.store.GetRepositoryPolicy(ctx, orgID(c), repo.ID, c.Param("policyID"))
	if err != nil {
		if err == store.ErrNotFound {
			fail(c, http.StatusNotFound, "not_found", "Policy not found.")
			return
		}
		fail(c, http.StatusInternalServerError, "load_failed", "Could not load the policy.")
		return
	}
	cfg, err := decodePolicy([]byte(policy.Config))
	if err != nil {
		fail(c, http.StatusInternalServerError, "invalid_policy", "The stored policy is no longer valid: "+err.Error())
		return
	}
	branch := branchOrDefault(c, repo)
	result, err := check.Evaluate(ctx, s.store, repo, branch, cfg)
	if err != nil {
		fail(c, http.StatusInternalServerError, "check_failed", "Guardrail evaluation failed: "+err.Error())
		return
	}
	raw, err := json.Marshal(result)
	if err != nil {
		fail(c, http.StatusInternalServerError, "encode_failed", "Could not encode the result.")
		return
	}
	run, err := s.store.CreatePolicyRun(ctx, models.PolicyRun{
		OrganizationID: orgID(c),
		RepositoryID:   repo.ID,
		PolicyID:       policy.ID,
		Branch:         branch,
		CommitSHA:      repo.LastIndexedCommit,
		Verdict:        result.Verdict,
		Passed:         result.Passed,
		HealthScore:    result.Health.Score,
		HealthGrade:    result.Health.Grade,
		Violations:     len(result.Violations),
		Result:         string(raw),
		CreatedBy:      userID(c),
	})
	if err != nil {
		fail(c, http.StatusInternalServerError, "save_failed", "The policy ran but its history could not be saved.")
		return
	}
	s.audit(c, "policy.run", "repository", repo.ID, auditJSON(map[string]any{"policy": policy.ID, "verdict": result.Verdict, "violations": len(result.Violations)}))
	ok(c, gin.H{
		"policy": newPolicyView(policy, nil, 0),
		"run":    policyRunView{PolicyRun: run, Result: json.RawMessage(run.Result)},
	})
}

func (s *Server) handleListPolicyRuns(c *gin.Context) {
	repo, okRepo := s.requireRepository(c)
	if !okRepo {
		return
	}
	ctx := c.Request.Context()
	policy, err := s.store.GetRepositoryPolicy(ctx, orgID(c), repo.ID, c.Param("policyID"))
	if err != nil {
		fail(c, http.StatusNotFound, "not_found", "Policy not found.")
		return
	}
	runs, err := s.store.ListPolicyRuns(ctx, orgID(c), repo.ID, policy.ID, 30)
	if err != nil {
		fail(c, http.StatusInternalServerError, "load_failed", "Could not load run history.")
		return
	}
	count, _ := s.store.CountPolicyRuns(ctx, orgID(c), repo.ID, policy.ID)
	ok(c, gin.H{"policy": newPolicyView(policy, nil, count), "runs": runs})
}

func (s *Server) handleGetPolicyRun(c *gin.Context) {
	repo, okRepo := s.requireRepository(c)
	if !okRepo {
		return
	}
	run, err := s.store.GetPolicyRun(c.Request.Context(), orgID(c), repo.ID, c.Param("runID"))
	if err != nil {
		if err == store.ErrNotFound {
			fail(c, http.StatusNotFound, "not_found", "Run not found.")
			return
		}
		fail(c, http.StatusInternalServerError, "load_failed", "Could not load the run.")
		return
	}
	ok(c, gin.H{"run": policyRunView{PolicyRun: run, Result: json.RawMessage(run.Result)}})
}

// handleCheck runs an ad-hoc policy without saving it. It accepts the same
// document as the CLI, so a CI job can evaluate the exact file a team keeps in
// version control without creating a stored policy first.
func (s *Server) handleCheck(c *gin.Context) {
	repo, okRepo := s.requireRepository(c)
	if !okRepo {
		return
	}
	if repo.Status != "ready" {
		fail(c, http.StatusConflict, "not_indexed", "Index the repository before running a check.")
		return
	}
	raw, err := c.GetRawData()
	if err != nil || len(raw) == 0 {
		fail(c, http.StatusBadRequest, "invalid_request", "A policy document is required.")
		return
	}
	// Accept either the bare policy document or {"config": {...}}.
	var wrapper struct {
		Config json.RawMessage `json:"config"`
	}
	if err := json.Unmarshal(raw, &wrapper); err == nil && len(wrapper.Config) > 0 {
		raw = wrapper.Config
	}
	cfg, err := decodePolicy(raw)
	if err != nil {
		fail(c, http.StatusBadRequest, "invalid_policy", err.Error())
		return
	}
	branch := branchOrDefault(c, repo)
	result, err := check.Evaluate(c.Request.Context(), s.store, repo, branch, cfg)
	if err != nil {
		fail(c, http.StatusInternalServerError, "check_failed", "Check failed: "+err.Error())
		return
	}
	s.audit(c, "check.run", "repository", repo.ID, auditJSON(map[string]any{"verdict": result.Verdict, "violations": len(result.Violations)}))
	format := strings.ToLower(strings.TrimSpace(c.Query("format")))
	if format != "" {
		if format != "sarif" && format != "json" {
			fail(c, http.StatusBadRequest, "invalid_format", "format must be sarif or json.")
			return
		}
		meta := check.ExportMeta{
			RepositoryFullName: repo.FullName, RepositoryID: repo.ID, Branch: branch,
			CommitSHA: repo.LastIndexedCommit, Source: "ad-hoc-check", GeneratedAt: result.GeneratedAt,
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
			fail(c, http.StatusInternalServerError, "encode_failed", "Could not encode the check export.")
			return
		}
		filename := safeDownloadName(repo.FullName) + "-check." + ext
		c.Header("Content-Disposition", `attachment; filename="`+filename+`"`)
		c.Header("X-LEKnowde-Method", "deterministic guardrail gate over indexed snapshot")
		c.Data(http.StatusOK, contentType, raw)
		return
	}
	status := http.StatusOK
	if !result.Passed {
		status = http.StatusUnprocessableEntity
	}
	c.JSON(status, result)
}

// auditJSON keeps user-supplied names out of hand-built JSON metadata.
func auditJSON(value any) string {
	raw, err := json.Marshal(value)
	if err != nil {
		return "{}"
	}
	return string(raw)
}
