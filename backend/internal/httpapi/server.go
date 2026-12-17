package httpapi

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/leknowde/platform/backend/internal/aiclient"
	"github.com/leknowde/platform/backend/internal/auth"
	"github.com/leknowde/platform/backend/internal/config"
	"github.com/leknowde/platform/backend/internal/index"
	"github.com/leknowde/platform/backend/internal/mailer"
	"github.com/leknowde/platform/backend/internal/platform"
	"github.com/leknowde/platform/backend/internal/secure"
	"github.com/leknowde/platform/backend/internal/store"
)

type Server struct {
	cfg      config.Config
	store    *store.Store
	auth     *auth.Manager
	ai       *aiclient.Client
	pipeline *index.Pipeline
	log      *slog.Logger
	limiter  *rateLimiter
	oauth    *oauthStateStore
	mail     *mailer.Mailer
	metrics  *metricsRegistry
}

func NewServer(cfg config.Config, st *store.Store, mgr *auth.Manager, ai *aiclient.Client, pipeline *index.Pipeline, mail *mailer.Mailer, log *slog.Logger) *Server {
	return &Server{cfg: cfg, store: st, auth: mgr, ai: ai, pipeline: pipeline, log: log, mail: mail,
		limiter: newRateLimiter(cfg.RateLimitPerMin), oauth: newOAuthStateStore(), metrics: newMetricsRegistry()}
}

