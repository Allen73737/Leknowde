package config

import (
	"os"
	"strconv"
	"strings"
)

// Config is the complete runtime configuration for the LeKnowde API.
// Every value is environment driven so the same binary runs locally and in
// container platforms without code changes.
type Config struct {
	Env            string
	Port           string
	DatabaseURL    string
	JWTSecret      string
	EncryptionKey  string
	AllowedOrigins []string
	FrontendURL    string
	PublicAPIURL   string

	AIServiceURL    string
	AIInternalToken string
	AITimeoutSec    int

	GitHubClientID     string
	GitHubClientSecret string
	GitHubRedirectURL  string

	SMTPAddr     string
	SMTPFrom     string
	SMTPUsername string
	SMTPPassword string
	SMTPTLS      string

	DevMode         bool
	MaxFilesPerRepo int
	MaxFileBytes    int64
	WorkerCount     int
	RateLimitPerMin int
	LogLevel        string

	// ArchiveMaxBytes caps the compressed size of one uploaded source archive.
	// ArchiveMaxUncompressed caps everything inside it after decompression.
	ArchiveMaxBytes        int64
	ArchiveMaxUncompressed int64

	// StepUpWindowMinutes is how long a password confirmation unlocks
	// destructive actions on the same session.
	StepUpWindowMinutes int
	// DigestIntervalHours controls how often the digest sweep runs. It never
	// mails the same account twice inside 20 hours.
	DigestIntervalHours int
	// NotificationRetentionDays is the age at which read notifications are
	// deleted. Unread rows are kept so a digest cannot lose a message.
	NotificationRetentionDays int
	// MetricsToken, when set, requires Authorization: Bearer <token> on
	// /metrics so the counters are not exposed by an open port.
	MetricsToken string
	// AuditRetentionDays prunes ledger entries older than this. Zero keeps the
	// ledger forever, which is the safe default; pruning anchors the retained
	// segment so verification still passes.
	AuditRetentionDays int
}

func env(key, fallback string) string {
	if v, ok := os.LookupEnv(key); ok && strings.TrimSpace(v) != "" {
		return v
	}
	return fallback
}

func envInt(key string, fallback int) int {
	if v, ok := os.LookupEnv(key); ok {
		if n, err := strconv.Atoi(strings.TrimSpace(v)); err == nil {
			return n
		}
	}
	return fallback
}

func envBool(key string, fallback bool) bool {
	if v, ok := os.LookupEnv(key); ok {
		switch strings.ToLower(strings.TrimSpace(v)) {
		case "1", "true", "yes", "on":
			return true
		case "0", "false", "no", "off":
			return false
		}
	}
	return fallback
}

func Load() Config {
	envName := env("LEKNOWDE_ENV", "development")
	cfg := Config{
		Env:            envName,
		Port:           env("PORT", "8080"),
		DatabaseURL:    env("DATABASE_URL", "file:./data/leknowde.db"),
		JWTSecret:      env("JWT_SECRET", "dev-only-insecure-jwt-secret-change-me-please-32"),
		EncryptionKey:  env("ENCRYPTION_KEY", ""),
		AllowedOrigins: strings.Split(env("ALLOWED_ORIGINS", "http://localhost:3000"), ","),
		FrontendURL:    env("FRONTEND_URL", "http://localhost:3000"),
		PublicAPIURL:   env("PUBLIC_API_URL", "http://localhost:8080"),

		AIServiceURL:    env("AI_SERVICE_URL", "http://localhost:8000"),
		AIInternalToken: env("AI_INTERNAL_TOKEN", "dev-internal-token"),
		AITimeoutSec:    envInt("AI_TIMEOUT_SECONDS", 120),

		GitHubClientID:     env("GITHUB_CLIENT_ID", ""),
		GitHubClientSecret: env("GITHUB_CLIENT_SECRET", ""),
		GitHubRedirectURL:  env("GITHUB_REDIRECT_URL", "http://localhost:8080/api/v1/integrations/github/callback"),

		SMTPAddr:     env("SMTP_ADDR", ""),
		SMTPFrom:     env("SMTP_FROM", ""),
		SMTPUsername: env("SMTP_USERNAME", ""),
		SMTPPassword: env("SMTP_PASSWORD", ""),
		SMTPTLS:      env("SMTP_TLS", "auto"),

		DevMode:         envBool("LEKNOWDE_DEV_MODE", envName != "production"),
		MaxFilesPerRepo: envInt("MAX_FILES_PER_REPO", 4000),
		MaxFileBytes:    int64(envInt("MAX_FILE_BYTES", 512*1024)),
		WorkerCount:     envInt("INDEX_WORKER_COUNT", 2),
		RateLimitPerMin: envInt("RATE_LIMIT_PER_MINUTE", 240),
		LogLevel:        env("LOG_LEVEL", "info"),

		ArchiveMaxBytes:        int64(envInt("ARCHIVE_MAX_BYTES", 16*1024*1024)),
		ArchiveMaxUncompressed: int64(envInt("ARCHIVE_MAX_UNCOMPRESSED_BYTES", 64*1024*1024)),

		StepUpWindowMinutes:       envInt("STEP_UP_WINDOW_MINUTES", 30),
		DigestIntervalHours:       envInt("DIGEST_INTERVAL_HOURS", 6),
		NotificationRetentionDays: envInt("NOTIFICATION_RETENTION_DAYS", 30),
		MetricsToken:              env("METRICS_TOKEN", ""),
		AuditRetentionDays:        envInt("AUDIT_RETENTION_DAYS", 0),
	}
	if cfg.JWTSecret == "dev-only-insecure-jwt-secret-change-me-please-32" && cfg.Env == "production" {
		panic("JWT_SECRET must be set in production")
	}
	for i := range cfg.AllowedOrigins {
		cfg.AllowedOrigins[i] = strings.TrimSpace(cfg.AllowedOrigins[i])
	}
	return cfg
}

// IsPostgres reports whether the configured database URL targets PostgreSQL.
func (c Config) IsPostgres() bool {
	u := strings.ToLower(c.DatabaseURL)
	return strings.HasPrefix(u, "postgres://") || strings.HasPrefix(u, "postgresql://")
}
