package answer_test

import (
	"context"
	"strings"
	"testing"

	"github.com/leknowde/platform/backend/internal/answer"
	"github.com/leknowde/platform/backend/internal/config"
	"github.com/leknowde/platform/backend/internal/models"
	"github.com/leknowde/platform/backend/internal/platform"
	"github.com/leknowde/platform/backend/internal/retrieval"
	"github.com/leknowde/platform/backend/internal/store"
)

func TestValidateRequiresACitationPerClaimUnit(t *testing.T) {
	evidence := []models.Evidence{{
		FilePath: "src/auth.ts", StartLine: 10, EndLine: 20, Symbol: "LoginHandler",
		Kind: "hybrid", Snippet: "export function LoginHandler() {}",
	}}
	good := "# Answer\n\nThe login flow starts at `src/auth.ts`, where LoginHandler validates credentials and issues a session.\n\n- `src/auth.ts` lines 10-20 define LoginHandler and its session handoff.\n"
	contract := answer.Validate(good, evidence, "high", true)
	if !contract.Passed || !contract.Grounded || contract.Confidence != "high" {
		t.Fatalf("cited answer should pass contract: %+v", contract)
	}
	if contract.ClaimUnits != 2 || contract.UncitedClaims != 0 {
		t.Errorf("unexpected claim unit counts: %+v", contract)
	}
	if len(contract.CitedFiles) != 1 || contract.CitedFiles[0] != "src/auth.ts" {
		t.Errorf("citation not recorded: %+v", contract.CitedFiles)
	}

	bad := "The login flow starts at `src/auth.ts` where LoginHandler validates credentials.\n\nTokens are hashed and sessions refresh every hour without any source reference in this paragraph.\n"
	failed := answer.Validate(bad, evidence, "high", true)
	if failed.Passed || failed.Grounded || failed.Confidence != "insufficient" {
		t.Fatalf("uncited claim must fail contract: %+v", failed)
	}
	if failed.UncitedClaims != 1 || !strings.Contains(failed.Notice, "did not cite a retrieved file") {
		t.Errorf("failure should identify the uncited unit: %+v", failed)
	}

	noEvidence := answer.Validate(good, nil, "high", true)
	if noEvidence.Passed || noEvidence.Confidence != "insufficient" {
		t.Errorf("no evidence must fail contract: %+v", noEvidence)
	}
	noPath := answer.Validate("The module validates credentials and refreshes sessions for every request.", evidence, "medium", true)
	if noPath.Passed {
		t.Errorf("answer without any path citation must fail: %+v", noPath)
	}
}

func TestDeterministicSummaryPassesContract(t *testing.T) {
	evidence := []models.Evidence{
		{FilePath: "src/auth.ts", StartLine: 10, EndLine: 20, Symbol: "LoginHandler", Kind: "lexical", Reason: "ranked by RRF; lexical rank 1"},
		{FilePath: "src/session.ts", StartLine: 3, EndLine: 9, Symbol: "RefreshSession", Kind: "hybrid", Reason: "ranked by RRF; lexical rank 2"},
	}
	summary := answer.DeterministicSummary("How are sessions refreshed?", retrieval.Result{Evidence: evidence, Strategy: "hybrid:lexical-hash-vector+lexical+symbols (rrf)"})
	for _, want := range []string{"Deterministic retrieval summary", "src/auth.ts", "src/session.ts", "LoginHandler"} {
		if !strings.Contains(summary, want) {
			t.Errorf("summary missing %q: %s", want, summary)
		}
	}
	contract := answer.Validate(summary, evidence, "medium", true)
	if !contract.Passed {
		t.Fatalf("deterministic summary should satisfy its own contract: %+v", contract)
	}
	empty := answer.DeterministicSummary("What?", retrieval.Result{})
	if !strings.Contains(empty, "Insufficient evidence") {
		t.Errorf("empty summary must state insufficient evidence: %s", empty)
	}
}

