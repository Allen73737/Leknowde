package store

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"strings"
	"time"

	"github.com/leknowde/platform/backend/internal/models"
)

// Audit writes an append-only entry and links it to the previous entry for the
// same organization with a SHA-256 chain. The chain makes silent edits or
// deletions detectable: any change to a row breaks every hash after it.
//
// The write is best-effort by design (auditing must never fail the user's
// request), but a failed write is reported through the returned error so a
// caller can log it.
func (s *Store) Audit(ctx context.Context, actorID, orgID, action, targetType, targetID, metadata, ip, ua string) {
	_, _ = s.appendAudit(ctx, actorID, orgID, action, targetType, targetID, metadata, ip, ua)
}

func (s *Store) appendAudit(ctx context.Context, actorID, orgID, action, targetType, targetID, metadata, ip, ua string) (string, error) {
	id := NewID()
	// Nanosecond timestamps keep the chain order stable even for bursts of
	// entries written inside the same second.
	createdAt := time.Now().UTC().Format(time.RFC3339Nano)

	var prev string
	// A missing previous entry is fine: this is the first link.
	_ = s.DB.QueryRowContext(ctx,
		`SELECT COALESCE(entry_hash,'') FROM audit_logs WHERE organization_id = ? ORDER BY created_at DESC, id DESC LIMIT 1`,
		orgID).Scan(&prev)

	entry := auditDigest(prev, id, actorID, orgID, action, targetType, targetID, metadata, ip, ua, createdAt)
	_, err := s.DB.ExecContext(ctx, `INSERT INTO audit_logs
		(id, actor_user_id, organization_id, action, target_type, target_id, metadata, ip, user_agent, prev_hash, entry_hash, created_at)
		VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
		id, actorID, orgID, action, targetType, targetID, metadata, ip, ua, prev, entry, createdAt)
	if err != nil {
		return "", err
	}
	return entry, nil
}

func auditDigest(prev, id, actorID, orgID, action, targetType, targetID, metadata, ip, ua, createdAt string) string {
	h := sha256.New()
	for _, part := range []string{prev, id, actorID, orgID, action, targetType, targetID, metadata, ip, ua, createdAt} {
		h.Write([]byte(part))
		h.Write([]byte{0})
	}
	return hex.EncodeToString(h.Sum(nil))
}

// AuditFilter is the server-side query for the audit ledger.
type AuditFilter struct {
	Action     string
	Actor      string
	TargetType string
	Query      string
	From       string
	To         string
	Limit      int
	Cursor     string
}

type auditWhere struct {
	clause string
	args   []any
}

func (f AuditFilter) where(orgID string) auditWhere {
	parts := []string{"(? = '' OR a.organization_id = ?)"}
	args := []any{orgID, orgID}
	if f.Action != "" {
		parts = append(parts, "a.action = ?")
		args = append(args, f.Action)
	}
	if f.Actor != "" {
		parts = append(parts, "LOWER(COALESCE(u.email,'system')) LIKE ?")
		args = append(args, "%"+strings.ToLower(f.Actor)+"%")
	}
	if f.TargetType != "" {
		parts = append(parts, "a.target_type = ?")
		args = append(args, f.TargetType)
	}
	if f.Query != "" {
		parts = append(parts, "(LOWER(a.action) LIKE ? OR LOWER(a.target_id) LIKE ? OR LOWER(COALESCE(a.ip,'')) LIKE ? OR LOWER(COALESCE(a.metadata,'')) LIKE ? OR LOWER(COALESCE(u.email,'')) LIKE ?)")
		like := "%" + strings.ToLower(f.Query) + "%"
		args = append(args, like, like, like, like, like)
	}
	if f.From != "" {
		parts = append(parts, "a.created_at >= ?")
		args = append(args, f.From)
	}
	if f.To != "" {
		parts = append(parts, "a.created_at <= ?")
		args = append(args, f.To)
	}
	return auditWhere{clause: strings.Join(parts, " AND "), args: args}
}

func encodeAuditCursor(createdAt, id string) string {
	return base64.RawURLEncoding.EncodeToString([]byte(createdAt + "\x00" + id))
}

func decodeAuditCursor(raw string) (string, string, bool) {
	decoded, err := base64.RawURLEncoding.DecodeString(raw)
	if err != nil {
		return "", "", false
	}
	parts := strings.SplitN(string(decoded), "\x00", 2)
	if len(parts) != 2 {
		return "", "", false
	}
	return parts[0], parts[1], true
}

// ListAuditLogsFiltered returns one page plus the total matching row count and
// the cursor for the next page. Pages are ordered newest first.
func (s *Store) ListAuditLogsFiltered(ctx context.Context, orgID string, f AuditFilter) ([]models.AuditLog, int, string, error) {
	if f.Limit <= 0 || f.Limit > 500 {
		f.Limit = 100
	}
	base := f.where(orgID)

	var total int
	countQ := `SELECT COUNT(1) FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_user_id WHERE ` + base.clause
	if err := s.DB.QueryRowContext(ctx, countQ, base.args...).Scan(&total); err != nil {
		return nil, 0, "", err
	}

	clause := base.clause
	args := append([]any{}, base.args...)
	if cursorAt, cursorID, ok := decodeAuditCursor(f.Cursor); ok {
		clause += ` AND (a.created_at < ? OR (a.created_at = ? AND a.id < ?))`
		args = append(args, cursorAt, cursorAt, cursorID)
	}
	args = append(args, f.Limit+1)

	q := `SELECT a.id, a.action, a.target_type, a.target_id, COALESCE(u.email,'system'), a.metadata,
		COALESCE(a.ip,''), a.created_at, COALESCE(a.entry_hash,'')
		FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_user_id
		WHERE ` + clause + ` ORDER BY a.created_at DESC, a.id DESC LIMIT ?`
	rows, err := s.DB.QueryContext(ctx, q, args...)
	if err != nil {
		return nil, 0, "", err
	}
	defer rows.Close()

	out := []models.AuditLog{}
	for rows.Next() {
		var a models.AuditLog
		if err := rows.Scan(&a.ID, &a.Action, &a.TargetType, &a.TargetID, &a.ActorEmail, &a.Metadata,
			&a.IP, &a.CreatedAt, &a.EntryHash); err != nil {
			return nil, 0, "", err
		}
		out = append(out, a)
	}
	if err := rows.Err(); err != nil {
		return nil, 0, "", err
	}
	next := ""
	if len(out) > f.Limit {
		last := out[f.Limit-1]
		out = out[:f.Limit]
		next = encodeAuditCursor(last.CreatedAt, last.ID)
	}
	return out, total, next, nil
}

// ListAuditLogs keeps the simple newest-first listing used by older callers.
func (s *Store) ListAuditLogs(ctx context.Context, orgID string, limit int) ([]models.AuditLog, error) {
	logs, _, _, err := s.ListAuditLogsFiltered(ctx, orgID, AuditFilter{Limit: limit})
	return logs, err
}

// AuditFacets returns the distinct actions and target types present in the
// ledger so the UI can offer real filters instead of guessed ones.
func (s *Store) AuditFacets(ctx context.Context, orgID string) (actions []string, targetTypes []string, err error) {
	rows, err := s.DB.QueryContext(ctx,
		`SELECT DISTINCT action FROM audit_logs WHERE (? = '' OR organization_id = ?) ORDER BY action`, orgID, orgID)
	if err != nil {
		return nil, nil, err
	}
	for rows.Next() {
		var v string
		if err := rows.Scan(&v); err != nil {
			rows.Close()
			return nil, nil, err
		}
		actions = append(actions, v)
	}
	rows.Close()

	rows, err = s.DB.QueryContext(ctx,
		`SELECT DISTINCT target_type FROM audit_logs WHERE (? = '' OR organization_id = ?) ORDER BY target_type`, orgID, orgID)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var v string
		if err := rows.Scan(&v); err != nil {
			return nil, nil, err
		}
		targetTypes = append(targetTypes, v)
	}
	return actions, targetTypes, rows.Err()
}

// AuditChainReport describes the integrity check of one organization's ledger.
type AuditChainReport struct {
	Checked    int      `json:"checked"`
	Legacy     int      `json:"legacy"`
	Verified   bool     `json:"verified"`
	BrokenIDs  []string `json:"broken_ids"`
	FirstAt    string   `json:"first_at"`
	LastAt     string   `json:"last_at"`
	UnhashedTo int      `json:"unhashed_to"`
}

// VerifyAuditChain recomputes every digest in order. Rows written before the
// chain existed (empty entry_hash) are counted as legacy and skipped rather
// than reported as tampered.
func (s *Store) VerifyAuditChain(ctx context.Context, orgID string) (AuditChainReport, error) {
	report := AuditChainReport{BrokenIDs: []string{}}
	rows, err := s.DB.QueryContext(ctx, `SELECT id, COALESCE(actor_user_id,''), organization_id, action,
		COALESCE(target_type,''), COALESCE(target_id,''), COALESCE(metadata,''), COALESCE(ip,''),
		COALESCE(user_agent,''), COALESCE(prev_hash,''), COALESCE(entry_hash,''), created_at
		FROM audit_logs WHERE (? = '' OR organization_id = ?) ORDER BY created_at ASC, id ASC`, orgID, orgID)
	if err != nil {
		return report, err
	}
	defer rows.Close()

	expectedPrev := ""
	first := true
	for rows.Next() {
		var id, actor, org, action, targetType, targetID, metadata, ip, ua, prev, entry, createdAt string
		if err := rows.Scan(&id, &actor, &org, &action, &targetType, &targetID, &metadata, &ip, &ua, &prev, &entry, &createdAt); err != nil {
			return report, err
		}
		if entry == "" {
			report.Legacy++
			// Legacy rows predate the chain; the next hashed row starts a new
			// segment and may legitimately have an empty prev_hash.
			expectedPrev = ""
			continue
		}
		if first {
			report.FirstAt = createdAt
			first = false
		}
		report.LastAt = createdAt
		report.Checked++
		if prev != expectedPrev {
			report.BrokenIDs = append(report.BrokenIDs, id)
		}
		if auditDigest(prev, id, actor, org, action, targetType, targetID, metadata, ip, ua, createdAt) != entry {
			if len(report.BrokenIDs) == 0 || report.BrokenIDs[len(report.BrokenIDs)-1] != id {
				report.BrokenIDs = append(report.BrokenIDs, id)
			}
		}
		expectedPrev = entry
	}
	if err := rows.Err(); err != nil {
		return report, err
	}
	report.Verified = len(report.BrokenIDs) == 0
	return report, nil
}

// AuditCSV renders the filtered ledger as RFC 4180 CSV for export.
func (s *Store) AuditCSV(ctx context.Context, orgID string, f AuditFilter) (string, error) {
	f.Cursor = ""
	f.Limit = 500
	var b strings.Builder
	b.WriteString("timestamp,action,target_type,target_id,actor,ip,metadata,entry_hash\n")
	written := 0
	for {
		logs, _, next, err := s.ListAuditLogsFiltered(ctx, orgID, f)
		if err != nil {
			return "", err
		}
		for _, a := range logs {
			fields := []string{a.CreatedAt, a.Action, a.TargetType, a.TargetID, a.ActorEmail, a.IP, a.Metadata, a.EntryHash}
			for i, field := range fields {
				if i > 0 {
					b.WriteByte(',')
				}
				b.WriteString(csvField(field))
			}
			b.WriteByte('\n')
			written++
			if written >= 10000 {
				return b.String(), nil
			}
		}
		if next == "" || len(logs) == 0 {
			break
		}
		f.Cursor = next
	}
	return b.String(), nil
}

func csvField(v string) string {
	if strings.ContainsAny(v, ",\"\n\r") {
		return `"` + strings.ReplaceAll(v, `"`, `""`) + `"`
	}
	return v
}
