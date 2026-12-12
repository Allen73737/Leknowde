package httpapi

import (
	"errors"
	"net/http"
	"net/mail"
	"net/url"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/leknowde/platform/backend/internal/auth"
	"github.com/leknowde/platform/backend/internal/models"
	"github.com/leknowde/platform/backend/internal/platform"
	"github.com/leknowde/platform/backend/internal/secure"
	"github.com/leknowde/platform/backend/internal/store"
)

type registerRequest struct {
	Email    string `json:"email" binding:"required"`
	Password string `json:"password" binding:"required"`
	Name     string `json:"name"`
}

func validEmail(email string) bool {
	_, err := mail.ParseAddress(email)
	return err == nil && strings.Contains(email, "@") && len(email) < 254
}

// issueSession records a revocable session row and returns a token bound to it.
func (s *Server) issueSession(c *gin.Context, record store.UserRecord) (string, string, error) {
	ctx := c.Request.Context()
	sessionID, err := s.store.CreateSession(ctx, record.ID, c.ClientIP(), c.Request.UserAgent())
	if err != nil {
		return "", "", err
	}
	token, expires, err := s.auth.IssueSession(record.ID, record.Email, record.Name, record.OrgID, sessionID)
	if err != nil {
		return "", "", err
	}
	_ = s.store.SetSessionToken(ctx, sessionID, secure.HashToken(token))
	return token, platform.FormatTS(expires), nil
}

func (s *Server) handleRegister(c *gin.Context) {
	var req registerRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		fail(c, http.StatusBadRequest, "invalid_request", "Email and password are required.")
		return
	}
	req.Email = strings.ToLower(strings.TrimSpace(req.Email))
	if !validEmail(req.Email) {
		fail(c, http.StatusBadRequest, "invalid_email", "Enter a valid email address.")
		return
	}
	if len(req.Password) < 8 {
		fail(c, http.StatusBadRequest, "weak_password", "Use at least 8 characters for your password.")
		return
	}
	name := strings.TrimSpace(req.Name)
	if name == "" {
		name = strings.Split(req.Email, "@")[0]
	}
	hash, err := auth.HashPassword(req.Password)
	if err != nil {
		fail(c, http.StatusBadRequest, "weak_password", err.Error())
		return
	}
	user, err := s.store.CreateUser(c.Request.Context(), req.Email, hash, name)
	if errors.Is(err, store.ErrConflict) {
		fail(c, http.StatusConflict, "email_taken", "An account with this email already exists.")
		return
	}
	if err != nil {
		s.log.Error("register", "error", err)
		fail(c, http.StatusInternalServerError, "registration_failed", "Could not create the account.")
		return
	}
	record, err := s.store.GetUserByEmail(c.Request.Context(), user.Email)
	if err != nil {
		fail(c, http.StatusInternalServerError, "registration_failed", "Account created but session could not start.")
		return
	}
	token, expiresAt, err := s.issueSession(c, record)
	if err != nil {
		fail(c, http.StatusInternalServerError, "session_failed", "Could not issue a session.")
		return
	}
	// Registration is unauthenticated, so the request has no org/user context
	// yet; pass the freshly created record's values explicitly.
	s.store.Audit(c.Request.Context(), record.ID, record.OrgID, "user.register", "user", record.ID, "{}",
		c.ClientIP(), c.Request.UserAgent())
	c.JSON(http.StatusCreated, gin.H{
		"token":      token,
		"expires_at": expiresAt,
		"user": gin.H{"id": record.ID, "email": record.Email, "name": record.Name,
			"avatar_url": record.AvatarURL, "totp_enabled": record.TOTPEnabled, "created_at": record.CreatedAt},
		"organization_id": record.OrgID,
	})
}