func TestRunEvaluationIsDeterministic(t *testing.T) {
	suite := []answer.EvalCase{
		{ID: "case-1", Question: "How is LoginHandler implemented in src/auth.ts?", ExpectedFile: "src/auth.ts", ExpectedSymbol: "LoginHandler"},
		{ID: "case-2", Question: "Where is billing?", ExpectedFile: "src/billing.ts"},
	}
	results := map[string]retrieval.Result{
		"case-1": {
			Strategy: "hybrid:lexical", Candidates: 1,
			Evidence: []models.Evidence{{FilePath: "src/auth.ts", StartLine: 1, EndLine: 5, Symbol: "LoginHandler", Kind: "lexical"}},
		},
		"case-2": {
			Strategy: "hybrid:lexical", Candidates: 1,
			Evidence: []models.Evidence{{FilePath: "src/other.ts", StartLine: 1, EndLine: 5, Kind: "lexical"}},
		},
	}
	report := answer.RunEvaluation(suite, func(q string) (retrieval.Result, error) {
		if strings.Contains(q, "LoginHandler") {
			return results["case-1"], nil
		}
		return results["case-2"], nil
	})
	if report.Passed != 1 || report.Failed != 1 {
		t.Fatalf("expected 1 pass and 1 fail, got %+v", report)
	}
	if !report.Cases[0].Passed || !report.Cases[0].ContractPassed || report.Cases[0].ExpectedFileFound != true {
		t.Errorf("first case should pass: %+v", report.Cases[0])
	}
	if report.Cases[1].Passed || report.Cases[1].ExpectedFileFound {
		t.Errorf("second case should fail on missing expected file: %+v", report.Cases[1])
	}
}

func TestBuildSuiteAndRetrievalIntegration(t *testing.T) {
	ctx := context.Background()
	db, err := platform.Open(config.Config{DatabaseURL: "file:answer-suite-test?mode=memory&cache=shared"})
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	defer db.Close()
	if err := platform.Migrate(ctx, db); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	st := store.New(db, nil)
	user, err := st.CreateUser(ctx, "answer-suite@example.com", "hash", "Answer Suite")
	if err != nil {
		t.Fatalf("create user: %v", err)
	}
	workspaces, err := st.ListWorkspaces(ctx, user.ID, "")
	if err != nil || len(workspaces) == 0 {
		t.Fatalf("list workspaces: %v", err)
	}
	repo, err := st.CreateRepository(ctx, store.NewRepository{
		WorkspaceID: workspaces[0].ID, Provider: "demo", Owner: "acme", Name: "suite", DefaultBranch: "main",
	})
	if err != nil {
		t.Fatalf("create repo: %v", err)
	}
	content := "export function LoginHandler(input: string) {\n  const session = createSession(input);\n  return session;\n}\n"
	fileID, err := st.UpsertFile(ctx, repo.ID, "main", store.FileInput{
		Path: "src/auth.ts", BlobSHA: "sha-auth", Size: len(content), Language: "TypeScript",
		Content: content, LineCount: 4,
	})
	if err != nil {
		t.Fatalf("upsert file: %v", err)
	}
	if _, err := st.ReplaceFileSymbols(ctx, repo.ID, fileID, "src/auth.ts", []store.SymbolInput{{
		Kind: "function", Name: "LoginHandler", QualifiedName: "LoginHandler",
		Signature: "LoginHandler(input: string)", StartLine: 1, EndLine: 4, Exported: true,
	}}); err != nil {
		t.Fatalf("symbols: %v", err)
	}
	if err := st.UpsertEmbedding(ctx, repo.ID, "file", fileID, "src/auth.ts", 0, content, retrieval.Embed(content), "lexical-hash-v1"); err != nil {
		t.Fatalf("embedding: %v", err)
	}

	suite, err := answer.BuildSuite(ctx, st, repo.ID, "main", 3)
	if err != nil {
		t.Fatalf("build suite: %v", err)
	}
	if len(suite) != 1 || suite[0].ExpectedFile != "src/auth.ts" || suite[0].ExpectedSymbol != "LoginHandler" {
		t.Fatalf("unexpected suite: %+v", suite)
	}
	report := answer.RunEvaluation(suite, func(q string) (retrieval.Result, error) {
		return retrieval.SearchWithOptions(ctx, st, repo.ID, "main", q, retrieval.Options{Limit: 5, Budget: 100})
	})
	if report.Passed != 1 || report.Failed != 0 {
		t.Fatalf("evaluation failed: %+v", report)
	}
}
