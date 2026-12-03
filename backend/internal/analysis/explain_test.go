package analysis

import (
	"strings"
	"testing"
)

func TestExplainFileSummarisesIndexedFacts(t *testing.T) {
	selected := ExplainSymbol{
		Kind: "function", Name: "mintRefreshToken", QualifiedName: "mintRefreshToken",
		Signature: "function mintRefreshToken(userId: string): Promise<string>",
		StartLine: 12, EndLine: 24, Exported: true,
		DocComment: "// mintRefreshToken issues a signed refresh token for a user.\n// It does not persist the token.",
	}
	exp := ExplainFile(ExplainInput{
		Path: "server/src/auth/tokens.ts", Language: "TypeScript", Lines: 90, Size: 2400,
		ContentSHA: "abc",
		Symbols: []ExplainSymbol{
			selected,
			{Kind: "function", Name: "verifyToken", QualifiedName: "verifyToken", StartLine: 26, EndLine: 40, Exported: true},
			{Kind: "const", Name: "tokenTtl", QualifiedName: "tokenTtl", StartLine: 4, EndLine: 4, Exported: false},
		},
		Imports: []ExplainEdge{
			{Path: "server/src/config.ts", Relation: "IMPORTS", Line: 2, Direction: "outgoing"},
			{Path: "server/src/db/client.ts", Relation: "IMPORTS", Line: 3, Direction: "outgoing"},
		},
		Dependents: []ExplainEdge{
			{Path: "server/src/auth/session.ts", Relation: "IMPORTS", Line: 5, Direction: "incoming"},
		},
		Calls: []ExplainCall{
			{Direction: "outgoing", FromLabel: "mintRefreshToken", ToLabel: "sign", Line: 18, Confidence: 0.85},
			{Direction: "incoming", FromLabel: "createSession", ToLabel: "mintRefreshToken", Line: 44, Confidence: 0.85},
		},
		Findings: []ExplainFinding{
			{Kind: "security", Severity: "medium", Title: "Possible dynamic SQL construction", StartLine: 20, EndLine: 22, Description: "A query string is assembled from variables."},
			{Kind: "unused_import", Severity: "low", Title: "Unused import candidate", StartLine: 3, EndLine: 3, Description: "The import is not referenced."},
		},
		Selected: &selected,
	})

	if exp.Mode != "deterministic" {
		t.Fatalf("mode = %q, want deterministic", exp.Mode)
	}
	if exp.Metrics.Symbols != 3 || exp.Metrics.ExportedSymbols != 2 {
		t.Fatalf("symbol metrics = %+v", exp.Metrics)
	}
	if exp.Metrics.Imports != 2 || exp.Metrics.Dependents != 1 {
		t.Fatalf("edge metrics = %+v", exp.Metrics)
	}
	if exp.Metrics.CallsOut != 1 || exp.Metrics.CallsIn != 1 {
		t.Fatalf("call metrics = %+v", exp.Metrics)
	}
	if exp.Symbol == nil || exp.Symbol.Name != "mintRefreshToken" {
		t.Fatalf("selected symbol not preserved: %+v", exp.Symbol)
	}
	joined := strings.Join(exp.Summary, " ")
	for _, want := range []string{"server/src/auth/tokens.ts", "TypeScript", "3 extracted symbols", "2 of them exported", "mintRefreshToken"} {
		if !strings.Contains(joined, want) {
			t.Errorf("summary missing %q: %s", want, joined)
		}
	}

	// A medium finding and the absence of a TESTS edge are both surfaced.
	var sawFinding, sawTestGap bool
	for _, risk := range exp.Risks {
		if risk.Label == "Possible dynamic SQL construction" {
			sawFinding = true
		}
		if strings.Contains(risk.Label, "test") {
			sawTestGap = true
		}
	}
	if !sawFinding {
		t.Errorf("expected finding risk, got %+v", exp.Risks)
	}
	if !sawTestGap {
		t.Errorf("expected missing-test risk, got %+v", exp.Risks)
	}
	if len(exp.Evidence) == 0 {
		t.Fatal("expected evidence ranges")
	}
	if len(exp.Limits) == 0 {
		t.Fatal("expected explicit limits")
	}
}

func TestExplainFileHandlesEmptySymbols(t *testing.T) {
	exp := ExplainFile(ExplainInput{Path: "data/seed.json", Language: "JSON", Lines: 10})
	if len(exp.Structure) != 0 {
		t.Fatalf("structure = %+v, want empty", exp.Structure)
	}
	if exp.Metrics.Symbols != 0 {
		t.Fatalf("symbols = %d, want 0", exp.Metrics.Symbols)
	}
	var sawNoSymbols bool
	for _, risk := range exp.Risks {
		if risk.Label == "No symbols extracted" {
			sawNoSymbols = true
		}
	}
	if !sawNoSymbols {
		t.Fatalf("expected no-symbols risk, got %+v", exp.Risks)
	}
	if exp.Evidence[0].EndLine > 10 {
		t.Fatalf("evidence exceeds file: %+v", exp.Evidence[0])
	}
}

func TestCleanDocStripsCommentMarkers(t *testing.T) {
	got := cleanDoc("// First line.\n//\n// Second line.\n")
	if got != "First line. Second line." {
		t.Fatalf("cleanDoc = %q", got)
	}
}
