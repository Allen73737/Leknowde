package httpapi

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/leknowde/platform/backend/internal/auth"
	"github.com/leknowde/platform/backend/internal/platform"
	"github.com/leknowde/platform/backend/internal/store"
)

// ---------------------------------------------------------------------------
// Step-up authentication
// ---------------------------------------------------------------------------

// stepUpCutoff is the oldest password confirmation that still unlocks a
// destructive action. The window is configuration, not a client hint.
func (s *Server) stepUpCutoff() string {
	window := time.Duration(s.cfg.StepUpWindowMinutes) * time.Minute
	if window <= 0 {
		window = 30 * time.Minute
	}
	return platform.FormatTS(time.Now().Add(-window))
}

func (s *Server) recentAuth(c *gin.Context) bool {
	return s.store.SessionAuthenticatedWithin(c.Request.Context(), sessionID(c), s.stepUpCutoff())
}

// requireRecentAuth guards actions that cannot be undone from the interface:
// deleting a workspace or a repository. A stale session may still browse and
// read; it must confirm the password first.
func (s *Server) requireRecentAuth() gin.HandlerFunc {
	return func(c *gin.Context) {
		if s.recentAuth(c) {
			c.Next()
			return
		}
		fail(c, http.StatusForbidden, "reauth_required",
			"Confirm your password to continue. This protects changes that cannot be undone.")
		c.Abort()
	}
}

// handleReauth proves the password (and the second factor when enabled) again,
// then opens the step-up window for this session only.
func (s *Server) handleReauth(c *gin.Context) {
	var req struct {
		Password string `json:"password" binding:"required"`
		Code     string `json:"code"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		fail(c, http.StatusBadRequest, "invalid_request", "Enter your password to continue.")
		return
	}
	record, err := s.store.GetUserByID(c.Request.Context(), userID(c))
	if err != nil {
		fail(c, http.StatusUnauthorized, "invalid_session", "This account is no longer available.")
		return
	}
	if !auth.CheckPassword(record.PasswordHash, req.Password) {
		fail(c, http.StatusForbidden, "invalid_credentials", "Your password is not correct.")
		return
	}
	if record.TOTPEnabled {
		if strings.TrimSpace(req.Code) == "" {
			fail(c, http.StatusUnauthorized, "totp_required", "Enter the 6-digit code from your authenticator app.")
			return
		}
		valid, verr := s.verifySecondFactor(c, record, req.Code)
		if verr != nil || !valid {
			fail(c, http.StatusUnauthorized, "invalid_totp", "That code is not valid. Try the next one from your app.")
			return
		}
	}
	s.store.MarkSessionAuthenticated(c.Request.Context(), sessionID(c))
	s.audit(c, "user.step_up", "user", record.ID, "{}")
	ok(c, gin.H{"status": "confirmed", "window_minutes": s.cfg.StepUpWindowMinutes})
}

// ---------------------------------------------------------------------------
// Saved searches
// ---------------------------------------------------------------------------

func (s *Server) handleListSavedSearches(c *gin.Context) {
	workspaceID := c.Query("workspace_id")
	if workspaceID != "" {
		if role, err := s.store.WorkspaceRole(c.Request.Context(), workspaceID, userID(c)); err != nil || role == "" {
			fail(c, http.StatusNotFound, "not_found", "Workspace not found.")
			return
		}
	}
	items, err := s.store.ListSavedSearches(c.Request.Context(), userID(c), workspaceID)
	if err != nil {
		fail(c, http.StatusInternalServerError, "load_failed", "Could not load saved searches.")
		return
	}
	ok(c, gin.H{"searches": items})
}

func (s *Server) handleCreateSavedSearch(c *gin.Context) {
	var req struct {
		WorkspaceID  string `json:"workspace_id"`
		RepositoryID string `json:"repository_id"`
		Name         string `json:"name" binding:"required"`
		Query        string `json:"query" binding:"required"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		fail(c, http.StatusBadRequest, "invalid_request", "A name and query are required.")
		return
	}
	// A search saved from inside a repository inherits that repository's
	// workspace, so the caller does not have to know the workspace id.
	if req.RepositoryID != "" {
		repo, err := s.store.RepositoryForUser(c.Request.Context(), req.RepositoryID, userID(c))
		if err != nil {
			fail(c, http.StatusNotFound, "not_found", "Repository not found.")
			return
		}
		if req.WorkspaceID != "" && req.WorkspaceID != repo.WorkspaceID {
			fail(c, http.StatusBadRequest, "invalid_request", "The repository is not in that workspace.")
			return
		}
		req.WorkspaceID = repo.WorkspaceID
	}
	if req.WorkspaceID == "" {
		fail(c, http.StatusBadRequest, "invalid_request", "A workspace or repository is required.")
		return
	}
	if role, err := s.store.WorkspaceRole(c.Request.Context(), req.WorkspaceID, userID(c)); err != nil || role == "" {
		fail(c, http.StatusNotFound, "not_found", "Workspace not found.")
		return
	}
	if len(strings.TrimSpace(req.Name)) > 120 || len(strings.TrimSpace(req.Query)) > 500 {
		fail(c, http.StatusBadRequest, "invalid_request", "Keep the name under 120 and the query under 500 characters.")
		return
	}
	if strings.TrimSpace(req.Name) == "" || strings.TrimSpace(req.Query) == "" {
		fail(c, http.StatusBadRequest, "invalid_request", "A saved search needs a name and a query.")
		return
	}
	item, err := s.store.CreateSavedSearch(c.Request.Context(), userID(c), req.WorkspaceID, req.RepositoryID, req.Name, req.Query)
	if err != nil {
		fail(c, http.StatusInternalServerError, "save_failed", "Could not save the search.")
		return
	}
	s.audit(c, "search.save", "workspace", req.WorkspaceID, "{}")
	c.JSON(http.StatusCreated, item)
}

