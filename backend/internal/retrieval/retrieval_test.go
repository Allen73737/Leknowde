package retrieval_test

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/leknowde/platform/backend/internal/config"
	"github.com/leknowde/platform/backend/internal/platform"
	"github.com/leknowde/platform/backend/internal/retrieval"
	"github.com/leknowde/platform/backend/internal/store"
)

func openRetrievalStore(t *testing.T, name string) (*store.Store, context.Context) {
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
	return store.New(db, nil), ctx
}

func seedRepo(t *testing.T, st *store.Store, ctx context.Context, email string) (string, string) {
	t.Helper()
	user, err := st.CreateUser(ctx, email, "hash", "Retrieval Test")
	if err != nil {
		t.Fatalf("create user: %v", err)
	}
	workspaces, err := st.ListWorkspaces(ctx, user.ID, "")
	if err != nil || len(workspaces) == 0 {
		t.Fatalf("list workspaces: %v", err)
	}
	repo, err := st.CreateRepository(ctx, store.NewRepository{
		WorkspaceID: workspaces[0].ID, Provider: "demo", Owner: "acme", Name: "retrieval", DefaultBranch: "main",
	})
	if err != nil {
		t.Fatalf("create repo: %v", err)
	}
	return repo.ID, workspaces[0].ID
}

func seedFile(t *testing.T, st *store.Store, ctx context.Context, repoID, path, content string) string {
	t.Helper()
	fileID, err := st.UpsertFile(ctx, repoID, "main", store.FileInput{
		Path: path, BlobSHA: "sha-" + path, Size: len(content), Language: "TypeScript",
		Content: content, LineCount: strings.Count(content, "\n") + 1,
	})
	if err != nil {
		t.Fatalf("upsert %s: %v", path, err)
	}
	if err := st.UpsertEmbedding(ctx, repoID, "file", fileID, path, 0, content, retrieval.Embed(content), "lexical-hash-v1"); err != nil {
		t.Fatalf("embed %s: %v", path, err)
	}
	return fileID
}

func TestHybridSearchAndScopes(t *testing.T) {
	st, ctx := openRetrievalStore(t, "retrieval-hybrid-test")
	repoID, _ := seedRepo(t, st, ctx, "retrieval-hybrid@example.com")
	seedFile(t, st, ctx, repoID, "src/auth.ts", "export function LoginHandler() {\n  // validates login credentials\n  return 'ok';\n}\n")
	seedFile(t, st, ctx, repoID, "src/billing.ts", "export function InvoiceTotal() {\n  return 42;\n}\n")
	seedFile(t, st, ctx, repoID, "web/auth.ts", "export function WebLogin() {\n  return LoginHandler();\n}\n")

	res, err := retrieval.SearchWithOptions(ctx, st, repoID, "main", "login handler credentials", retrieval.Options{Limit: 5, Budget: 100})
	if err != nil {
		t.Fatalf("search: %v", err)
	}
	if res.EmbeddingMode != "lexical" || res.Fusion != "rrf" || !strings.Contains(res.Strategy, "hybrid") {
		t.Errorf("unexpected search metadata: mode=%q fusion=%q strategy=%q", res.EmbeddingMode, res.Fusion, res.Strategy)
	}
	if len(res.Evidence) == 0 || res.Evidence[0].FilePath != "src/auth.ts" {
		t.Errorf("expected src/auth.ts as top hit, got %+v", res.Evidence)
	}
	if res.Budget.CandidateChunks > 100 || res.Budget.MaxCandidateChunks != 100 {
		t.Errorf("budget not respected: %+v", res.Budget)
	}

	exact, err := retrieval.SearchWithOptions(ctx, st, repoID, "main", "invoice total", retrieval.Options{
		Limit: 5, Budget: 100, Scope: store.PathScopeFilter{Exact: "src/billing.ts"},
	})
	if err != nil {
		t.Fatalf("scoped search: %v", err)
	}
	if len(exact.Evidence) == 0 {
		t.Fatalf("expected scoped evidence for src/billing.ts")
	}
	for _, e := range exact.Evidence {
		if e.FilePath != "src/billing.ts" {
			t.Errorf("exact scope leaked evidence from %s", e.FilePath)
		}
	}

	prefixed, err := retrieval.SearchWithOptions(ctx, st, repoID, "main", "login", retrieval.Options{
		Limit: 5, Budget: 100, Scope: store.PathScopeFilter{Prefix: "web/"},
	})
	if err != nil {
		t.Fatalf("prefix search: %v", err)
	}
	if len(prefixed.Evidence) == 0 {
		t.Fatalf("expected prefix scoped evidence")
	}
	for _, e := range prefixed.Evidence {
		if !strings.HasPrefix(e.FilePath, "web/") {
			t.Errorf("prefix scope leaked evidence from %s", e.FilePath)
		}
	}

	none, err := retrieval.SearchWithOptions(ctx, st, repoID, "main", "login", retrieval.Options{
		Limit: 5, Budget: 100, Scope: store.PathScopeFilter{NoMatch: true},
	})
	if err != nil {
		t.Fatalf("no-match search: %v", err)
	}
	if len(none.Evidence) != 0 || none.Strategy != "no-match" || none.Fusion != "none" {
		t.Errorf("NoMatch scope must return no evidence: %+v", none)
	}

	paths, err := retrieval.SearchWithOptions(ctx, st, repoID, "main", "login", retrieval.Options{
		Limit: 5, Budget: 100, Scope: store.PathScopeFilter{Paths: []string{"src/auth.ts", "src/billing.ts"}},
	})
	if err != nil {
		t.Fatalf("paths search: %v", err)
	}
	for _, e := range paths.Evidence {
		if e.FilePath == "web/auth.ts" {
			t.Errorf("paths scope leaked web/auth.ts")
		}
	}
}

