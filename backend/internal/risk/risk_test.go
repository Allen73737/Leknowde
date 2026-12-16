package risk

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/leknowde/platform/backend/internal/models"
	"github.com/leknowde/platform/backend/internal/store"
	"github.com/leknowde/platform/backend/internal/supplychain"
)

func TestScanFilesDetectsAndRedactsSecrets(t *testing.T) {
	awsKey := "AKIA" + "ABCDEFGHIJKLMNOP"
	githubToken := "ghp_" + strings.Repeat("A1b2C3d4", 4) + "E5f6"
	credential := "9fK2mQ7xL4pR8sT1vW6yZ3"
	content := strings.Join([]string{
		"-----BEGIN RSA PRIVATE KEY-----",
		"const aws = \"" + awsKey + "\";",
		"const token = \"" + githubToken + "\";",
		"const password = \"" + credential + "\";",
		"const api_key = \"example_api_key_changeme\";",
		"eval(userInput);",
		"const tls = { InsecureSkipVerify: true };",
	}, "\n")
	findings := ScanFiles([]store.TextFile{{Path: "src/config.ts", Content: content}})
	kinds := map[string]int{}
	for _, f := range findings {
		kinds[f.Kind]++
		if strings.Contains(f.Title, "Possible hard-coded credential") {
			if f.Severity != "high" || f.StartLine != 4 {
				t.Errorf("unexpected credential finding: %+v", f)
			}
		}
		raw, _ := json.Marshal(f)
		for _, secret := range []string{awsKey, githubToken, credential} {
			if strings.Contains(string(raw), secret) {
				t.Errorf("secret literal leaked into finding: %s", raw)
			}
		}
	}
	if kinds["risk_secret"] != 4 {
		t.Errorf("expected 4 secret findings (private key, AWS, GitHub, credential), got %d: %+v", kinds["risk_secret"], findings)
	}
	// The placeholder literal must be ignored while the key name itself is
	// still allowed to appear in the generic match pass for real values.
	for _, f := range findings {
		if strings.Contains(f.FilePath, "config") && f.StartLine == 5 {
			t.Errorf("placeholder credential was reported as a finding: %+v", f)
		}
	}
	if kinds["risk_dangerous_construct"] < 2 {
		t.Errorf("expected dangerous construct findings for eval and InsecureSkipVerify, got %+v", findings)
	}
	for _, f := range findings {
		var ev map[string]any
		if err := json.Unmarshal([]byte(f.Evidence), &ev); err != nil {
			t.Fatalf("evidence is not JSON: %v", err)
		}
		if ev["method"] != "pattern-scan" && f.Kind == "risk_dangerous_construct" {
			// method still present for every scanner finding
			t.Errorf("finding evidence missing pattern-scan method: %+v", ev)
		}
		if f.Kind == "risk_dangerous_construct" && ev["excerpt"] == "" {
			t.Errorf("dangerous construct finding missing excerpt: %+v", ev)
		}
	}
}

func TestScanFilesSkipsExcludedAndOversizedFiles(t *testing.T) {
	files := []store.TextFile{
		{Path: "node_modules/pkg/index.js", Content: "eval(x)"},
		{Path: "vendor/lib/a.go", Content: "subprocess.run(x)"},
		{Path: "dist/app.js", Content: "new Function(x)"},
		{Path: "src/big.ts", Content: strings.Repeat("eval(x)\n", 120000)},
	}
	if findings := ScanFiles(files); len(findings) != 0 {
		t.Errorf("excluded or oversized files produced findings: %+v", findings)
	}
}

func TestScanFilesCapsFindings(t *testing.T) {
	content := strings.Repeat("eval(x)\n", 700)
	findings := ScanFiles([]store.TextFile{{Path: "src/a.ts", Content: content}})
	if len(findings) > 300 {
		t.Errorf("finding cap exceeded: %d", len(findings))
	}
	if len(findings) == 0 {
		t.Errorf("expected findings for repeated eval calls")
	}
}

func TestAdvisoryFindingsCarryImportProvenance(t *testing.T) {
	matches := []supplychain.AdvisoryMatch{{
		Advisory: models.OSVAdvisory{
			AdvisoryID: "ADV-9", Ecosystem: "npm", PackageName: "left-pad", Summary: "demo advisory",
			Severity: "high", AffectedVersions: "<1.4.0", FixedVersion: "1.4.0",
			Source: "operator-import", ImportedAt: "2026-01-02T03:04:05Z",
		},
		Dependency: supplychain.Dependency{Name: "left-pad", Version: "1.3.0", Ecosystem: "npm", SourceFile: "package-lock.json"},
	}}
	findings := AdvisoryFindings(matches)
	if len(findings) != 1 {
		t.Fatalf("expected one advisory finding, got %d", len(findings))
	}
	f := findings[0]
	if f.Kind != "vulnerable_dependency" || f.Severity != "high" {
		t.Errorf("unexpected advisory finding: %+v", f)
	}
	for _, want := range []string{"ADV-9", "2026-01-02T03:04:05Z", "operator-imported advisory data", "not a live registry query"} {
		if !strings.Contains(f.Description, want) {
			t.Errorf("advisory finding description missing %q: %s", want, f.Description)
		}
	}
}