func (s *Server) handleDeleteSavedSearch(c *gin.Context) {
	err := s.store.DeleteSavedSearch(c.Request.Context(), userID(c), c.Param("id"))
	if errors.Is(err, store.ErrNotFound) {
		fail(c, http.StatusNotFound, "not_found", "Saved search not found.")
		return
	}
	if err != nil {
		fail(c, http.StatusInternalServerError, "delete_failed", "Could not delete the saved search.")
		return
	}
	s.audit(c, "search.delete", "saved_search", c.Param("id"), "{}")
	ok(c, gin.H{"status": "deleted"})
}

// ---------------------------------------------------------------------------
// Per-repository email subscriptions
// ---------------------------------------------------------------------------

func (s *Server) handleGetSubscription(c *gin.Context) {
	repo, okRepo := s.requireRepository(c)
	if !okRepo {
		return
	}
	sub, err := s.store.GetSubscription(c.Request.Context(), userID(c), repo.ID)
	if err != nil {
		fail(c, http.StatusInternalServerError, "load_failed", "Could not load email preferences.")
		return
	}
	ok(c, gin.H{"subscription": sub, "available_kinds": store.SubscriptionKinds, "email_ready": s.mail.Enabled()})
}

func (s *Server) handleSetSubscription(c *gin.Context) {
	repo, okRepo := s.requireRepository(c)
	if !okRepo {
		return
	}
	var req struct {
		EmailImmediate bool     `json:"email_immediate"`
		EmailDigest    bool     `json:"email_digest"`
		Kinds          []string `json:"kinds"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		fail(c, http.StatusBadRequest, "invalid_request", "Invalid email preference payload.")
		return
	}
	if err := s.store.SetSubscription(c.Request.Context(), userID(c), repo.ID, req.EmailImmediate, req.EmailDigest, req.Kinds); err != nil {
		fail(c, http.StatusInternalServerError, "save_failed", "Could not save email preferences.")
		return
	}
	sub, _ := s.store.GetSubscription(c.Request.Context(), userID(c), repo.ID)
	s.audit(c, "repository.subscription", "repository", repo.ID, "{}")
	ok(c, gin.H{
		"subscription": sub,
		"note":         "Email delivery requires SMTP to be configured on this instance.",
		"email_ready":  s.mail.Enabled(),
	})
}

func (s *Server) handleDeleteSubscription(c *gin.Context) {
	repo, okRepo := s.requireRepository(c)
	if !okRepo {
		return
	}
	if err := s.store.DeleteSubscription(c.Request.Context(), userID(c), repo.ID); err != nil {
		fail(c, http.StatusInternalServerError, "delete_failed", "Could not remove email preferences.")
		return
	}
	s.audit(c, "repository.unsubscribe", "repository", repo.ID, "{}")
	ok(c, gin.H{"status": "unsubscribed"})
}

// ---------------------------------------------------------------------------
// Signed push webhooks
// ---------------------------------------------------------------------------

// requireRepoAdmin requires a role that can change repository automation. Read
// access is not enough: a webhook secret is a signing key for this repository.
func (s *Server) requireRepoAdmin(c *gin.Context, repoID string) bool {
	repo, err := s.store.GetRepository(c.Request.Context(), repoID)
	if err != nil {
		fail(c, http.StatusNotFound, "not_found", "Repository not found.")
		return false
	}
	role, err := s.store.WorkspaceRole(c.Request.Context(), repo.WorkspaceID, userID(c))
	if err != nil || (role != "owner" && role != "admin") {
		fail(c, http.StatusForbidden, "insufficient_role", "Only workspace owners and admins can configure webhooks.")
		return false
	}
	return true
}

func (s *Server) handleGetWebhook(c *gin.Context) {
	repo, okRepo := s.requireRepository(c)
	if !okRepo {
		return
	}
	hook, exists, err := s.store.GetWebhook(c.Request.Context(), repo.ID)
	if err != nil {
		fail(c, http.StatusInternalServerError, "load_failed", "Could not load the webhook.")
		return
	}
	ok(c, gin.H{
		"webhook": hook,
		"exists":  exists,
		"url":     s.cfg.PublicAPIURL + "/api/v1/webhooks/" + repo.Provider + "/" + repo.ID,
		"note":    "The signing secret is shown once, when it is created or rotated.",
	})
}

func (s *Server) handleSetWebhook(c *gin.Context) {
	repo, okRepo := s.requireRepository(c)
	if !okRepo {
		return
	}
	if !s.requireRepoAdmin(c, repo.ID) {
		return
	}
	if repo.Provider == "demo" {
		fail(c, http.StatusBadRequest, "unsupported", "A demo repository has no Git host, so a webhook could never deliver. Connect a real repository first.")
		return
	}
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		fail(c, http.StatusInternalServerError, "secret_failed", "Could not generate a signing secret.")
		return
	}
	secret := hex.EncodeToString(raw)
	enc, err := s.store.Cipher.Encrypt(secret)
	if err != nil {
		fail(c, http.StatusInternalServerError, "secret_failed", "Could not protect the signing secret.")
		return
	}
	if err := s.store.SetWebhook(c.Request.Context(), repo.ID, repo.Provider, enc); err != nil {
		fail(c, http.StatusInternalServerError, "save_failed", "Could not save the webhook.")
		return
	}
	s.audit(c, "repository.webhook_create", "repository", repo.ID, "{}")
	c.JSON(http.StatusCreated, gin.H{
		"secret": secret,
		"url":    s.cfg.PublicAPIURL + "/api/v1/webhooks/" + repo.Provider + "/" + repo.ID,
		"note":   "Copy this secret now. It is not shown again. A push to this repository will queue a re-index automatically.",
	})
}

func (s *Server) handleDeleteWebhook(c *gin.Context) {
	repo, okRepo := s.requireRepository(c)
	if !okRepo {
		return
	}
	if !s.requireRepoAdmin(c, repo.ID) {
		return
	}
	if err := s.store.DeleteWebhook(c.Request.Context(), repo.ID); err != nil {
		fail(c, http.StatusInternalServerError, "delete_failed", "Could not remove the webhook.")
		return
	}
	s.audit(c, "repository.webhook_delete", "repository", repo.ID, "{}")
	ok(c, gin.H{"status": "deleted"})
}

// handleProviderWebhook accepts a push notification. The request is
// unauthenticated, so every path is gated by a signature check before the body
// is trusted. A valid delivery only queues an indexing job; it never executes
// repository content on the host.
func (s *Server) handleProviderWebhook(c *gin.Context) {
	repoID := c.Param("repoID")
	provider := strings.ToLower(strings.TrimSpace(c.Param("provider")))
	repo, err := s.store.GetRepository(c.Request.Context(), repoID)
	if errors.Is(err, store.ErrNotFound) {
		// Do not reveal whether an ID exists to an unauthenticated caller.
		fail(c, http.StatusUnauthorized, "invalid_signature", "Signature verification failed.")
		return
	}
	if err != nil {
		fail(c, http.StatusServiceUnavailable, "database_unavailable", "The repository could not be loaded right now.")
		return
	}
	if provider != "generic" && provider != strings.ToLower(repo.Provider) {
		fail(c, http.StatusUnauthorized, "invalid_signature", "Signature verification failed.")
		return
	}
	enc, exists, err := s.store.WebhookSecret(c.Request.Context(), repo.ID)
	if err != nil || !exists {
		fail(c, http.StatusUnauthorized, "invalid_signature", "Signature verification failed.")
		return
	}
	secret, err := s.store.Cipher.Decrypt(enc)
	if err != nil {
		fail(c, http.StatusUnauthorized, "invalid_signature", "Signature verification failed.")
		return
	}

	body, readErr := io.ReadAll(http.MaxBytesReader(c.Writer, c.Request.Body, 1<<20))
	if readErr != nil {
		fail(c, http.StatusBadRequest, "invalid_request", "The payload could not be read.")
		return
	}
	if !verifyWebhookSignature(c, provider, secret, body) {
		s.store.RecordWebhookDelivery(c.Request.Context(), repo.ID, "rejected", "signature mismatch")
		fail(c, http.StatusUnauthorized, "invalid_signature", "Signature verification failed.")
		return
	}

	var payload struct {
		Ref         string `json:"ref"`
		After       string `json:"after"`
		CheckoutSHA string `json:"checkout_sha"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		s.store.RecordWebhookDelivery(c.Request.Context(), repo.ID, "rejected", "malformed JSON")
		fail(c, http.StatusBadRequest, "invalid_request", "The payload is not valid JSON.")
		return
	}
	branch := strings.TrimPrefix(payload.Ref, "refs/heads/")
	if !strings.HasPrefix(payload.Ref, "refs/heads/") || branch == "" {
		s.store.RecordWebhookDelivery(c.Request.Context(), repo.ID, "ignored", "not a branch push")
		ok(c, gin.H{"status": "ignored", "reason": "Only branch pushes trigger indexing."})
		return
	}

	// One queued job per branch is enough; a burst of commits should not start a
	// queue of duplicate indexes.
	if jobs, err := s.store.ListJobs(c.Request.Context(), repo.ID, 5); err == nil {
		for _, job := range jobs {
			if job.Branch == branch && (job.Status == "queued" || job.Status == "running") {
				s.store.RecordWebhookDelivery(c.Request.Context(), repo.ID, "accepted", "index already queued for "+branch)
				c.JSON(http.StatusAccepted, gin.H{"status": "already_queued", "branch": branch, "job_id": job.ID})
				return
			}
		}
	}

	job, err := s.store.CreateJob(c.Request.Context(), repo.ID, branch, "index")
	if err != nil {
		s.store.RecordWebhookDelivery(c.Request.Context(), repo.ID, "failed", "could not queue indexing")
		fail(c, http.StatusInternalServerError, "queue_failed", "The push was verified but indexing could not be queued.")
		return
	}
	s.store.RecordWebhookDelivery(c.Request.Context(), repo.ID, "accepted", "queued index for "+branch)
	c.JSON(http.StatusAccepted, gin.H{"status": "queued", "branch": branch, "job_id": job.ID})
}

