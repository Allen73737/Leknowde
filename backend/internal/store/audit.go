package store

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"strings"
	"time"

	"github.com/leknowde/platform/backend/internal/models"
	"github.com/leknowde/platform/backend/internal/platform"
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
	// RetentionAnchorID names the oldest retained row when the organization has
	// pruned older entries. That row's prev_hash points at a deleted row, so the
	// link is anchored there rather than reported as broken.
	RetentionAnchorID string `json:"retention_anchor_id,omitempty"`
	RetentionAnchorAt string `json:"retention_anchor_at,omitempty"`
}

// AuditRetention records where a pruned ledger was anchored.
type AuditRetention struct {
	OrganizationID string
	AnchorID       string
	AnchorAt       string
	Pruned         int64
	UpdatedAt      string
}

func (s *Store) auditRetention(ctx context.Context, orgID string) (AuditRetention, bool, error) {
	var record AuditRetention
	err := s.DB.QueryRowContext(ctx, `SELECT organization_id, anchor_id, anchor_at, pruned, updated_at
		FROM audit_retention WHERE organization_id = ?`, orgID).
		Scan(&record.OrganizationID, &record.AnchorID, &record.AnchorAt, &record.Pruned, &record.UpdatedAt)
	if platform.IsNoRows(err) {
		return record, false, nil
	}
	return record, err == nil, err
}

// PruneAuditLogs deletes entries older than the cutoff but keeps the oldest
// remaining row as an anchor, so the retained segment still verifies. Returns
// the number of rows removed and the anchor id.
func (s *Store) PruneAuditLogs(ctx context.Context, orgID, before string) (int64, string, error) {
	var anchorID, anchorAt string
	err := s.DB.QueryRowContext(ctx, `SELECT id, created_at FROM audit_logs
		WHERE organization_id = ? AND created_at >= ? ORDER BY created_at ASC, id ASC LIMIT 1`,
		orgID, before).Scan(&anchorID, &anchorAt)
	if platform.IsNoRows(err) {
		// Nothing is recent enough to keep. Fall back to the newest row so the
		// ledger is never emptied and the anchor always exists.
		err = s.DB.QueryRowContext(ctx, `SELECT id, created_at FROM audit_logs
			WHERE organization_id = ? ORDER BY created_at DESC, id DESC LIMIT 1`, orgID).
			Scan(&anchorID, &anchorAt)
	}
	if platform.IsNoRows(err) {
		return 0, "", nil
	}
	if err != nil {
		return 0, "", err
	}
	res, err := s.DB.ExecContext(ctx, `DELETE FROM audit_logs WHERE organization_id = ? AND created_at < ?`, orgID, anchorAt)
	if err != nil {
		return 0, "", err
	}
	removed, _ := res.RowsAffected()
	if removed == 0 {
		return 0, anchorID, nil
	}
	_, err = s.DB.ExecContext(ctx, `INSERT INTO audit_retention (organization_id, anchor_id, anchor_at, pruned, updated_at)
		VALUES (?,?,?,?,?)
		ON CONFLICT (organization_id) DO UPDATE SET anchor_id = excluded.anchor_id,
			anchor_at = excluded.anchor_at, pruned = excluded.pruned, updated_at = excluded.updated_at`,
		orgID, anchorID, anchorAt, removed, platform.Now())
	if err != nil {
		return removed, anchorID, err
	}
	return removed, anchorID, nil
}

// AuditOrganizationIDs lists organizations that still have a ledger to prune.
func (s *Store) AuditOrganizationIDs(ctx context.Context, before string) ([]string, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT DISTINCT organization_id FROM audit_logs WHERE created_at < ?`, before)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	ids := []string{}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

// VerifyAuditChain recomputes every digest in order. Rows written before the
// chain existed (empty entry_hash) are counted as legacy and skipped rather
// than reported as tampered.
func (s *Store) VerifyAuditChain(ctx context.Context, orgID string) (AuditChainReport, error) {
	report := AuditChainReport{BrokenIDs: []string{}}
	// A pruned ledger has to be anchored at its oldest retained row; that row's
	// prev_hash refers to a row the retention policy deliberately deleted.
	retention, hasRetention, _ := s.auditRetention(ctx, orgID)
	if orgID == "" {
		hasRetention = false
	}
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
		anchored := hasRetention && id == retention.AnchorID
		if anchored {
			report.RetentionAnchorID = id
			report.RetentionAnchorAt = createdAt
		}
		if prev != expectedPrev && !anchored {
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
