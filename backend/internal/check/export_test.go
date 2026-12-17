package check_test

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/leknowde/platform/backend/internal/check"
	"github.com/leknowde/platform/backend/internal/models"
)

func TestGuardrailExportsRenderViolations(t *testing.T) {
	result := check.Result{
		Repository: models.Repository{FullName: "acme/app"},
		Branch:     "main",
		Verdict:    "fail",
		Passed:     false,
		Violations: []check.Violation{{
			Code: "license_denied", Severity: "high", Rule: "licenses",
			Message: "Dependency uses a denied licence", File: "package-lock.json", Line: 7,
		}},
		Counts:      map[string]int{"high": 1},
		GeneratedAt: "2026-01-01T00:00:00Z",
		Limitations: []string{"indexed snapshot only"},
	}
	sarif := check.SARIF(result)
	raw, err := json.Marshal(sarif)
	if err != nil {
		t.Fatalf("marshal sarif: %v", err)
	}
	text := string(raw)
	if sarif["version"] != "2.1.0" {
		t.Errorf("SARIF version = %v", sarif["version"])
	}
	for _, want := range []string{
		"LeKnowde Guardrail Gate", "LK-GATE-licenses.license_denied",
		`"level":"error"`, `"executionSuccessful":false`, "package-lock.json",
		"leknowdeGuardrail/v1",
	} {
		if !strings.Contains(text, want) {
			t.Errorf("guardrail SARIF missing %q: %s", want, text)
		}
	}

	ci := check.CIJSON(check.ExportMeta{
		RepositoryFullName: "acme/app", Branch: "main", PolicyID: "pol-1", PolicyName: "Strict", RunID: "run-1",
		GeneratedAt: "2026-01-01T00:00:00Z", Source: "stored-policy-run",
	}, result)
	ciRaw, err := json.Marshal(ci)
	if err != nil {
		t.Fatalf("marshal ci: %v", err)
	}
	ciText := string(ciRaw)
	for _, want := range []string{
		"leknowde.guardrail-run.v1", `"passed":false`, `"verdict":"fail"`,
		"license_denied", "pol-1", "run-1",
	} {
		if !strings.Contains(ciText, want) {
			t.Errorf("guardrail CI JSON missing %q: %s", want, ciText)
		}
	}
}
