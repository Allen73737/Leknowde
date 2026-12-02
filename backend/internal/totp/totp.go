// Package totp implements RFC 6238 time-based one-time passwords without a
// third-party dependency. It is compatible with Google Authenticator, 1Password,
// Authy and any other standard TOTP client (SHA-1, 6 digits, 30 second step).
package totp

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha1"
	"crypto/subtle"
	"encoding/base32"
	"encoding/binary"
	"fmt"
	"net/url"
	"strings"
	"time"
)

const (
	// Digits is the code length every mainstream authenticator supports.
	Digits = 6
	// Period is the standard 30 second step.
	Period = 30
	// Skew accepts the previous and next step to tolerate clock drift.
	Skew = 1
)

var encoding = base32.StdEncoding.WithPadding(base32.NoPadding)

// GenerateSecret returns a 160-bit base32 secret, the size RFC 4226 recommends
// for HMAC-SHA1.
func GenerateSecret() (string, error) {
	buf := make([]byte, 20)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return encoding.EncodeToString(buf), nil
}

// Code computes the code for a given counter value.
func Code(secret string, counter uint64) (string, error) {
	key, err := decodeSecret(secret)
	if err != nil {
		return "", err
	}
	var buf [8]byte
	binary.BigEndian.PutUint64(buf[:], counter)
	mac := hmac.New(sha1.New, key)
	mac.Write(buf[:])
	sum := mac.Sum(nil)
	offset := sum[len(sum)-1] & 0x0f
	value := (uint32(sum[offset])&0x7f)<<24 |
		uint32(sum[offset+1])<<16 |
		uint32(sum[offset+2])<<8 |
		uint32(sum[offset+3])
	mod := uint32(1)
	for i := 0; i < Digits; i++ {
		mod *= 10
	}
	return fmt.Sprintf("%0*d", Digits, value%mod), nil
}

// CodeAt computes the code for a wall-clock instant.
func CodeAt(secret string, t time.Time) (string, error) {
	return Code(secret, uint64(t.Unix()/Period))
}

// Validate checks a user-supplied code, accepting +/- Skew steps. Comparison is
// constant time.
func Validate(secret, code string, now time.Time) bool {
	code = strings.TrimSpace(code)
	if len(code) != Digits {
		return false
	}
	counter := uint64(now.Unix() / Period)
	for delta := -Skew; delta <= Skew; delta++ {
		candidate, err := Code(secret, uint64(int64(counter)+int64(delta)))
		if err != nil {
			return false
		}
		if subtle.ConstantTimeCompare([]byte(candidate), []byte(code)) == 1 {
			return true
		}
	}
	return false
}

// ProvisioningURL builds the otpauth:// URI that authenticator apps import,
// usually by scanning it as a QR code.
func ProvisioningURL(issuer, account, secret string) string {
	label := url.PathEscape(issuer + ":" + account)
	q := url.Values{}
	q.Set("secret", secret)
	q.Set("issuer", issuer)
	q.Set("algorithm", "SHA1")
	q.Set("digits", fmt.Sprintf("%d", Digits))
	q.Set("period", fmt.Sprintf("%d", Period))
	return "otpauth://totp/" + label + "?" + q.Encode()
}

// GenerateRecoveryCodes returns count single-use codes. Each is 10 hex
// characters, grouped for readability when shown once.
func GenerateRecoveryCodes(count int) ([]string, error) {
	out := make([]string, 0, count)
	for i := 0; i < count; i++ {
		buf := make([]byte, 5)
		if _, err := rand.Read(buf); err != nil {
			return nil, err
		}
		out = append(out, strings.ToUpper(fmt.Sprintf("%x", buf)))
	}
	return out, nil
}

// NormaliseRecoveryCode strips separators and upper-cases a code so entry is
// forgiving.
func NormaliseRecoveryCode(code string) string {
	replacer := strings.NewReplacer("-", "", " ", "", "\t", "")
	return strings.ToUpper(replacer.Replace(strings.TrimSpace(code)))
}

func decodeSecret(secret string) ([]byte, error) {
	s := strings.ToUpper(strings.ReplaceAll(strings.TrimSpace(secret), " ", ""))
	return encoding.DecodeString(s)
}