func TestNeuralEmbeddingModeAndFallback(t *testing.T) {
	st, ctx := openRetrievalStore(t, "retrieval-neural-test")
	repoID, _ := seedRepo(t, st, ctx, "retrieval-neural@example.com")
	content := "alpha beta gamma delta epsilon"
	fileID, err := st.UpsertFile(ctx, repoID, "main", store.FileInput{
		Path: "src/vector.ts", BlobSHA: "sha-vector", Size: len(content), Language: "TypeScript",
		Content: content, LineCount: 1,
	})
	if err != nil {
		t.Fatalf("upsert: %v", err)
	}
	vec := make([]float64, retrieval.VectorDim)
	vec[0] = 1
	if err := st.UpsertEmbedding(ctx, repoID, "file", fileID, "src/vector.ts", 0, content, vec, "stub-neural"); err != nil {
		t.Fatalf("embed: %v", err)
	}
	neural := func(ctx context.Context, texts []string) ([][]float64, string, string, error) {
		out := make([][]float64, len(texts))
		for i := range texts {
			v := make([]float64, retrieval.VectorDim)
			v[0] = 1
			out[i] = v
		}
		return out, "stub-neural", "neural", nil
	}
	res, err := retrieval.SearchWithOptions(ctx, st, repoID, "main", "zebra", retrieval.Options{
		Limit: 5, Budget: 100, Embedder: neural,
	})
	if err != nil {
		t.Fatalf("neural search: %v", err)
	}
	if res.EmbeddingMode != "neural" || res.VectorModel != "stub-neural" {
		t.Fatalf("expected neural mode/model, got mode=%q model=%q notice=%q", res.EmbeddingMode, res.VectorModel, res.EmbeddingNotice)
	}
	if len(res.Evidence) == 0 || res.Evidence[0].FilePath != "src/vector.ts" || res.Evidence[0].Kind != "vector" {
		t.Fatalf("expected vector-only hit, got %+v", res.Evidence)
	}
	if !strings.Contains(res.Evidence[0].Reason, "neural vector rank") {
		t.Errorf("reason should name neural vector rank: %s", res.Evidence[0].Reason)
	}
	if !strings.Contains(res.Strategy, "neural") {
		t.Errorf("strategy should mention neural: %s", res.Strategy)
	}

	failing := func(ctx context.Context, texts []string) ([][]float64, string, string, error) {
		return nil, "", "", errors.New("provider offline")
	}
	fallback, err := retrieval.SearchWithOptions(ctx, st, repoID, "main", "alpha beta", retrieval.Options{
		Limit: 5, Budget: 100, Embedder: failing,
	})
	if err != nil {
		t.Fatalf("fallback search: %v", err)
	}
	if fallback.EmbeddingMode != "lexical" || !strings.Contains(fallback.EmbeddingNotice, "provider offline") {
		t.Errorf("expected honest lexical fallback notice, got mode=%q notice=%q", fallback.EmbeddingMode, fallback.EmbeddingNotice)
	}
	if len(fallback.Evidence) == 0 || fallback.Evidence[0].FilePath != "src/vector.ts" {
		t.Errorf("lexical fallback should still return evidence: %+v", fallback.Evidence)
	}
}
