package check

import (
	"context"
	"testing"

	"github.com/leknowde/platform/backend/internal/config"
	"github.com/leknowde/platform/backend/internal/platform"
	"github.com/leknowde/platform/backend/internal/store"
)

func TestParseConfigLicencePolicy(t *testing.T) {
	cfg, err := ParseConfig([]byte(`{"license_allow":["MIT","Apache-2.0"],"license_deny":["GPL-*"]}`))
	if err != nil {
		t.Fatalf("parse config: %v", err)
	}
	if len(cfg.LicenseAllow) != 2 || cfg.LicenseAllow[0] != "MIT" {
		t.Errorf("allow list not parsed: %+v", cfg.LicenseAllow)
	}
	if len(cfg.LicenseDeny) != 1 || cfg.LicenseDeny[0] != "GPL-*" {
		t.Errorf("deny list not parsed: %+v", cfg.LicenseDeny)
	}
	if !licenseMatchesAny("GPL-3.0-only", cfg.LicenseDeny) {
		t.Errorf("wildcard deny pattern should match GPL-3.0-only")
	}
	if licenseMatchesAny("MIT", cfg.LicenseDeny) {
		t.Errorf("deny pattern must not match MIT")
	}
	if !licenseMatchesAny("mit", cfg.LicenseAllow) {
		t.Errorf("licence matching should be case-insensitive")
	}
}

func TestEvaluateLicencePolicy(t *testing.T) {
	ctx := context.Background()
	db, err := platform.Open(config.Config{DatabaseURL: "file:check-license-test?mode=memory&cache=shared"})
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	defer db.Close()
	if err := platform.Migrate(ctx, db); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	st := store.New(db, nil)
	user, err := st.CreateUser(ctx, "check-license@example.com", "hash", "Check Test")
	if err != nil {
		t.Fatalf("create user: %v", err)
	}
	workspaces, err := st.ListWorkspaces(ctx, user.ID, "")
	if err != nil || len(workspaces) == 0 {
		t.Fatalf("list workspaces: %v", err)
	}
	repo, err := st.CreateRepository(ctx, store.NewRepository{
		WorkspaceID: workspaces[0].ID, Provider: "demo", Owner: "acme", Name: "license", DefaultBranch: "main",
	})
	if err != nil {
		t.Fatalf("create repo: %v", err)
	}
	lock := `{
		"lockfileVersion": 3,
		"packages": {
			"node_modules/mit-pkg": {"version": "1.0.0", "license": "MIT"},
			"node_modules/gpl-pkg": {"version": "1.0.0", "license": "GPL-3.0-only"},
			"node_modules/unknown-pkg": {"version": "1.0.0"}
		}
	}`
	if _, err := st.UpsertFile(ctx, repo.ID, "main", store.FileInput{
		Path: "package-lock.json", BlobSHA: "sha-lock", Size: len(lock), Language: "JSON",
		Content: lock, LineCount: 10,
	}); err != nil {
		t.Fatalf("upsert lockfile: %v", err)
	}
	if err := st.SetRepositoryStatus(ctx, repo.ID, "ready", ""); err != nil {
		t.Fatalf("set status: %v", err)
	}
	repo, err = st.GetRepository(ctx, repo.ID)
	if err != nil {
		t.Fatalf("reload repo: %v", err)
	}

	cfg := DefaultConfig()
	cfg.FailOn = "none"
	cfg.MinHealth = 0
	cfg.MinBusFactor = 0
	cfg.LicenseAllow = []string{"MIT"}
	cfg.LicenseDeny = []string{"GPL-*"}
	result, err := Evaluate(ctx, st, repo, "main", cfg)
	if err != nil {
		t.Fatalf("evaluate: %v", err)
	}
	codes := map[string]int{}
	for _, v := range result.Violations {
		codes[v.Code]++
		if v.Code == "license_denied" && v.Severity != "high" {
			t.Errorf("license_denied severity should be high: %+v", v)
		}
		if v.Code == "license_not_allowed" && v.Severity != "medium" {
			t.Errorf("license_not_allowed severity should be medium: %+v", v)
		}
	}
	if codes["license_denied"] != 1 {
		t.Errorf("expected 1 licence_denied violation, got %d (%+v)", codes["license_denied"], result.Violations)
	}
	if codes["license_not_allowed"] != 1 {
		t.Errorf("expected 1 licence_not_allowed (UNKNOWN) violation, got %d (%+v)", codes["license_not_allowed"], result.Violations)
	}
	if result.Passed {
		t.Errorf("policy with denied licence should not pass")
	}

	cfg.LicenseAllow = []string{"MIT", "UNKNOWN", "GPL-3.0-only"}
	cfg.LicenseDeny = []string{"GPL-*"}
	result, err = Evaluate(ctx, st, repo, "main", cfg)
	if err != nil {
		t.Fatalf("evaluate allow-all: %v", err)
	}
	codes = map[string]int{}
	for _, v := range result.Violations {
		codes[v.Code]++
	}
	if codes["license_denied"] != 1 || codes["license_not_allowed"] != 0 {
		t.Errorf("expected only the denied licence violation, got %+v", result.Violations)
	}
}
