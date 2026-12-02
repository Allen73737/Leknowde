package httpapi

import (
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/leknowde/platform/backend/internal/platform"
	"github.com/leknowde/platform/backend/internal/store"
)

func (s *Server) handleListNotifications(c *gin.Context) {
	ctx := c.Request.Context()
	list, err := s.store.ListNotifications(ctx, userID(c), queryInt(c, "limit", 60, 1, 200))
	if err != nil {
		fail(c, http.StatusInternalServerError, "load_failed", "Could not load notifications.")
		return
	}
	unread := 0
	counts := map[string]int{}
	for _, n := range list {
		counts[n.Kind]++
		if !n.Read {
			unread++
		}
	}
	ok(c, gin.H{
		"notifications": list,
		"unread":        unread,
		"kinds":         store.NotificationKinds,
		"counts":        counts,
		"polled_at":     platform.Now(),
	})
}

func (s *Server) handleReadNotifications(c *gin.Context) {
	var req struct {
		ID   string `json:"id"`
		Read *bool  `json:"read"`
	}
	_ = c.ShouldBindJSON(&req)
	read := true
	if req.Read != nil {
		read = *req.Read
	}
	if err := s.store.MarkNotificationsRead(c.Request.Context(), userID(c), req.ID, read); err != nil {
		fail(c, http.StatusInternalServerError, "update_failed", "Could not update notifications.")
		return
	}
	ok(c, gin.H{"status": "updated", "read": read})
}

func (s *Server) auditFilter(c *gin.Context) store.AuditFilter {
	f := store.AuditFilter{
		Action:     strings.TrimSpace(c.Query("action")),
		Actor:      strings.TrimSpace(c.Query("actor")),
		TargetType: strings.TrimSpace(c.Query("target_type")),
		Query:      strings.TrimSpace(c.Query("q")),
		From:       normaliseDate(c.Query("from"), false),
		To:         normaliseDate(c.Query("to"), true),
		Limit:      queryInt(c, "limit", 100, 1, 500),
		Cursor:     c.Query("cursor"),
	}
	return f
}

// normaliseDate accepts a full RFC3339 timestamp or a plain YYYY-MM-DD date and
// expands a bare date to the start or end of that day (UTC).
func normaliseDate(value string, endOfDay bool) string {
	value = strings.TrimSpace(value)
	if len(value) == 10 {
		if endOfDay {
			return value + "T23:59:59Z"
		}
		return value + "T00:00:00Z"
	}
	return value
}

func (s *Server) handleAuditLogs(c *gin.Context) {
	ctx := c.Request.Context()
	filter := s.auditFilter(c)
	logs, total, next, err := s.store.ListAuditLogsFiltered(ctx, orgID(c), filter)
	if err != nil {
		fail(c, http.StatusInternalServerError, "load_failed", "Could not load the audit log.")
		return
	}
	payload := gin.H{
		"logs":   logs,
		"total":  total,
		"next":   next,
		"limit":  filter.Limit,
		"filter": gin.H{"action": filter.Action, "actor": filter.Actor, "target_type": filter.TargetType,
			"q": filter.Query, "from": filter.From, "to": filter.To},
	}
	if c.Query("facets") == "1" {
		actions, targetTypes, ferr := s.store.AuditFacets(ctx, orgID(c))
		if ferr == nil {
			payload["actions"] = actions
			payload["target_types"] = targetTypes
		}
	}
	ok(c, payload)
}

func (s *Server) handleAuditVerify(c *gin.Context) {
	report, err := s.store.VerifyAuditChain(c.Request.Context(), orgID(c))
	if err != nil {
		fail(c, http.StatusInternalServerError, "verify_failed", "Could not verify the audit chain.")
		return
	}
	ok(c, gin.H{"chain": report})
}

func (s *Server) handleAuditExport(c *gin.Context) {
	csv, err := s.store.AuditCSV(c.Request.Context(), orgID(c), s.auditFilter(c))
	if err != nil {
		fail(c, http.StatusInternalServerError, "export_failed", "Could not export the audit log.")
		return
	}
	s.audit(c, "audit.export", "audit_log", "", "{}")
	c.Header("Content-Type", "text/csv; charset=utf-8")
	c.Header("Content-Disposition", `attachment; filename="leknowde-audit-log.csv"`)
	c.String(http.StatusOK, csv)
}
