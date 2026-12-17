package supplychain

import (
	"encoding/json"
	"encoding/xml"
	"strings"
	"testing"

	"github.com/leknowde/platform/backend/internal/models"
)

func TestBuildInventoryParsesSupportedManifests(t *testing.T) {
	files := []Source{
		{Path: "package-lock.json", Content: `{
			"lockfileVersion": 3,
			"packages": {
				"": {"name": "app"},
				"node_modules/left-pad": {"version": "1.3.0", "license": "MIT"},
				"node_modules/@scope/pkg": {"version": "2.0.0", "license": {"type": "Apache-2.0"}},
				"node_modules/no-license": {"version": "0.1.0"}
			}
		}`},
		{Path: "requirements.txt", Content: "requests==2.31.0\nflask==3.0.0 ; python_version >= \"3.8\"\n# comment\n-e .\n"},
		{Path: "go.mod", Content: "module example.com/app\n\nrequire (\n\tgithub.com/gin-gonic/gin v1.10.0\n\tgolang.org/x/text v0.14.0\n)\nrequire github.com/foo/bar v0.1.0\n"},
		{Path: "Cargo.lock", Content: "[[package]]\nname = \"serde\"\nversion = \"1.0.200\"\n"},
		{Path: "Gemfile.lock", Content: "GEM\n  specs:\n    rack (3.0.0)\n    sinatra (4.0.0)\n\nPLATFORMS\n  ruby\n"},
		{Path: "yarn.lock", Content: "\"@babel/core@^7.24.0\":\n  version \"7.24.1\"\n  resolved \"https://example.invalid\"\n"},
		{Path: "pnpm-lock.yaml", Content: "lockfileVersion: '6.0'\npackages:\n  /lodash@4.17.21:\n    resolution: {integrity: sha512-x}\n"},
		{Path: "notes.txt", Content: "not a manifest"},
	}
	inv := BuildInventory(files)
	if got, want := len(inv.Dependencies), 13; got != want {
		t.Fatalf("expected %d dependencies, got %d: %+v", want, got, inv.Dependencies)
	}
	if !containsString(inv.ManifestFiles, "package-lock.json") {
		t.Fatalf("manifest files not recorded: %v", inv.ManifestFiles)
	}
	if containsString(inv.ManifestFiles, "notes.txt") {
		t.Fatalf("unrelated file was treated as a manifest")
	}
	byKey := map[string]Dependency{}
	for _, d := range inv.Dependencies {
		byKey[d.Ecosystem+"|"+d.Name] = d
	}
	if d := byKey["npm|left-pad"]; d.Version != "1.3.0" || d.License != "MIT" {
		t.Errorf("left-pad not parsed: %+v", d)
	}
	if d := byKey["npm|@scope/pkg"]; d.Version != "2.0.0" || d.License != "Apache-2.0" {
		t.Errorf("scoped package license object not parsed: %+v", d)
	}
	if d := byKey["npm|no-license"]; d.License != "UNKNOWN" {
		t.Errorf("missing license must be UNKNOWN, got %q", d.License)
	}
	if d := byKey["PyPI|requests"]; d.Version != "2.31.0" {
		t.Errorf("requirements.txt not parsed: %+v", d)
	}
	if d := byKey["Go|github.com/gin-gonic/gin"]; d.Version != "v1.10.0" {
		t.Errorf("go.mod block not parsed: %+v", d)
	}
	if d := byKey["Go|github.com/foo/bar"]; d.Version != "v0.1.0" {
		t.Errorf("go.mod single require not parsed: %+v", d)
	}
	if d := byKey["crates.io|serde"]; d.Version != "1.0.200" {
		t.Errorf("Cargo.lock not parsed: %+v", d)
	}
	if d := byKey["RubyGems|rack"]; d.Version != "3.0.0" {
		t.Errorf("Gemfile.lock not parsed: %+v", d)
	}
	if d := byKey["npm|@babel/core"]; d.Version != "7.24.1" {
		t.Errorf("yarn.lock not parsed: %+v", d)
	}
	if d := byKey["npm|lodash"]; d.Version != "4.17.21" {
		t.Errorf("pnpm-lock.yaml not parsed: %+v", d)
	}
	if inv.UnknownLicense != 11 {
		t.Errorf("expected 11 undeclared licenses, got %d", inv.UnknownLicense)
	}
	if inv.LicenseCount != len(inv.Dependencies) {
		t.Errorf("license count %d != dependency count %d", inv.LicenseCount, len(inv.Dependencies))
	}
	if len(inv.Limitations) == 0 {
		t.Errorf("inventory must carry its limitations")
	}
}

