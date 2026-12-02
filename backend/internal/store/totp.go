package store

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"strings"

	"github.com/leknowde/platform/backend/internal/platform"
)

// SetTOTPPending stores a freshly generated secret without enabling 2FA. The
// secret is encrypted with the same AES-GCM cipher used for provider tokens.
func (s *Store) SetTOTPPending(ctx context.Context, userID, secretEnc string) error {
	_, err := s.DB.ExecContext(ctx,
		`UPDATE users SET totp_secret_enc = ?, totp_enabled = 0, totp_recovery_enc = '', updated_at = ? WHERE id = ?`,
		secretEnc, platform.Now(), userID)
	return err
}

// EnableTOTP activates 2FA and stores hashed recovery codes.
func (s *Store) EnableTOTP(ctx context.Context, userID, secretEnc, recoveryEnc string) error {
	_, err := s.DB.ExecContext(ctx,
		`UPDATE users SET totp_secret_enc = ?, totp_enabled = 1, totp_recovery_enc = ?, updated_at = ? WHERE id = ?`,
		secretEnc, recoveryEnc, platform.Now(), userID)
	return err
}

// DisableTOTP removes the secret and every recovery code.
func (s *Store) DisableTOTP(ctx context.Context, userID string) error {
	_, err := s.DB.ExecContext(ctx,
		`UPDATE users SET totp_secret_enc = '', totp_enabled = 0, totp_recovery_enc = '', updated_at = ? WHERE id = ?`,
		platform.Now(), userID)
	return err
}

// DecryptedTOTPSecret returns the plaintext TOTP secret, if one is stored.
func (s *Store) DecryptedTOTPSecret(enc string) (string, error) {
	if enc == "" {
		return "", nil
	}
	return s.Cipher.Decrypt(enc)
}

func hashRecoveryCode(code string) string {
	sum := sha256.Sum256([]byte(strings.ToUpper(strings.TrimSpace(code))))
	return hex.EncodeToString(sum[:])
}

// EncodeRecoveryCodes hashes codes and encrypts the JSON list for storage.
func (s *Store) EncodeRecoveryCodes(codes []string) (string, error) {
	hashes := make([]string, 0, len(codes))
	for _, c := range codes {
		hashes = append(hashes, hashRecoveryCode(c))
	}
	raw, err := json.Marshal(hashes)
	if err != nil {
		return "", err
	}
	return s.Cipher.Encrypt(string(raw))
}

// ConsumeRecoveryCode removes a matching recovery code and reports whether it
// was valid. A code can only be used once.
func (s *Store) ConsumeRecoveryCode(ctx context.Context, userID, recoveryEnc, code string) (bool, error) {
	if recoveryEnc == "" {
		return false, nil
	}
	plain, err := s.Cipher.Decrypt(recoveryEnc)
	if err != nil {
		return false, err
	}
	var hashes []string
	if err := json.Unmarshal([]byte(plain), &hashes); err != nil {
		return false, err
	}
	target := hashRecoveryCode(code)
	found := -1
	for i, h := range hashes {
		if h == target {
			found = i
			break
		}
	}
	if found == -1 {
		return false, nil
	}
	hashes = append(hashes[:found], hashes[found+1:]...)
	raw, err := json.Marshal(hashes)
	if err != nil {
		return false, err
	}
	enc, err := s.Cipher.Encrypt(string(raw))
	if err != nil {
		return false, err
	}
	if _, err := s.DB.ExecContext(ctx, `UPDATE users SET totp_recovery_enc = ?, updated_at = ? WHERE id = ?`,
		enc, platform.Now(), userID); err != nil {
		return false, err
	}
	return true, nil
}

// RemainingRecoveryCodes counts unused recovery codes.
func (s *Store) RemainingRecoveryCodes(recoveryEnc string) int {
	if recoveryEnc == "" {
		return 0
	}
	plain, err := s.Cipher.Decrypt(recoveryEnc)
	if err != nil {
		return 0
	}
	var hashes []string
	if err := json.Unmarshal([]byte(plain), &hashes); err != nil {
		return 0
	}
	return len(hashes)
}