// Router builds the complete versioned API surface.
func (s *Server) Router() http.Handler {
	r := gin.New()
	r.Use(gin.Recovery())
	r.Use(s.requestIDMiddleware())
	r.Use(s.metricsMiddleware())
	r.Use(s.requestLogger())
	r.Use(s.cors())
	r.Use(s.rateLimit())

	r.GET("/health", s.handleHealth)
	r.GET("/ready", s.handleReady)
	r.GET("/metrics", s.handleMetrics)
	r.GET("/api/v1/health", s.handleHealth)
	r.GET("/api/v1/meta", s.handleMeta)

	v1 := r.Group("/api/v1")
	{
		authGroup := v1.Group("/auth")
		authGroup.POST("/register", s.handleRegister)
		authGroup.POST("/login", s.handleLogin)
		authGroup.POST("/logout", s.handleLogout)
		authGroup.POST("/forgot-password", s.handleForgotPassword)
		authGroup.POST("/reset-password", s.handleResetPassword)
		authGroup.GET("/me", s.requireAuth(), s.handleMe)
		authGroup.GET("/totp", s.requireAuth(), s.handleTOTPStatus)
		authGroup.POST("/totp/setup", s.requireAuth(), s.handleTOTPSetup)
		authGroup.POST("/totp/enable", s.requireAuth(), s.handleTOTPEnable)
		authGroup.POST("/totp/disable", s.requireAuth(), s.handleTOTPDisable)
		authGroup.POST("/reauth", s.requireAuth(), s.handleReauth)

		users := v1.Group("/users", s.requireAuth())
		users.PATCH("/me", s.handleUpdateMe)
		users.DELETE("/me", s.handleDeleteAccount)
		users.POST("/me/password", s.handleChangePassword)
		users.GET("/me/export", s.handleExportAccount)
		users.GET("/me/preferences", s.handleGetPreferences)
		users.PUT("/me/preferences", s.handleSetPreferences)
		users.GET("/me/assistant-preferences", s.handleGetAssistantPreferences)
		users.PUT("/me/assistant-preferences", s.handleSetAssistantPreferences)
		users.GET("/me/sessions", s.handleListSessions)
		users.POST("/me/sessions/revoke", s.handleRevokeSession)

		ws := v1.Group("/workspaces", s.requireAuth())
		ws.GET("", s.handleListWorkspaces)
		ws.POST("", s.handleCreateWorkspace)
		ws.GET("/:id", s.handleGetWorkspace)
		ws.PATCH("/:id", s.handleUpdateWorkspace)
		ws.DELETE("/:id", s.requireRecentAuth(), s.handleDeleteWorkspace)
		ws.GET("/:id/members", s.handleListMembers)
		ws.POST("/:id/members", s.handleAddMember)
		ws.DELETE("/:id/members/:userID", s.handleRemoveMember)
		ws.GET("/:id/repositories", s.handleListRepositories)
		ws.GET("/:id/advisories", s.handleListAdvisories)
		ws.POST("/:id/advisories/import", s.handleImportAdvisories)
		ws.GET("/:id/advisories/export", s.handleExportAdvisories)
		ws.PUT("/:id/advisories", s.handleReplaceAdvisories)
		ws.DELETE("/:id/advisories/:advisoryID", s.handleDeleteAdvisory)
		ws.GET("/:id/advisories/history", s.handleAdvisoryHistory)
		ws.GET("/:id/advisories/format", s.handleAdvisoryFormat)

		integrations := v1.Group("/integrations", s.requireAuth())
		integrations.GET("", s.handleListIntegrations)
		integrations.POST("/:provider/token", s.handleConnectToken)
		integrations.GET("/:provider/repositories", s.handleProviderRepositories)
		integrations.DELETE("/:provider", s.handleDisconnect)

		v1.GET("/integrations/github/authorize", s.requireAuth(), s.handleGitHubAuthorize)
		v1.GET("/integrations/github/callback", s.handleGitHubCallback)

		repos := v1.Group("/repositories", s.requireAuth())
		repos.POST("", s.handleConnectRepository)
		repos.POST("/demo", s.handleConnectDemo)
		repos.POST("/archive", s.handleUploadArchive)
		repos.GET("/:id", s.handleGetRepository)
		repos.DELETE("/:id", s.requireRecentAuth(), s.handleDeleteRepository)
		repos.GET("/:id/subscription", s.handleGetSubscription)
		repos.PUT("/:id/subscription", s.handleSetSubscription)
		repos.DELETE("/:id/subscription", s.handleDeleteSubscription)
		repos.GET("/:id/webhook", s.handleGetWebhook)
		repos.PUT("/:id/webhook", s.handleSetWebhook)
		repos.DELETE("/:id/webhook", s.handleDeleteWebhook)
		repos.GET("/:id/branches", s.handleBranches)
		repos.POST("/:id/index", s.handleStartIndex)
		repos.GET("/:id/jobs", s.handleListJobs)
		repos.GET("/:id/tree", s.handleTree)
		repos.GET("/:id/file", s.handleFile)
		repos.GET("/:id/explain", s.handleExplain)
		repos.POST("/:id/explain/narrative", s.handleExplainNarrative)
		repos.GET("/:id/explanations", s.handleListPinned)
		repos.POST("/:id/explanations", s.handlePinExplanation)
		repos.GET("/:id/explanations/:pinID", s.handleGetPinned)
		repos.DELETE("/:id/explanations/:pinID", s.handleDeletePinned)
		repos.GET("/:id/symbols", s.handleSymbols)
		repos.GET("/:id/search", s.handleSearch)
		repos.GET("/:id/overview", s.handleOverview)
		repos.GET("/:id/graph", s.handleGraph)
		repos.GET("/:id/dependencies", s.handleDependencies)
		repos.GET("/:id/cycles", s.handleCycles)
		repos.GET("/:id/health", s.handleHealthReport)
		repos.POST("/:id/scope", s.handleSetRepositoryScope)
		repos.GET("/:id/sbom", s.handleSBOM)
		repos.GET("/:id/licenses", s.handleLicenses)
		repos.GET("/:id/risk", s.handleRiskReport)
		repos.GET("/:id/assistant/capabilities", s.handleAssistantCapabilities)
		repos.GET("/:id/risk/export", s.handleRiskExport)
		repos.GET("/:id/onboarding", s.handleOnboarding)
		repos.GET("/:id/twin", s.handleTwin)
		repos.GET("/:id/impact", s.handleListImpact)
		repos.POST("/:id/impact", s.handleCreateImpact)
		repos.GET("/:id/documents", s.handleListDocuments)
		repos.POST("/:id/documents", s.handleGenerateDocument)
		repos.GET("/:id/readme", s.handleGetReadme)
		repos.POST("/:id/readme", s.handleSaveReadme)
		repos.GET("/:id/about", s.handleGetAbout)
		repos.PUT("/:id/about", s.handleUpdateAbout)
		repos.GET("/:id/conversations", s.handleListConversations)
		repos.POST("/:id/conversations", s.handleCreateConversation)
		repos.POST("/:id/chat", s.handleChat)
		repos.GET("/:id/contracts", s.handleListContracts)
		repos.GET("/:id/contracts/diff", s.handleContractDiff)
		repos.GET("/:id/snapshots", s.handleListSnapshots)
		repos.POST("/:id/snapshots", s.handleCreateSnapshot)
		repos.GET("/:id/snapshots/:snapshotID", s.handleGetSnapshot)
		repos.GET("/:id/diff", s.handleArchitectureDiff)
		repos.GET("/:id/ownership", s.handleOwnership)
		repos.POST("/:id/test-select", s.handleTestSelect)

		repos.GET("/:id/pull-requests", s.handlePullRequests)
		repos.POST("/:id/pull-requests/:number/analyze", s.handleAnalyzePR)
		repos.GET("/:id/policies", s.handleListPolicies)
		repos.POST("/:id/policies", s.handleSavePolicy)
		repos.GET("/:id/policies/:policyID", s.handleGetPolicy)
		repos.DELETE("/:id/policies/:policyID", s.handleDeletePolicy)
		repos.POST("/:id/policies/:policyID/run", s.handleRunPolicy)
		repos.GET("/:id/policies/:policyID/runs", s.handleListPolicyRuns)
		repos.GET("/:id/policies/:policyID/runs/:runID", s.handleGetPolicyRun)
		repos.GET("/:id/policies/:policyID/runs/:runID/export", s.handlePolicyRunExport)
		repos.POST("/:id/check", s.handleCheck)

		v1.GET("/workspaces/:id/contracts", s.handleWorkspaceContracts)

		v1.GET("/documents/:id", s.requireAuth(), s.handleGetDocument)
		v1.PATCH("/documents/:id", s.requireAuth(), s.handleUpdateDocument)
		v1.DELETE("/documents/:id", s.requireAuth(), s.handleDeleteDocument)
		v1.GET("/impact/:id", s.requireAuth(), s.handleGetImpact)
		v1.GET("/jobs/:id", s.requireAuth(), s.handleGetJob)
		v1.GET("/conversations/:id/messages", s.requireAuth(), s.handleListMessages)

		v1.GET("/notifications", s.requireAuth(), s.handleListNotifications)
		v1.POST("/notifications/read", s.requireAuth(), s.handleReadNotifications)
		v1.GET("/audit-logs", s.requireAuth(), s.handleAuditLogs)
		v1.GET("/audit-logs/export", s.requireAuth(), s.handleAuditExport)
		v1.GET("/audit-logs/verify", s.requireAuth(), s.handleAuditVerify)
		v1.GET("/search/symbols", s.requireAuth(), s.handleSearchSymbols)
		v1.GET("/search/saved", s.requireAuth(), s.handleListSavedSearches)
		v1.POST("/search/saved", s.requireAuth(), s.handleCreateSavedSearch)
		v1.DELETE("/search/saved/:id", s.requireAuth(), s.handleDeleteSavedSearch)
		v1.POST("/webhooks/:provider/:repoID", s.handleProviderWebhook)
		v1.GET("/dashboard", s.requireAuth(), s.handleDashboard)
	}

	r.NoRoute(func(c *gin.Context) {
		fail(c, http.StatusNotFound, "not_found", "No API route matches "+c.Request.Method+" "+c.Request.URL.Path)
	})
	return r
}