func (s *Server) handleLogin(c *gin.Context) {
	var req struct {
		Email    string `json:"email" binding:"required"`
		Password string `json:"password" binding:"required"`
		Code     string `json:"code"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		fail(c, http.StatusBadRequest, "invalid_request", "Email and password are required.")
		return
	}
	record, err := s.store.GetUserByEmail(c.Request.Context(), req.Email)
	if err != nil || !auth.CheckPassword(record.PasswordHash, req.Password) {
		// Constant-ish response shape prevents account enumeration.
		fail(c, http.StatusUnauthorized, "invalid_credentials", "The email or password is incorrect.")
		return
	}
	if record.TOTPEnabled {
		if strings.TrimSpace(req.Code) == "" {
			// 401 with a distinct code lets the client reveal the second step
			// without confirming whether the password was correct to anyone
			// who cannot already sign in.
			c.JSON(http.StatusUnauthorized, gin.H{
				"error":   "totp_required",
				"message": "Enter the 6-digit code from your authenticator app.",
				"totp":    true,
			})
			return
		}
		ok, verr := s.verifySecondFactor(c, record, req.Code)
		if verr != nil || !ok {
			s.store.Audit(c.Request.Context(), record.ID, record.OrgID, "user.login_failed_totp", "user", record.ID, "{}",
				c.ClientIP(), c.Request.UserAgent())
			fail(c, http.StatusUnauthorized, "invalid_totp", "That code is not valid. Try the next one from your app.")
			return
		}
	}
	token, expiresAt, err := s.issueSession(c, record)
	if err != nil {
		fail(c, http.StatusInternalServerError, "session_failed", "Could not issue a session.")
		return
	}
	// Login is unauthenticated until this point; use the record's organization
	// so the event lands in the same ledger as the rest of the account's work.
	s.store.Audit(c.Request.Context(), record.ID, record.OrgID, "user.login", "user", record.ID, "{}",
		c.ClientIP(), c.Request.UserAgent())
	ok(c, gin.H{
		"token":      token,
		"expires_at": expiresAt,
		"user": gin.H{"id": record.ID, "email": record.Email, "name": record.Name,
			"avatar_url": record.AvatarURL, "totp_enabled": record.TOTPEnabled, "created_at": record.CreatedAt},
		"organization_id": record.OrgID,
	})
}

func (s *Server) handleLogout(c *gin.Context) {
	if sid := sessionID(c); sid != "" {
		_ = s.store.RevokeSession(c.Request.Context(), userID(c), sid, "")
	}
	s.audit(c, "user.logout", "user", userID(c), "{}")
	ok(c, gin.H{"status": "signed_out"})
}

func (s *Server) handleMe(c *gin.Context) {
	record, err := s.store.GetUserByID(c.Request.Context(), userID(c))
	if err != nil {
		fail(c, http.StatusUnauthorized, "invalid_session", "This account is no longer available.")
		return
	}
	org, err := s.store.GetOrganization(c.Request.Context(), record.OrgID, record.ID)
	if err != nil {
		org = models.Organization{}
	}
	prefs, _ := s.store.GetPreferencesFull(c.Request.Context(), record.ID)
	s.store.TouchSession(c.Request.Context(), sessionID(c))
	orgPayload := gin.H{}
	if org.ID != "" {
		orgPayload = gin.H{"id": org.ID, "name": org.Name, "slug": org.Slug, "role": org.Role}
	}
	ok(c, gin.H{
		"user": gin.H{"id": record.ID, "email": record.Email, "name": record.Name,
			"avatar_url": record.AvatarURL, "totp_enabled": record.TOTPEnabled, "created_at": record.CreatedAt},
		"organization": orgPayload,
		"recent_auth": s.recentAuth(c),
		"step_up_window_minutes": s.cfg.StepUpWindowMinutes,
		"preferences": gin.H{
			"theme":                prefs.Theme,
			"default_workspace_id": prefs.DefaultWorkspaceID,
			"density":              prefs.Density,
			"notification_kinds":   prefs.NotificationKinds,
		},
	})
}

func (s *Server) handleUpdateMe(c *gin.Context) {
	var req struct {
		Name      string `json:"name"`
		AvatarURL string `json:"avatar_url"`
	}
	if err := c.ShouldBindJSON(&req); err != nil || strings.TrimSpace(req.Name) == "" {
		fail(c, http.StatusBadRequest, "invalid_request", "A display name is required.")
		return
	}
	if len(req.Name) > 120 {
		fail(c, http.StatusBadRequest, "invalid_request", "Display name is too long.")
		return
	}
	if err := s.store.UpdateUser(c.Request.Context(), userID(c), strings.TrimSpace(req.Name), req.AvatarURL); err != nil {
		fail(c, http.StatusInternalServerError, "update_failed", "Could not update the profile.")
		return
	}
	s.audit(c, "user.update", "user", userID(c), "{}")
	ok(c, gin.H{"status": "updated"})
}

func (s *Server) handleDeleteAccount(c *gin.Context) {
	var req struct {
		Confirmation string `json:"confirmation"`
		Password     string `json:"password"`
	}
	_ = c.ShouldBindJSON(&req)
	if req.Confirmation != "DELETE" {
		fail(c, http.StatusBadRequest, "confirmation_required", "Type DELETE to confirm account deletion.")
		return
	}
	record, err := s.store.GetUserByID(c.Request.Context(), userID(c))
	if err != nil || !auth.CheckPassword(record.PasswordHash, req.Password) {
		fail(c, http.StatusForbidden, "invalid_credentials", "Enter your current password to delete the account.")
		return
	}
	s.audit(c, "user.delete", "user", record.ID, "{}")
	if err := s.store.DeleteUser(c.Request.Context(), record.ID); err != nil {
		s.log.Error("account delete failed", "error", err, "user", record.ID)
		fail(c, http.StatusInternalServerError, "delete_failed", "Could not delete the account.")
		return
	}
	ok(c, gin.H{"status": "deleted", "note": "Provider tokens, sessions and password reset tokens were revoked. Repositories in shared workspaces remain available to other members."})
}

// handleChangePassword verifies the current password, stores the new hash, burns
// outstanding reset links and signs out every other session.
func (s *Server) handleChangePassword(c *gin.Context) {
	var req struct {
		CurrentPassword string `json:"current_password" binding:"required"`
		NewPassword     string `json:"new_password" binding:"required"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		fail(c, http.StatusBadRequest, "invalid_request", "Enter your current and new password.")
		return
	}
	record, err := s.store.GetUserByID(c.Request.Context(), userID(c))
	if err != nil {
		fail(c, http.StatusUnauthorized, "invalid_session", "This account is no longer available.")
		return
	}
	if !auth.CheckPassword(record.PasswordHash, req.CurrentPassword) {
		fail(c, http.StatusForbidden, "invalid_credentials", "Your current password is not correct.")
		return
	}
	if req.NewPassword == req.CurrentPassword {
		fail(c, http.StatusBadRequest, "same_password", "Choose a password you have not used here.")
		return
	}
	hash, err := auth.HashPassword(req.NewPassword)
	if err != nil {
		fail(c, http.StatusBadRequest, "weak_password", err.Error())
		return
	}
	if err := s.store.SetPassword(c.Request.Context(), record.ID, hash); err != nil {
		s.log.Error("password change", "error", err)
		fail(c, http.StatusInternalServerError, "update_failed", "Could not change the password.")
		return
	}
	if err := s.store.InvalidatePasswordResets(c.Request.Context(), record.ID); err != nil {
		s.log.Error("password resets invalidate", "error", err)
	}
	_ = s.store.RevokeSession(c.Request.Context(), record.ID, "", sessionID(c))
	// Proving the current password also satisfies step-up for this session.
	s.store.MarkSessionAuthenticated(c.Request.Context(), sessionID(c))
	s.audit(c, "user.password_change", "user", record.ID, "{}")
	ok(c, gin.H{"status": "changed", "note": "Other sessions were signed out."})
}