func TestVersionAffected(t *testing.T) {
	cases := []struct {
		version, spec string
		want          bool
	}{
		{"1.3.0", "<1.4.0", true},
		{"1.4.0", "<1.4.0", false},
		{"2.0.0", ">=1.0.0, <2.0.0", false},
		{"1.9.9", ">=1.0.0, <2.0.0", true},
		{"1.2.3", "<=1.2.3", true},
		{"1.2.4", "<=1.2.3", false},
		{"v1.2.3", "=1.2.3", true},
		{"1.2.9", "1.2.x", true},
		{"1.3.0", "1.2.x", false},
		{"1.0.0", "*", true},
		{"1.0.0", "", false},
		{"", "<2.0.0", false},
		{"1.2.0-beta.1", "<1.2.0", false},
		{"not-a-version", "1.2.x", false},
	}
	for _, tc := range cases {
		if got := VersionAffected(tc.version, tc.spec); got != tc.want {
			t.Errorf("VersionAffected(%q, %q) = %v, want %v", tc.version, tc.spec, got, tc.want)
		}
	}
}

func TestMatchAdvisoriesIsDeterministic(t *testing.T) {
	inv := BuildInventory([]Source{{Path: "package-lock.json", Content: `{
		"lockfileVersion": 3,
		"packages": {
			"node_modules/left-pad": {"version": "1.3.0", "license": "MIT"},
			"node_modules/safe-pkg": {"version": "5.0.0", "license": "MIT"}
		}
	}`}})
	advisories := []models.OSVAdvisory{
		{AdvisoryID: "ADV-1", Ecosystem: "npm", PackageName: "left-pad", AffectedVersions: "<1.4.0", Severity: "high"},
		{AdvisoryID: "ADV-2", Ecosystem: "npm", PackageName: "left-pad", AffectedVersions: ">=2.0.0", Severity: "high"},
		{AdvisoryID: "ADV-3", Ecosystem: "PyPI", PackageName: "left-pad", AffectedVersions: "<9.0.0", Severity: "high"},
		{AdvisoryID: "ADV-4", Ecosystem: "npm", PackageName: "safe-pkg", AffectedVersions: "", Severity: "low"},
	}
	matches := MatchAdvisories(inv, advisories)
	if len(matches) != 1 {
		t.Fatalf("expected exactly one match, got %+v", matches)
	}
	if matches[0].Advisory.AdvisoryID != "ADV-1" || matches[0].Dependency.Name != "left-pad" {
		t.Errorf("unexpected match: %+v", matches[0])
	}
}

