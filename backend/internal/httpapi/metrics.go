package httpapi

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"fmt"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/leknowde/platform/backend/internal/auth"
)

// requestIDKey is the context key shared by the request-ID middleware, the
// logger and every JSON error body.
const requestIDKey = "requestID"

// requestID returns a client-supplied identifier when it is present and sane,
// otherwise a random one. The value is echoed in the response header and every
// log line, so one request can be followed end to end.
func requestID() string {
	buf := make([]byte, 12)
	if _, err := rand.Read(buf); err != nil {
		return strconv.FormatInt(time.Now().UnixNano(), 36)
	}
	return hex.EncodeToString(buf)
}

func (s *Server) requestIDMiddleware() gin.HandlerFunc {
	return func(c *gin.Context) {
		id := strings.TrimSpace(c.GetHeader("X-Request-ID"))
		if len(id) == 0 || len(id) > 128 || strings.ContainsAny(id, "\r\n\t ") {
			id = requestID()
		}
		c.Set(requestIDKey, id)
		c.Header("X-Request-ID", id)
		c.Next()
	}
}

// ---------------------------------------------------------------------------
// Metrics
// ---------------------------------------------------------------------------

// durationBuckets are the histogram bucket edges in seconds. They span a fast
// cached read to a slow repository index request.
var durationBuckets = []float64{0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30}

type metricHistogram struct {
	counts []uint64
	sum    float64
	total  uint64
}

type metricsRegistry struct {
	mu          sync.Mutex
	requests    map[string]uint64
	durations   map[string]*metricHistogram
	rateLimited uint64
}

func newMetricsRegistry() *metricsRegistry {
	return &metricsRegistry{requests: map[string]uint64{}, durations: map[string]*metricHistogram{}}
}

func (m *metricsRegistry) observe(method string, status int, elapsed time.Duration) {
	key := method + "|" + strconv.Itoa(status)
	seconds := elapsed.Seconds()
	m.mu.Lock()
	defer m.mu.Unlock()
	m.requests[key]++
	h := m.durations[method]
	if h == nil {
		h = &metricHistogram{counts: make([]uint64, len(durationBuckets))}
		m.durations[method] = h
	}
	for i, edge := range durationBuckets {
		if seconds <= edge {
			h.counts[i]++
		}
	}
	h.sum += seconds
	h.total++
}

func (m *metricsRegistry) incRateLimited() {
	m.mu.Lock()
	m.rateLimited++
	m.mu.Unlock()
}

// render produces Prometheus text exposition format. Labels are limited to the
// HTTP method and numeric status, so no user-controlled text reaches the body.
func (m *metricsRegistry) render() string {
	m.mu.Lock()
	defer m.mu.Unlock()

	var b strings.Builder
	b.WriteString("# HELP leknowde_http_requests_total HTTP requests handled, by method and status.\n")
	b.WriteString("# TYPE leknowde_http_requests_total counter\n")
	requestKeys := make([]string, 0, len(m.requests))
	for k := range m.requests {
		requestKeys = append(requestKeys, k)
	}
	sort.Strings(requestKeys)
	for _, k := range requestKeys {
		method, status, _ := strings.Cut(k, "|")
		fmt.Fprintf(&b, "leknowde_http_requests_total{method=%q,status=%q} %d\n", method, status, m.requests[k])
	}

	b.WriteString("# HELP leknowde_http_request_duration_seconds Request duration in seconds.\n")
	b.WriteString("# TYPE leknowde_http_request_duration_seconds histogram\n")
	methods := make([]string, 0, len(m.durations))
	for method := range m.durations {
		methods = append(methods, method)
	}
	sort.Strings(methods)
	for _, method := range methods {
		h := m.durations[method]
		for i, edge := range durationBuckets {
			fmt.Fprintf(&b, "leknowde_http_request_duration_seconds_bucket{method=%q,le=%q} %d\n", method, formatEdge(edge), h.counts[i])
		}
		fmt.Fprintf(&b, "leknowde_http_request_duration_seconds_bucket{method=%q,le=\"+Inf\"} %d\n", method, h.total)
		fmt.Fprintf(&b, "leknowde_http_request_duration_seconds_sum{method=%q} %g\n", method, h.sum)
		fmt.Fprintf(&b, "leknowde_http_request_duration_seconds_count{method=%q} %d\n", method, h.total)
	}

	b.WriteString("# HELP leknowde_rate_limited_total Requests rejected by the rate limiter.\n")
	b.WriteString("# TYPE leknowde_rate_limited_total counter\n")
	fmt.Fprintf(&b, "leknowde_rate_limited_total %d\n", m.rateLimited)
	return b.String()
}

func formatEdge(v float64) string {
	return strconv.FormatFloat(v, 'g', -1, 64)
}

func (s *Server) metricsMiddleware() gin.HandlerFunc {
	return func(c *gin.Context) {
		start := time.Now()
		c.Next()
		s.metrics.observe(c.Request.Method, c.Writer.Status(), time.Since(start))
	}
}

func (s *Server) handleMetrics(c *gin.Context) {
	if s.cfg.MetricsToken != "" {
		provided := auth.BearerToken(c.GetHeader("Authorization"))
		if subtle.ConstantTimeCompare([]byte(provided), []byte(s.cfg.MetricsToken)) != 1 {
			c.Header("WWW-Authenticate", "Bearer")
			fail(c, http.StatusUnauthorized, "unauthenticated", "A metrics token is required.")
			return
		}
	}
	c.Header("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
	c.Header("Cache-Control", "no-store")
	c.String(http.StatusOK, s.metrics.render())
}

// handleReady is the readiness probe: it succeeds only when the database
// answers. Liveness stays on /health and deliberately does not touch the DB.
func (s *Server) handleReady(c *gin.Context) {
	ctx := c.Request.Context()
	start := time.Now()
	err := s.store.DB.PingContext(ctx)
	payload := gin.H{"status": "ready", "database": "ok", "duration_ms": time.Since(start).Milliseconds()}
	if err != nil {
		payload["status"] = "not_ready"
		payload["database"] = "unavailable"
		c.JSON(http.StatusServiceUnavailable, payload)
		return
	}
	c.JSON(http.StatusOK, payload)
}