// ---------------------------------------------------------------------------
// Middleware
// ---------------------------------------------------------------------------

func (s *Server) requestLogger() gin.HandlerFunc {
	return func(c *gin.Context) {
		start := time.Now()
		c.Next()
		s.log.Info("request",
			"method", c.Request.Method,
			"path", c.Request.URL.Path,
			"status", c.Writer.Status(),
			"duration_ms", time.Since(start).Milliseconds(),
			"user", c.GetString("userID"),
			"request_id", c.GetString(requestIDKey),
		)
	}
}

func (s *Server) cors() gin.HandlerFunc {
	allowed := map[string]bool{}
	for _, o := range s.cfg.AllowedOrigins {
		allowed[o] = true
	}
	return func(c *gin.Context) {
		origin := c.GetHeader("Origin")
		if origin != "" && (allowed[origin] || s.cfg.DevMode && strings.HasPrefix(origin, "http://localhost:")) {
			c.Header("Access-Control-Allow-Origin", origin)
			c.Header("Access-Control-Allow-Credentials", "true")
			c.Header("Vary", "Origin")
		}
		c.Header("Access-Control-Allow-Headers", "Authorization, Content-Type, X-Requested-With")
		c.Header("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")
		if c.Request.Method == http.MethodOptions {
			c.AbortWithStatus(http.StatusNoContent)
			return
		}
		c.Next()
	}
}