func verifyWebhookSignature(c *gin.Context, provider, secret string, body []byte) bool {
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write(body)
	expected := hex.EncodeToString(mac.Sum(nil))
	switch provider {
	case "gitlab":
		// GitLab sends the shared secret verbatim in its own header.
		token := c.GetHeader("X-Gitlab-Token")
		return subtle.ConstantTimeCompare([]byte(token), []byte(secret)) == 1
	default:
		// GitHub-style: "sha256=<hex digest>". The generic provider uses the
		// same shape under its own header.
		header := c.GetHeader("X-Hub-Signature-256")
		if header == "" {
			header = c.GetHeader("X-LeKnowde-Signature-256")
		}
		if header == "" {
			return false
		}
		signature := strings.TrimPrefix(strings.TrimSpace(header), "sha256=")
		return hmac.Equal([]byte(signature), []byte(expected))
	}
}

// ---------------------------------------------------------------------------
// Account data export
// ---------------------------------------------------------------------------

func (s *Server) handleExportAccount(c *gin.Context) {
	export, err := s.store.ExportAccount(c.Request.Context(), userID(c))
	if err != nil {
		s.log.Error("account export", "error", err, "user", userID(c))
		fail(c, http.StatusInternalServerError, "export_failed", "Could not assemble the data export.")
		return
	}
	s.audit(c, "user.export", "user", userID(c), "{}")
	c.Header("Content-Disposition", fmt.Sprintf(`attachment; filename="leknowde-account-%s.json"`, time.Now().UTC().Format("20060102-150405")))
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusOK, export)
}

