package httpapi

import (
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/leknowde/platform/backend/internal/auth"
	"github.com/leknowde/platform/backend/internal/store"
	"github.com/leknowde/platform/backend/internal/totp"
)

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------

func (s *Server) handleListSessions(c *gin.Context) {
	list, err := s.store.ListSessions(c.Request.Context(), userID(c), sessionID(c))
	if err != nil {
		fail(c, http.StatusInternalServerError, "load_failed", "Could not load sessions.")
		return
	}
	ok(c, gin.H{"sessions": list, "count": len(list)})
}

func (s *Server) handleRevokeSession(c *gin.Context) {
	var req struct {
		ID string `json:"id"`
	}
	_ = c.ShouldBindJSON(&req)
	if err := s.store.RevokeSession(c.Request.Context(), userID(c), strings.TrimSpace(req.ID), sessionID(c)); err != nil {
		fail(c, http.StatusInternalServerError, "update_failed", "Could not revoke the session.")
		return
	}
	action := "user.session_revoke"
	if req.ID == "" {
		action = "user.session_revoke_others"
	}
	s.audit(c, action, "session", req.ID, "{}")
	ok(c, gin.H{"status": "revoked"})
}

// ---------------------------------------------------------------------------
// Two-factor authentication (TOTP, RFC 6238)
// ---------------------------------------------------------------------------

// verifySecondFactor accepts a current TOTP code or a single-use recovery code.
func (s *Server) verifySecondFactor(c *gin.Context, record store.UserRecord, code string) (bool, error) {
	code = strings.TrimSpace(code)
	secret, err := s.store.DecryptedTOTPSecret(record.TOTPSecretEnc)
	if err != nil {
		return false, err
	}
	if secret != "" && totp.Validate(secret, code, time.Now()) {
		return true, nil
	}
	// Fall back to recovery codes. These are 10 hex characters, not 6 digits.
	if len(totp.NormaliseRecoveryCode(code)) >= 8 {
		return s.store.ConsumeRecoveryCode(c.Request.Context(), record.ID, record.TOTPRecoveryEnc, code)
	}
	return false, nil
}

func (s *Server) handleTOTPStatus(c *gin.Context) {
	record, err := s.store.GetUserByID(c.Request.Context(), userID(c))
	if err != nil {
		fail(c, http.StatusUnauthorized, "invalid_session", "This account is no longer available.")
		return
	}
	ok(c, gin.H{
		"enabled":         record.TOTPEnabled,
		"pending":         !record.TOTPEnabled && record.TOTPSecretEnc != "",
		"recovery_remaining": s.store.RemainingRecoveryCodes(record.TOTPRecoveryEnc),
		"algorithm":       "SHA1",
		"digits":          totp.Digits,
		"period_seconds":  totp.Period,
	})
}

func (s *Server) handleTOTPSetup(c *gin.Context) {
	ctx := c.Request.Context()
	record, err := s.store.GetUserByID(ctx, userID(c))
	if err != nil {
		fail(c, http.StatusUnauthorized, "invalid_session", "This account is no longer available.")
		return
	}
	if record.TOTPEnabled {
		fail(c, http.StatusConflict, "already_enabled", "Two-factor authentication is already enabled. Disable it first to re-enrol.")
		return
	}
	secret, err := totp.GenerateSecret()
	if err != nil {
		fail(c, http.StatusInternalServerError, "setup_failed", "Could not generate a secret.")
		return
	}
	enc, err := s.store.Cipher.Encrypt(secret)
	if err != nil {
		fail(c, http.StatusInternalServerError, "setup_failed", "Could not store the secret.")
		return
	}
	if err := s.store.SetTOTPPending(ctx, record.ID, enc); err != nil {
		fail(c, http.StatusInternalServerError, "setup_failed", "Could not store the secret.")
		return
	}
	ok(c, gin.H{
		"secret":           secret,
		"otpauth_url":      totp.ProvisioningURL("LeKnowde", record.Email, secret),
		"digits":           totp.Digits,
		"period_seconds":   totp.Period,
		"algorithm":        "SHA1",
		"note":             "Scan the otpauth URL in your authenticator app, then confirm a code to finish enrolment.",
	})
}