func (s *Server) rateLimit() gin.HandlerFunc {
	return func(c *gin.Context) {
		if c.Request.Method == http.MethodOptions || strings.HasSuffix(c.Request.URL.Path, "/health") {
			c.Next()
			return
		}
		if !s.limiter.allow(s.rateLimitKey(c)) {
			s.metrics.incRateLimited()
			c.Header("Retry-After", "60")
			fail(c, http.StatusTooManyRequests, "rate_limited", "Too many requests. Try again shortly.")
			c.Abort()
			return
		}
		c.Next()
	}
}

// rateLimitKey separates signed-in traffic from anonymous traffic. A budget is
// per credential once its signature verifies, so one person's burst cannot
// throttle a colleague behind the same office NAT. Forged or expired tokens
// fail verification and fall back to the IP bucket, so the anonymous limit -
// which protects login against brute force - cannot be dodged by inventing a
// token.
func (s *Server) rateLimitKey(c *gin.Context) string {
	raw := authToken(c)
	if raw != "" {
		if _, err := s.auth.Parse(raw); err == nil {
			sum := sha256.Sum256([]byte(raw))
			return "session:" + hex.EncodeToString(sum[:12])
		}
	}
	return "ip:" + c.ClientIP()
}

// authToken reads the bearer header first, then the browser cookie the BFF
// sets. Both requireAuth and the rate limiter use this one source.
func authToken(c *gin.Context) string {
	if raw := auth.BearerToken(c.GetHeader("Authorization")); raw != "" {
		return raw
	}
	if cookie, err := c.Cookie("lk_session"); err == nil {
		return cookie
	}
	return ""
}