// ---------------------------------------------------------------------------
// Maintenance: digest email and notification retention
// ---------------------------------------------------------------------------

// StartMaintenance runs the periodic sweeps. It waits for the first tick so a
// restart loop cannot mail the same digest repeatedly.
func (s *Server) StartMaintenance(ctx context.Context) {
	hours := s.cfg.DigestIntervalHours
	if hours <= 0 {
		hours = 6
	}
	ticker := time.NewTicker(time.Duration(hours) * time.Hour)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			s.runDigestSweep(ctx)
			s.runNotificationRetention(ctx)
			s.runAuditRetention(ctx)
		}
	}
}

func (s *Server) runDigestSweep(ctx context.Context) {
	if !s.mail.Enabled() {
		return
	}
	now := time.Now().UTC()
	since := platform.FormatTS(now.Add(-24 * time.Hour))
	lastSentBefore := platform.FormatTS(now.Add(-20 * time.Hour))
	users, err := s.store.DigestCandidates(ctx, since, lastSentBefore)
	if err != nil {
		s.log.Error("digest candidates", "error", err)
		return
	}
	for _, user := range users {
		items, err := s.store.UnreadNotificationsSince(ctx, user.UserID, since)
		if err != nil || len(items) == 0 {
			continue
		}
		var body strings.Builder
		body.WriteString("Hello " + user.Name + ",\n\nActivity in the last 24 hours:\n\n")
		limit := len(items)
		if limit > 20 {
			limit = 20
		}
		for _, item := range items[:limit] {
			body.WriteString("• " + item.Title + "\n")
			if item.Body != "" {
				body.WriteString("  " + item.Body + "\n")
			}
		}
		if len(items) > limit {
			body.WriteString(fmt.Sprintf("\nAnd %d more in the app.\n", len(items)-limit))
		}
		body.WriteString("\nYou receive this because you asked for a digest on at least one repository. " +
			"Turn it off on that repository's Automation page.\n")
		if err := s.mail.Send(user.Email, "Your LeKnowde digest", body.String()); err != nil {
			s.log.Warn("digest email failed", "error", err, "user", user.UserID)
			continue
		}
		if err := s.store.MarkDigestSent(ctx, user.UserID, platform.Now()); err != nil {
			s.log.Warn("digest mark failed", "error", err, "user", user.UserID)
		}
	}
}

