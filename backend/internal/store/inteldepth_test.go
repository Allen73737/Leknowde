package store

import (
	"context"
	"strings"
	"testing"

	"github.com/leknowde/platform/backend/internal/config"
	"github.com/leknowde/platform/backend/internal/models"
	"github.com/leknowde/platform/backend/internal/platform"
)

func openStoreWithSchema(t *testing.T, name string) (*Store, context.Context) {
	t.Helper()
	ctx := context.Background()
	db, err := platform.Open(config.Config{DatabaseURL: "file:" + name + "?mode=memory&cache=shared"})
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	t.Cleanup(func() { db.Close() })
	if err := platform.Migrate(ctx, db); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	return New(db, nil), ctx
}

func TestNormalizePathScope(t *testing.T) {
	cases := []struct {
		raw     string
		want    string
		wantErr bool
	}{
		{"", "", false},
		{".", "", false},
		{"/", "", false},
		{"  packages/web/ ", "packages/web", false},
		{`packages\web`, "packages/web", false},
		{"packages//web/.", "packages/web", false},
		{"/absolute/path", "", true},
		{"../escape", "", true},
		{"packages/../web", "", true},
		{"packages/..", "", true},
		{strings.Repeat("a", 201), "", true},
		{"bad\x00path", "", true},
	}
	for _, tc := range cases {
		got, err := NormalizePathScope(tc.raw)
		if tc.wantErr {
			if err == nil {
				t.Errorf("NormalizePathScope(%q) expected error, got %q", tc.raw, got)
			}
			continue
		}
		if err != nil || got != tc.want {
			t.Errorf("NormalizePathScope(%q) = %q, %v; want %q", tc.raw, got, err, tc.want)
		}
	}
}

func TestLogicalFullName(t *testing.T) {
	if got := LogicalFullName("acme", "mono", ""); got != "acme/mono" {
		t.Errorf("root full name = %q", got)
	}
	if got := LogicalFullName("acme", "mono", "packages/web"); got != "acme/mono :: packages/web" {
		t.Errorf("scoped full name = %q", got)
	}
}

func seedOwnerAndWorkspace(t *testing.T, st *Store, ctx context.Context, email string) (string, string) {
	t.Helper()
	user, err := st.CreateUser(ctx, email, "hash", "Store Test")
	if err != nil {
		t.Fatalf("create user: %v", err)
	}
	workspaces, err := st.ListWorkspaces(ctx, user.ID, "")
	if err != nil || len(workspaces) == 0 {
		t.Fatalf("list workspaces: %v", err)
	}
	return workspaces[0].OrganizationID, workspaces[0].ID
}

func TestRepositoryPathScopeIsolationAndRescope(t *testing.T) {
	st, ctx := openStoreWithSchema(t, "store-scope-test")
	_, wsID := seedOwnerAndWorkspace(t, st, ctx, "store-scope@example.com")
	makeRepo := func(scope string) models.Repository {
		repo, err := st.CreateRepository(ctx, NewRepository{
			WorkspaceID: wsID, Provider: "demo", Owner: "acme", Name: "mono", DefaultBranch: "main", PathScope: scope,
		})
		if err != nil {
			t.Fatalf("create repo with scope %q: %v", scope, err)
		}
		return repo
	}
	a := makeRepo("packages/a")
	b := makeRepo("packages/b")
	if a.ID == b.ID {
		t.Fatalf("different scopes should create separate logical repositories")
	}
	if a.PathScope != "packages/a" || a.FullName != "acme/mono :: packages/a" {
		t.Errorf("unexpected scoped repo: %+v", a)
	}
	if b.FullName != "acme/mono :: packages/b" {
		t.Errorf("unexpected scoped repo: %+v", b)
	}
	if _, err := st.SetRepositoryScope(ctx, b, "packages/a"); err == nil || !strings.Contains(err.Error(), "already indexes") {
		t.Errorf("conflicting scope should be rejected, got %v", err)
	}
	if err := st.SetRepositoryStatus(ctx, a.ID, "ready", "sha-1"); err != nil {
		t.Fatalf("set status: %v", err)
	}
	updated, err := st.SetRepositoryScope(ctx, a, "packages/c")
	if err != nil {
		t.Fatalf("re-scope: %v", err)
	}
	if updated.PathScope != "packages/c" || updated.FullName != "acme/mono :: packages/c" || updated.Status != "pending" {
		t.Errorf("re-scope result unexpected: %+v", updated)
	}
}

func TestImportOSVAdvisoriesUpserts(t *testing.T) {
	st, ctx := openStoreWithSchema(t, "store-advisory-test")
	orgID, _ := seedOwnerAndWorkspace(t, st, ctx, "store-advisory@example.com")
	input := []models.OSVAdvisory{
		{AdvisoryID: "ADV-1", Ecosystem: "npm", PackageName: "left-pad", Summary: "first", Severity: "high", AffectedVersions: "<1.4.0", FixedVersion: "1.4.0", Source: "osv-import"},
		{AdvisoryID: "ADV-2", Ecosystem: "PyPI", PackageName: "requests", Summary: "second", Severity: "medium", AffectedVersions: ">=2.0.0, <2.32.0", Source: "operator-import"},
	}
	n, err := st.ImportOSVAdvisories(ctx, orgID, "user-1", input)
	if err != nil || n != 2 {
		t.Fatalf("import advisories: n=%d err=%v", n, err)
	}
	n, err = st.ImportOSVAdvisories(ctx, orgID, "user-2", []models.OSVAdvisory{
		{AdvisoryID: "ADV-1", Ecosystem: "npm", PackageName: "left-pad", Summary: "revised", Severity: "critical", AffectedVersions: "<1.5.0", FixedVersion: "1.5.0", Source: "operator-import"},
	})
	if err != nil || n != 1 {
		t.Fatalf("re-import advisory: n=%d err=%v", n, err)
	}
	list, err := st.ListOSVAdvisories(ctx, orgID)
	if err != nil {
		t.Fatalf("list advisories: %v", err)
	}
	if len(list) != 2 {
		t.Fatalf("expected 2 advisory records, got %d: %+v", len(list), list)
	}
	var adv1 models.OSVAdvisory
	for _, a := range list {
		if a.AdvisoryID == "ADV-1" {
			adv1 = a
		}
	}
	if adv1.Summary != "revised" || adv1.Severity != "critical" || adv1.ImportedBy != "user-2" || adv1.ImportedAt == "" {
		t.Errorf("upsert did not refresh the record: %+v", adv1)
	}
}

func TestInteldepthTablesQueries(t *testing.T) {
	st, ctx := openStoreWithSchema(t, "store-inteldepth-test")
	orgID, wsID := seedOwnerAndWorkspace(t, st, ctx, "store-inteldepth@example.com")
	repo, err := st.CreateRepository(ctx, NewRepository{
		WorkspaceID: wsID, Provider: "demo", Owner: "acme", Name: "intel", DefaultBranch: "main",
	})
	if err != nil {
		t.Fatalf("create repo: %v", err)
	}
	if _, err := st.ImportOSVAdvisories(ctx, orgID, "user-1", []models.OSVAdvisory{{AdvisoryID: "A1", Ecosystem: "npm", PackageName: "pkg", AffectedVersions: "<2.0.0"}}); err != nil {
		t.Fatalf("import: %v", err)
	}
	advisories, err := st.AdvisoriesForRepository(ctx, repo.ID)
	if err != nil || len(advisories) != 1 {
		t.Fatalf("advisories for repository: len=%d err=%v", len(advisories), err)
	}
	if orgID == "" {
		t.Errorf("organization id not resolved")
	}
}