func (s *Server) requireAuth() gin.HandlerFunc {
	return func(c *gin.Context) {
		raw := authToken(c)
		if raw == "" {
			fail(c, http.StatusUnauthorized, "unauthenticated", "Sign in to continue.")
			c.Abort()
			return
		}
		claims, err := s.auth.Parse(raw)
		if err != nil {
			fail(c, http.StatusUnauthorized, "invalid_session", "Your session has expired. Sign in again.")
			c.Abort()
			return
		}
		if !s.store.SessionActive(c.Request.Context(), claims.SessionID) {
			fail(c, http.StatusUnauthorized, "session_revoked", "This session was signed out. Sign in again.")
			c.Abort()
			return
		}
		c.Set("userID", claims.UserID)
		c.Set("email", claims.Email)
		c.Set("name", claims.Name)
		c.Set("orgID", claims.OrgID)
		c.Set("sessionID", claims.SessionID)
		c.Next()
	}
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

func fail(c *gin.Context, status int, code, message string) {
	payload := gin.H{"error": code, "message": message}
	if id := c.GetString(requestIDKey); id != "" {
		payload["request_id"] = id
	}
	c.JSON(status, payload)
}

func ok(c *gin.Context, data any) {
	c.JSON(http.StatusOK, data)
}

func (s *Server) audit(c *gin.Context, action, targetType, targetID, metadata string) {
	s.store.Audit(c.Request.Context(), c.GetString("userID"), c.GetString("orgID"), action, targetType, targetID, metadata, c.ClientIP(), c.Request.UserAgent())
}

func userID(c *gin.Context) string    { return c.GetString("userID") }
func orgID(c *gin.Context) string     { return c.GetString("orgID") }
func sessionID(c *gin.Context) string { return c.GetString("sessionID") }

// ---------------------------------------------------------------------------
// Rate limiter
// ---------------------------------------------------------------------------

type rateLimiter struct {
	mu     sync.Mutex
	hits   map[string][]time.Time
	limit  int
	window time.Duration
}

func newRateLimiter(perMinute int) *rateLimiter {
	if perMinute <= 0 {
		perMinute = 240
	}
	return &rateLimiter{hits: map[string][]time.Time{}, limit: perMinute, window: time.Minute}
}

func (r *rateLimiter) allow(key string) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	now := time.Now()
	cutoff := now.Add(-r.window)
	existing := r.hits[key]
	kept := existing[:0]
	for _, t := range existing {
		if t.After(cutoff) {
			kept = append(kept, t)
		}
	}
	if len(kept) >= r.limit {
		r.hits[key] = kept
		return false
	}
	r.hits[key] = append(kept, now)
	if len(r.hits) > 10000 {
		/* Timestamps are appended in order, so the last entry is the newest.
		   Keys whose newest hit has aged out are dropped; without this the map
		   keeps every address it has ever seen. */
		for k, stamps := range r.hits {
			if len(stamps) == 0 || stamps[len(stamps)-1].Before(cutoff) {
				delete(r.hits, k)
			}
		}
	}
	return true
}

// ---------------------------------------------------------------------------
// OAuth state
// ---------------------------------------------------------------------------

type oauthStateStore struct {
	mu    sync.Mutex
	state map[string]oauthEntry
}

type oauthEntry struct {
	userID    string
	orgID     string
	expiresAt time.Time
}

func newOAuthStateStore() *oauthStateStore {
	return &oauthStateStore{state: map[string]oauthEntry{}}
}

func (s *oauthStateStore) put(state, userID, orgID string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.state[state] = oauthEntry{userID: userID, orgID: orgID, expiresAt: time.Now().Add(10 * time.Minute)}
}

func (s *oauthStateStore) take(state string) (oauthEntry, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	entry, ok := s.state[state]
	if !ok || entry.expiresAt.Before(time.Now()) {
		delete(s.state, state)
		return oauthEntry{}, false
	}
	delete(s.state, state)
	return entry, true
}

// ---------------------------------------------------------------------------
// System endpoints
// ---------------------------------------------------------------------------

// LogLevelFor maps a config log level to a slog level. Exported so the CLI
// binary can configure the same logger without duplicating the switch.
func LogLevelFor(level string) slog.Level {
	switch level {
	case "debug":
		return slog.LevelDebug
	case "warn":
		return slog.LevelWarn
	case "error":
		return slog.LevelError
	default:
		return slog.LevelInfo
	}
}