func (s *Server) runNotificationRetention(ctx context.Context) {
	days := s.cfg.NotificationRetentionDays
	if days <= 0 {
		return
	}
	cutoff := platform.FormatTS(time.Now().AddDate(0, 0, -days))
	if n, err := s.store.PruneNotifications(ctx, cutoff); err != nil {
		s.log.Warn("notification retention", "error", err)
	} else if n > 0 {
		s.log.Info("notification retention removed rows", "rows", n)
	}
}

// runAuditRetention is opt-in (AUDIT_RETENTION_DAYS=0 keeps everything). It
// prunes per organization and records an anchor so the retained segment still
// verifies; the pruned prefix is gone by design, not by tampering.
func (s *Server) runAuditRetention(ctx context.Context) {
	days := s.cfg.AuditRetentionDays
	if days <= 0 {
		return
	}
	cutoff := time.Now().UTC().AddDate(0, 0, -days).Format(time.RFC3339Nano)
	orgs, err := s.store.AuditOrganizationIDs(ctx, cutoff)
	if err != nil {
		s.log.Warn("audit retention scan", "error", err)
		return
	}
	for _, org := range orgs {
		removed, anchor, err := s.store.PruneAuditLogs(ctx, org, cutoff)
		if err != nil {
			s.log.Warn("audit retention", "error", err, "org", org)
			continue
		}
		if removed > 0 {
			s.log.Info("audit retention removed rows", "rows", removed, "org", org, "anchor", anchor)
		}
	}
}
