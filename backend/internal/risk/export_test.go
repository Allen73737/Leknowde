package risk_test

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/leknowde/platform/backend/internal/models"
	"github.com/leknowde/platform/backend/internal/risk"
)

func TestSARIFExportIsRedactedAndLabelledPatternScan(t *testing.T) {
	findings := []models.Finding{
		{
			Kind: "risk_secret", Severity: "high", Title: "Possible hard-coded credential",
			Description: "A credential-shaped string was redacted before storage.",
			FilePath:    "src/config.ts", StartLine: 12, EndLine: 12,
			Evidence: `{"pattern":"api_key","method":"entropy+regex","redacted":true,"excerpt":"const apiKey = [REDACTED]"}`,
		},
		{
			Kind: "vulnerable_dependency", Severity: "critical", Title: "Imported advisory match: left-pad",
			Description: "Matches operator-imported advisory GHSA-test.",
			FilePath:    "package-lock.json", StartLine: 4, EndLine: 4,
			Evidence: `{"advisory_id":"GHSA-test","ecosystem":"npm","package":"left-pad","version":"1.3.0","imported_at":"2026-01-01T00:00:00Z"}`,
		},
	}
	meta := risk.ExportMeta{
		Repository: "acme/app", Branch: "main", GeneratedAt: "2026-01-01T00:00:00Z",
		FilesScanned: 5, AdvisoriesImported: 2, AdvisoryMatches: 1,
	}
	sarif := risk.SARIF(meta, findings)
	raw, err := json.Marshal(sarif)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	text := string(raw)
	if sarif["version"] != "2.1.0" {
		t.Errorf("SARIF version = %v", sarif["version"])
	}
	for _, want := range []string{
		`"not_full_sast":true`, "pattern-based scan + imported-advisory match",
		"LK-SECRET-api_key", "LK-ADVISORY-MATCH", "GHSA-test", "partialFingerprints",
	} {
		if !strings.Contains(text, want) {
			t.Errorf("SARIF export missing %q", want)
		}
	}
	if strings.Contains(text, "pattern\":\"api_key\",\"method\":\"entropy+regex\",\"redacted\":true,\"excerpt") {
		// The raw evidence blob is intentionally not embedded verbatim; only
		// safe properties are carried.
		t.Errorf("SARIF should not embed the raw evidence JSON blob: %s", text)
	}

	ci := risk.CIJSON(meta, findings)
	ciRaw, err := json.Marshal(ci)
	if err != nil {
		t.Fatalf("marshal ci: %v", err)
	}
	ciText := string(ciRaw)
	for _, want := range []string{
		"leknowde.risk-export.v1", "pattern-based scan + imported-advisory match",
		`"not_full_sast":true`, "redacted", "src/config.ts",
	} {
		if !strings.Contains(ciText, want) {
			t.Errorf("CI JSON export missing %q", want)
		}
	}
	if strings.Contains(ciText, "risk_secret\":1") == false {
		t.Errorf("CI JSON should record by_kind counts: %s", ciText)
	}
}
