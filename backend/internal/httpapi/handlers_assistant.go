package httpapi

import (
	"context"
	"net/http"
	"sort"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/leknowde/platform/backend/internal/assistant"
	"github.com/leknowde/platform/backend/internal/models"
	"github.com/leknowde/platform/backend/internal/retrieval"
	"github.com/leknowde/platform/backend/internal/supplychain"
)

// ---------------------------------------------------------------------------
// Assistant preferences
// ---------------------------------------------------------------------------

func (s *Server) handleGetAssistantPreferences(c *gin.Context) {
	prefs, err := s.store.GetAssistantPreferences(c.Request.Context(), userID(c))
	if err != nil {
		fail(c, http.StatusInternalServerError, "load_failed", "Could not load assistant preferences.")
		return
	}
	ok(c, gin.H{
		"preferences": prefs,
		"options": gin.H{
			"detail": []string{"concise", "balanced", "thorough"},
			"style":  []string{"technical", "mentor", "executive"},
		},
		"note": "Assistant preferences adjust detail, tone and optional focus for your account. They never relax the citation contract or repository access checks.",
	})
}

func (s *Server) handleSetAssistantPreferences(c *gin.Context) {
	var req struct {
		Detail string `json:"detail"`
		Style  string `json:"style"`
		Focus  string `json:"focus"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		fail(c, http.StatusBadRequest, "invalid_request", "Send a JSON object with detail, style and optional focus.")
		return
	}
	if len(req.Focus) > 400 {
		fail(c, http.StatusBadRequest, "invalid_request", "Focus is limited to 400 characters.")
		return
	}
	saved, err := s.store.SetAssistantPreferences(c.Request.Context(), userID(c), models.AssistantPreferences{
		Detail: req.Detail, Style: req.Style, Focus: req.Focus,
	})
	if err != nil {
		fail(c, http.StatusInternalServerError, "save_failed", "Could not save assistant preferences.")
		return
	}
	s.audit(c, "assistant.preferences", "user", userID(c), auditJSON(map[string]any{
		"detail": saved.Detail, "style": saved.Style, "has_focus": saved.Focus != "",
	}))
	ok(c, gin.H{"preferences": saved, "note": "Assistant preferences saved."})
}

// ---------------------------------------------------------------------------
// Repository profile & README context for the assistant
// ---------------------------------------------------------------------------

// buildRepositoryProfile assembles the indexed repository profile used for
// personalisation and repository/GitHub-style questions. Values come only from
// the repository record and indexed file list; nothing is fetched live.
func (s *Server) buildRepositoryProfile(ctx context.Context, repo models.Repository, branch string) assistant.RepositoryProfile {
	stats, _ := s.store.RepoStats(ctx, repo.ID, branch)
	profile := assistant.RepositoryProfile{
		FullName:      repo.FullName,
		Provider:      repo.Provider,
		Branch:        branch,
		Description:   repo.Description,
		Language:      repo.Language,
		Languages:     stats.Languages,
		FileCount:     stats.Files,
		SymbolCount:   stats.Symbols,
		PathScope:     repo.PathScope,
		HTMLURL:       repo.HTMLURL,
		Visibility:    repo.Visibility,
		DefaultBranch: repo.DefaultBranch,
		IndexedCommit: repo.LastIndexedCommit,
		LastIndexedAt: repo.LastIndexedAt,
		IsDemo:        repo.IsDemo,
		Owner:         repo.Owner,
	}
	if files, err := s.store.ListFilePaths(ctx, repo.ID, branch); err == nil {
		top := map[string]bool{}
		manifests := []string{}
		readmeRank := 99
		readmePath := ""
		for _, f := range files {
			p := strings.Trim(strings.ReplaceAll(f.Path, "\\", "/"), "/")
			if p == "" {
				continue
			}
			if i := strings.Index(p, "/"); i >= 0 {
				top[p[:i]+"/"] = true
			} else {
				top[p] = true
			}
			if supplychain.IsManifest(p) && len(manifests) < 20 {
				manifests = append(manifests, p)
			}
			lower := strings.ToLower(p)
			base := lower
			if i := strings.LastIndex(lower, "/"); i >= 0 {
				base = lower[i+1:]
			}
			if base == "readme.md" || base == "readme" || base == "readme.txt" || base == "readme.rst" || base == "readme.markdown" {
				rank := 2
				if strings.Count(p, "/") == 0 {
					rank = 0
				}
				if base == "readme.md" {
					rank--
				}
				if rank < readmeRank || (rank == readmeRank && p < readmePath) {
					readmeRank = rank
					readmePath = p
				}
			}
		}
		profile.ReadmePath = readmePath
		profile.ManifestFiles = manifests
		entries := make([]string, 0, len(top))
		for e := range top {
			entries = append(entries, e)
		}
		sort.Strings(entries)
		if len(entries) > 40 {
			entries = entries[:40]
		}
		profile.TopLevelEntries = entries
	}
	return profile
}

// readmeEvidence returns one bounded README evidence chunk for repository
// overview/metadata questions. The path is a real indexed file path, so the
// citation contract can validate references to it.
func (s *Server) readmeEvidence(ctx context.Context, repoID, branch, readmePath string) (models.Evidence, bool) {
	if readmePath == "" {
		return models.Evidence{}, false
	}
	file, err := s.store.GetFile(ctx, repoID, branch, readmePath)
	if err != nil || strings.TrimSpace(file.Content) == "" {
		return models.Evidence{}, false
	}
	content := file.Content
	if len(content) > 1800 {
		content = content[:1800]
	}
	lines := strings.Count(content, "\n") + 1
	if lines < 1 {
		lines = 1
	}
	return models.Evidence{
		FilePath:  file.Path,
		StartLine: 1,
		EndLine:   lines,
		Snippet:   content,
		Kind:      "repository_readme",
		Reason:    "README content indexed for repository overview and metadata questions",
	}, true
}

// mergeProfileEvidence adds README evidence when the whole repository is in
// scope and the retrieved set does not already include it. It keeps the
// evidence limit and updates the reported files/budget accordingly.
func mergeProfileEvidence(found *retrieval.Result, ev models.Evidence, limit int) bool {
	if limit <= 0 {
		limit = 10
	}
	for _, existing := range found.Evidence {
		if existing.FilePath == ev.FilePath {
			return false
		}
	}
	if len(found.Evidence) >= limit {
		found.Evidence = found.Evidence[:limit-1]
	}
	found.Evidence = append(found.Evidence, ev)
	seen := map[string]bool{}
	found.Files = []string{}
	for _, e := range found.Evidence {
		if !seen[e.FilePath] {
			seen[e.FilePath] = true
			found.Files = append(found.Files, e.FilePath)
		}
	}
	found.Budget.EvidenceSupplied = len(found.Evidence)
	tokens := 0
	for _, e := range found.Evidence {
		tokens += (len(e.Snippet) + 3) / 4
	}
	found.Budget.ApproxTokens = tokens
	if found.Strategy == "" || found.Strategy == "no-match" {
		found.Strategy = "hybrid:readme+lexical (rrf)"
	}
	return true
}

// assistantCapabilities reports honestly whether a model and neural embeddings
// are configured. It uses a short bounded status call so a slow AI service does
// not stall a chat request.
func (s *Server) assistantCapabilities(ctx context.Context, profile assistant.RepositoryProfile) map[string]any {
	hasLLM := false
	hasNeural := false
	if s.ai != nil {
		callCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
		defer cancel()
		if status, err := s.ai.Status(callCtx); err == nil {
			hasLLM = status.LLM.Configured
			hasNeural = strings.EqualFold(status.Embeddings.Mode, "neural")
		}
	}
	return assistant.Capabilities(hasLLM, hasNeural, profile)
}

// handleAssistantCapabilities exposes the same capabilities and repository
// profile that a chat response carries, so the panel can state the assistant's
// limits before the first question is asked.
func (s *Server) handleAssistantCapabilities(c *gin.Context) {
	repo, okRepo := s.requireRepository(c)
	if !okRepo {
		return
	}
	ctx := c.Request.Context()
	branch := branchOrDefault(c, repo)
	profile := s.buildRepositoryProfile(ctx, repo, branch)
	ok(c, gin.H{
		"capabilities":         s.assistantCapabilities(ctx, profile),
		"repository_profile":   profile,
		"repository_id":        repo.ID,
		"branch":               branch,
		"personalisation_note": "Capabilities describe what this deployment can answer. They are derived from configuration and the indexed snapshot, not from a model claim.",
	})
}