// Main boots the HTTP server. It is shared by the standalone server binary and
// the leknowde CLI `serve` subcommand.
func Main() {
	cfg := config.Load()
	logger := slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{Level: LogLevelFor(cfg.LogLevel)}))
	slog.SetDefault(logger)

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	db, err := platform.Open(cfg)
	if err != nil {
		logger.Error("database connection failed", "error", err)
		os.Exit(1)
	}
	defer db.Close()

	if err := platform.Migrate(ctx, db); err != nil {
		logger.Error("migration failed", "error", err)
		os.Exit(1)
	}
	logger.Info("database ready", "driver", db.Dialect)

	cipher, err := secure.NewCipher(cfg.EncryptionKey, cfg.JWTSecret)
	if err != nil {
		logger.Error("encryption initialisation failed", "error", err)
		os.Exit(1)
	}
	st := store.New(db, cipher)
	mgr := auth.NewManager(cfg.JWTSecret)
	ai := aiclient.New(cfg.AIServiceURL, cfg.AIInternalToken, time.Duration(cfg.AITimeoutSec)*time.Second)
	pipeline := index.NewPipeline(st, ai, cfg, logger)

	mail, err := mailer.New(mailer.Config{
		Addr:     cfg.SMTPAddr,
		From:     cfg.SMTPFrom,
		Username: cfg.SMTPUsername,
		Password: cfg.SMTPPassword,
		TLS:      cfg.SMTPTLS,
	})
	if err != nil {
		logger.Error("outbound email configuration is invalid", "error", err)
		os.Exit(1)
	}
	pipeline.SetMailer(mail)
	pipeline.StartWorkers(ctx)

	server := NewServer(cfg, st, mgr, ai, pipeline, mail, logger)
	go server.StartMaintenance(ctx)
	httpServer := &http.Server{
		Addr:              ":" + cfg.Port,
		Handler:           server.Router(),
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       60 * time.Second,
		WriteTimeout:      180 * time.Second,
		IdleTimeout:       120 * time.Second,
	}

	go func() {
		logger.Info("LeKnowde API listening", "addr", httpServer.Addr, "env", cfg.Env, "workers", cfg.WorkerCount)
		if err := httpServer.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			logger.Error("http server failed", "error", err)
			stop()
		}
	}()

	<-ctx.Done()
	logger.Info("shutting down")
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	_ = httpServer.Shutdown(shutdownCtx)
}

// handleHealth is the liveness probe. It reports database and intelligence
// status so an operator can see them in one call, but it answers 200 while the
// process is up: readiness is /ready, which fails when the database is down.
func (s *Server) handleHealth(c *gin.Context) {
	ctx, cancel := context.WithTimeout(c.Request.Context(), 3*time.Second)
	defer cancel()
	dbStatus := "ok"
	if err := s.store.DB.PingContext(ctx); err != nil {
		dbStatus = "unavailable"
	}
	aiStatus := "unavailable"
	aiDetail := aiclient.ServiceStatus{}
	if status, err := s.ai.Status(ctx); err == nil {
		aiStatus = status.Status
		aiDetail = status
	}
	c.JSON(http.StatusOK, gin.H{
		"status":     "ok",
		"service":    "leknowde-api",
		"database":   gin.H{"status": dbStatus, "driver": s.store.DB.Dialect},
		"ai_service": gin.H{"status": aiStatus, "detail": aiDetail},
		"time":       platform.Now(),
	})
}

func (s *Server) handleMeta(c *gin.Context) {
	ctx, cancel := context.WithTimeout(c.Request.Context(), 3*time.Second)
	defer cancel()
	aiStatus, aiErr := s.ai.Status(ctx)
	payload := gin.H{
		"product":     "LeKnowde",
		"tagline":     "Learn the Code. Know the System.",
		"version":     "1.0.0",
		"api_version": "v1",
		"capabilities": gin.H{
			"repository_indexing":   true,
			"static_analysis":       true,
			"dependency_graph":      true,
			"impact_analysis":       true,
			"living_documentation":  true,
			"pr_intelligence":       true,
			"digital_twin":          true,
			"api_contracts":         true,
			"architecture_snapshot": true,
			"ownership":             true,
			"test_selection":        true,
			"ci_gate":               true,
		},
		"llm":        gin.H{"configured": aiErr == nil && aiStatus.LLM.Configured, "provider": aiStatus.LLM.Provider, "model": aiStatus.LLM.Model, "reason": aiStatus.LLM.Reason},
		"embeddings": gin.H{"mode": aiStatus.Embeddings.Mode, "model": aiStatus.Embeddings.Model},
		"parser":     aiStatus.Parser,
		"integrations": gin.H{
			"github_oauth":         s.cfg.GitHubClientID != "",
			"github_token_connect": true,
			"gitlab_token_connect": true,
			"demo_dataset":         true,
		},
	}
	if aiErr != nil {
		payload["ai_service"] = gin.H{"status": "unavailable", "error": aiErr.Error()}
	}
	ok(c, payload)
}