func (s *Server) handleTOTPEnable(c *gin.Context) {
	ctx := c.Request.Context()
	var req struct {
		Code string `json:"code" binding:"required"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		fail(c, http.StatusBadRequest, "invalid_request", "Enter the 6-digit code from your authenticator app.")
		return
	}
	record, err := s.store.GetUserByID(ctx, userID(c))
	if err != nil {
		fail(c, http.StatusUnauthorized, "invalid_session", "This account is no longer available.")
		return
	}
	if record.TOTPEnabled {
		fail(c, http.StatusConflict, "already_enabled", "Two-factor authentication is already enabled.")
		return
	}
	secret, err := s.store.DecryptedTOTPSecret(record.TOTPSecretEnc)
	if err != nil || secret == "" {
		fail(c, http.StatusBadRequest, "no_setup", "Start enrolment before confirming a code.")
		return
	}
	if !totp.Validate(secret, req.Code, time.Now()) {
		fail(c, http.StatusBadRequest, "invalid_code", "That code did not match. Check your device clock and try again.")
		return
	}
	codes, err := totp.GenerateRecoveryCodes(8)
	if err != nil {
		fail(c, http.StatusInternalServerError, "enable_failed", "Could not generate recovery codes.")
		return
	}
	recoveryEnc, err := s.store.EncodeRecoveryCodes(codes)
	if err != nil {
		fail(c, http.StatusInternalServerError, "enable_failed", "Could not store recovery codes.")
		return
	}
	if err := s.store.EnableTOTP(ctx, record.ID, record.TOTPSecretEnc, recoveryEnc); err != nil {
		fail(c, http.StatusInternalServerError, "enable_failed", "Could not enable two-factor authentication.")
		return
	}
	// Enabling 2FA signs out every other device.
	_ = s.store.RevokeSession(ctx, record.ID, "", sessionID(c))
	s.audit(c, "user.totp_enable", "user", record.ID, "{}")
	ok(c, gin.H{"status": "enabled", "recovery_codes": codes,
		"note": "Store these codes somewhere safe. Each can be used once if you lose your authenticator."})
}

func (s *Server) handleTOTPDisable(c *gin.Context) {
	ctx := c.Request.Context()
	var req struct {
		Password string `json:"password" binding:"required"`
		Code     string `json:"code"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		fail(c, http.StatusBadRequest, "invalid_request", "Enter your password to disable two-factor authentication.")
		return
	}
	record, err := s.store.GetUserByID(ctx, userID(c))
	if err != nil || !auth.CheckPassword(record.PasswordHash, req.Password) {
		fail(c, http.StatusForbidden, "invalid_credentials", "That password is not correct.")
		return
	}
	if !record.TOTPEnabled {
		fail(c, http.StatusBadRequest, "not_enabled", "Two-factor authentication is not enabled.")
		return
	}
	// A current code is required as well, so a stolen password alone cannot
	// remove the second factor.
	if ok, verr := s.verifySecondFactor(c, record, req.Code); verr != nil || !ok {
		fail(c, http.StatusForbidden, "invalid_code", "Enter a current authenticator or recovery code to disable two-factor authentication.")
		return
	}
	if err := s.store.DisableTOTP(ctx, record.ID); err != nil {
		fail(c, http.StatusInternalServerError, "disable_failed", "Could not disable two-factor authentication.")
		return
	}
	s.audit(c, "user.totp_disable", "user", record.ID, "{}")
	ok(c, gin.H{"status": "disabled"})
}

// ---------------------------------------------------------------------------
// Org-wide symbol search
// ---------------------------------------------------------------------------

func (s *Server) handleSearchSymbols(c *gin.Context) {
	q := strings.TrimSpace(c.Query("q"))
	if len(q) < 2 {
		ok(c, gin.H{"symbols": []any{}, "query": q, "scope": "all_repositories"})
		return
	}
	hits, err := s.store.SearchSymbolsForUser(c.Request.Context(), userID(c), q, queryInt(c, "limit", 20, 1, 50))
	if err != nil {
		fail(c, http.StatusInternalServerError, "search_failed", "Could not search symbols.")
		return
	}
	ok(c, gin.H{"symbols": hits, "query": q, "scope": "all_repositories", "count": len(hits)})
}