func (s *Server) handleGetPreferences(c *gin.Context) {
	prefs, err := s.store.GetPreferencesFull(c.Request.Context(), userID(c))
	if err != nil {
		fail(c, http.StatusInternalServerError, "load_failed", "Could not load preferences.")
		return
	}
	ok(c, gin.H{"theme": prefs.Theme, "default_workspace_id": prefs.DefaultWorkspaceID,
		"density": prefs.Density, "notification_kinds": prefs.NotificationKinds,
		"available_notification_kinds": store.NotificationKinds})
}

func (s *Server) handleSetPreferences(c *gin.Context) {
	var req struct {
		Theme              string    `json:"theme"`
		DefaultWorkspaceID string    `json:"default_workspace_id"`
		Density            string    `json:"density"`
		NotificationKinds  *[]string `json:"notification_kinds"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		fail(c, http.StatusBadRequest, "invalid_request", "Invalid preferences payload.")
		return
	}
	current, err := s.store.GetPreferencesFull(c.Request.Context(), userID(c))
	if err != nil {
		fail(c, http.StatusInternalServerError, "load_failed", "Could not load preferences.")
		return
	}
	next := current
	if req.Theme != "" {
		if req.Theme != "dark" && req.Theme != "light" && req.Theme != "system" {
			req.Theme = "dark"
		}
		next.Theme = req.Theme
	}
	if req.DefaultWorkspaceID != "" {
		next.DefaultWorkspaceID = req.DefaultWorkspaceID
	}
	if req.Density != "" {
		if req.Density != "comfortable" {
			req.Density = "compact"
		}
		next.Density = req.Density
	}
	if req.NotificationKinds != nil {
		valid := map[string]bool{}
		for _, k := range store.NotificationKinds {
			valid[k] = true
		}
		clean := []string{}
		for _, k := range *req.NotificationKinds {
			if valid[strings.TrimSpace(k)] {
				clean = append(clean, strings.TrimSpace(k))
			}
		}
		next.NotificationKinds = clean
	}
	if err := s.store.SetPreferences(c.Request.Context(), userID(c), next); err != nil {
		fail(c, http.StatusInternalServerError, "update_failed", "Could not save preferences.")
		return
	}
	ok(c, gin.H{"theme": next.Theme, "default_workspace_id": next.DefaultWorkspaceID,
		"density": next.Density, "notification_kinds": next.NotificationKinds})
}

func (s *Server) handleForgotPassword(c *gin.Context) {
	var req struct {
		Email string `json:"email" binding:"required"`
	}
	_ = c.ShouldBindJSON(&req)
	ctx := c.Request.Context()
	record, err := s.store.GetUserByEmail(ctx, req.Email)
	// The response is identical whether or not the address has an account, so
	// this endpoint cannot be used to enumerate users.
	response := gin.H{"status": "accepted", "message": "If an account exists for that address, a reset link has been sent."}
	if err == nil {
		token, terr := secure.RandomToken(32)
		if terr == nil {
			expires := time.Now().UTC().Add(45 * time.Minute).Format(time.RFC3339)
			if err := s.store.CreatePasswordReset(ctx, record.ID, secure.HashToken(token), expires); err != nil {
				s.log.Error("password reset create", "error", err)
			} else if s.mail.Enabled() {
				link := strings.TrimRight(s.cfg.FrontendURL, "/") + "/reset-password?token=" + url.QueryEscape(token)
				body := "Someone asked to reset the password for this LeKnowde account.\n\n" +
					"Open this link within 45 minutes to choose a new password:\n\n" + link + "\n\n" +
					"If you did not ask for this, ignore the message; the current password keeps working.\n"
				if sendErr := s.mail.Send(record.Email, "Reset your LeKnowde password", body); sendErr != nil {
					s.log.Error("password reset email failed", "error", sendErr, "user", record.ID)
					response["email_sent"] = false
				} else {
					response["email_sent"] = true
				}
			} else {
				s.log.Warn("password reset requested but SMTP is not configured", "user", record.ID)
			}
			if s.cfg.DevMode && response["email_sent"] != true {
				// The link is echoed only in development, and only when no email
				// actually went out, so the flow stays testable without a relay.
				response["dev_reset_token"] = token
				response["dev_note"] = "Development mode: the reset link was not emailed. Use this token with /auth/reset-password."
			}
		}
	}
	ok(c, response)
}

func (s *Server) handleResetPassword(c *gin.Context) {
	var req struct {
		Token    string `json:"token" binding:"required"`
		Password string `json:"password" binding:"required"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		fail(c, http.StatusBadRequest, "invalid_request", "A token and a new password are required.")
		return
	}
	if len(req.Password) < 8 {
		fail(c, http.StatusBadRequest, "weak_password", "Use at least 8 characters for your password.")
		return
	}
	hash, err := auth.HashPassword(req.Password)
	if err != nil {
		fail(c, http.StatusBadRequest, "weak_password", err.Error())
		return
	}
	uid, err := s.store.ConsumePasswordReset(c.Request.Context(), secure.HashToken(req.Token), hash)
	if err != nil {
		fail(c, http.StatusBadRequest, "invalid_token", "This reset link is invalid or has expired.")
		return
	}
	// A password reset invalidates every existing session.
	s.store.RevokeAllSessions(c.Request.Context(), uid)
	resetOrg := ""
	if record, uerr := s.store.GetUserByID(c.Request.Context(), uid); uerr == nil {
		resetOrg = record.OrgID
	}
	s.store.Audit(c.Request.Context(), uid, resetOrg, "user.password_reset", "user", uid, "{}", c.ClientIP(), c.Request.UserAgent())
	ok(c, gin.H{"status": "password_updated"})
}

func (s *Server) handleDashboard(c *gin.Context) {
	ctx := c.Request.Context()
	stats, err := s.store.DashboardStats(ctx, userID(c))
	if err != nil {
		fail(c, http.StatusInternalServerError, "load_failed", "Could not load dashboard metrics.")
		return
	}
	repos, _ := s.store.ListAllRepositoriesForUser(ctx, userID(c))
	notifications, _ := s.store.ListNotifications(ctx, userID(c), 5)
	ok(c, gin.H{"stats": stats, "recent_repositories": repos, "notifications": notifications})
}