func TestCycloneDXExports(t *testing.T) {
	inv := BuildInventory([]Source{{Path: "package-lock.json", Content: `{
		"lockfileVersion": 3,
		"packages": {
			"node_modules/left-pad": {"version": "1.3.0", "license": "MIT"},
			"node_modules/no-license": {"version": "0.1.0"}
		}
	}`}})
	opts := BOMOptions{Name: "acme/app", Version: "main", Timestamp: "2026-01-02T03:04:05Z"}

	rawJSON, err := inv.CycloneDXJSON(opts)
	if err != nil {
		t.Fatalf("json export: %v", err)
	}
	var parsed struct {
		BOMFormat   string `json:"bomFormat"`
		SpecVersion string `json:"specVersion"`
		Metadata    struct {
			Timestamp string `json:"timestamp"`
			Component struct {
				Name string `json:"name"`
			} `json:"component"`
		} `json:"metadata"`
		Components []struct {
			Name     string `json:"name"`
			Version  string `json:"version"`
			Licenses []struct {
				License struct {
					ID string `json:"id"`
				} `json:"license"`
			} `json:"licenses"`
			Properties []struct {
				Name  string `json:"name"`
				Value string `json:"value"`
			} `json:"properties"`
		} `json:"components"`
		Properties []struct {
			Name  string `json:"name"`
			Value string `json:"value"`
		} `json:"properties"`
	}
	if err := json.Unmarshal(rawJSON, &parsed); err != nil {
		t.Fatalf("invalid json: %v", err)
	}
	if parsed.BOMFormat != "CycloneDX" || parsed.SpecVersion != "1.5" {
		t.Errorf("unexpected bom identity: %+v", parsed)
	}
	if parsed.Metadata.Timestamp != opts.Timestamp || parsed.Metadata.Component.Name != "acme/app" {
		t.Errorf("unexpected metadata: %+v", parsed.Metadata)
	}
	if len(parsed.Components) != 2 {
		t.Fatalf("expected 2 components, got %d", len(parsed.Components))
	}
	for _, c := range parsed.Components {
		if c.Name == "left-pad" && (len(c.Licenses) != 1 || c.Licenses[0].License.ID != "MIT") {
			t.Errorf("left-pad license not emitted as SPDX id: %+v", c)
		}
		if c.Name == "no-license" && len(c.Licenses) != 0 {
			t.Errorf("UNKNOWN license must not be emitted as an SPDX license: %+v", c)
		}
	}
	foundLimitation := false
	for _, p := range parsed.Properties {
		if p.Name == "leknowde:limitations" && strings.Contains(p.Value, "UNKNOWN") {
			foundLimitation = true
		}
	}
	if !foundLimitation {
		t.Errorf("SBOM must carry its limitations as properties: %+v", parsed.Properties)
	}

	rawXML, err := inv.CycloneDXXML(opts)
	if err != nil {
		t.Fatalf("xml export: %v", err)
	}
	if !strings.HasPrefix(string(rawXML), "<?xml") {
		t.Errorf("XML export missing declaration")
	}
	var parsedXML struct {
		XMLName     xml.Name `xml:"bom"`
		Serial      string   `xml:"serialNumber,attr"`
		SpecVersion string   `xml:"specVersion"`
		Components  []struct {
			Name string `xml:"name"`
		} `xml:"components>component"`
	}
	if err := xml.Unmarshal(rawXML, &parsedXML); err != nil {
		t.Fatalf("invalid xml: %v", err)
	}
	if parsedXML.SpecVersion != "1.5" || parsedXML.Serial == "" || len(parsedXML.Components) != 2 {
		t.Errorf("unexpected XML BOM: %+v", parsedXML)
	}
}

func TestManifestReportsRecordParseErrorsAndNoDeps(t *testing.T) {
	files := []Source{
		{Path: "package-lock.json", Content: "{not valid json"},
		{Path: "web/requirements.txt", Content: "requests==2.31.0\nflask==3.0.0\n"},
		{Path: "empty/yarn.lock", Content: "# yarn lockfile v1\n"},
		{Path: "notes.txt", Content: "not a manifest"},
	}
	inv := BuildInventory(files)
	if len(inv.ManifestReports) != 3 {
		t.Fatalf("expected 3 manifest reports, got %d: %+v", len(inv.ManifestReports), inv.ManifestReports)
	}
	byPath := map[string]ManifestReport{}
	for _, r := range inv.ManifestReports {
		byPath[r.Path] = r
	}
	if r := byPath["package-lock.json"]; r.Status != "parse_error" || r.Warning == "" || r.Dependencies != 0 {
		t.Errorf("malformed package-lock should be a parse error: %+v", r)
	}
	if r := byPath["web/requirements.txt"]; r.Status != "parsed" || r.Dependencies != 2 || r.Kind != "requirements.txt" {
		t.Errorf("requirements report wrong: %+v", r)
	}
	if r := byPath["empty/yarn.lock"]; r.Status != "parsed_no_dependencies" || r.Warning == "" {
		t.Errorf("empty yarn.lock should report no pinned dependencies: %+v", r)
	}
	if _, ok := byPath["notes.txt"]; ok {
		t.Errorf("non-manifest file must not appear in manifest reports")
	}

	raw, err := inv.CycloneDXJSON(BOMOptions{Name: "acme/app", Version: "main", Timestamp: "2026-01-01T00:00:00Z"})
	if err != nil {
		t.Fatalf("bom: %v", err)
	}
	var bom struct {
		Properties []struct {
			Name  string `json:"name"`
			Value string `json:"value"`
		} `json:"properties"`
	}
	if err := json.Unmarshal(raw, &bom); err != nil {
		t.Fatalf("decode bom: %v", err)
	}
	foundReports := false
	for _, p := range bom.Properties {
		if p.Name == "leknowde:manifest_reports" && strings.Contains(p.Value, "parse_error") {
			foundReports = true
		}
	}
	if !foundReports {
		t.Errorf("SBOM must carry manifest reports including parse errors: %+v", bom.Properties)
	}
}

func containsString(list []string, v string) bool {
	for _, s := range list {
		if s == v {
			return true
		}
	}
	return false
}
