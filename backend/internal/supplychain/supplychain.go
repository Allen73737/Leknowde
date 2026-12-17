// Package supplychain parses indexed lockfiles and manifests into a
// dependency inventory, builds CycloneDX 1.5 SBOMs in JSON or XML, and matches
// operator-imported advisory records deterministically. Licenses are reported
// only when a manifest actually states them; everything else is UNKNOWN rather
// than guessed from a package name.
package supplychain

import (
	"crypto/rand"
	"encoding/json"
	"encoding/xml"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/leknowde/platform/backend/internal/models"
)

type Source struct {
	Path    string
	Content string
}

type Dependency struct {
	Name       string `json:"name"`
	Version    string `json:"version"`
	Ecosystem  string `json:"ecosystem"`
	License    string `json:"license"`
	SourceFile string `json:"source_file"`
	Direct     bool   `json:"direct"`
}

type LicenseCount struct {
	License string `json:"license"`
	Count   int    `json:"count"`
}

// ManifestReport records what the deterministic parser did with one indexed
// manifest file: which kind it was recognised as, whether it parsed, how many
// dependencies it contributed, and any parser warning. It exists so the UI and
// exports can show which lockfiles were actually parsed instead of implying
// every manifest was understood.
type ManifestReport struct {
	Path         string `json:"path"`
	Kind         string `json:"kind"`
	Status       string `json:"status"`
	Dependencies int    `json:"dependencies"`
	Warning      string `json:"warning,omitempty"`
}

type Inventory struct {
	Dependencies    []Dependency     `json:"dependencies"`
	Licenses        []LicenseCount   `json:"licenses"`
	LicenseCount    int              `json:"license_count"`
	UnknownLicense  int              `json:"unknown_license"`
	ManifestFiles   []string         `json:"manifest_files"`
	ManifestReports []ManifestReport `json:"manifest_reports"`
	Limitations     []string         `json:"limitations"`
}

var manifestBasenames = map[string]bool{
	"package-lock.json":   true,
	"npm-shrinkwrap.json": true,
	"yarn.lock":           true,
	"pnpm-lock.yaml":      true,
	"go.mod":              true,
	"Cargo.lock":          true,
	"Gemfile.lock":        true,
	"requirements.txt":    true,
}

// IsManifest reports whether a path looks like a dependency manifest this
// package understands.
func IsManifest(p string) bool {
	base := p
	if i := strings.LastIndex(p, "/"); i >= 0 {
		base = p[i+1:]
	}
	if manifestBasenames[base] {
		return true
	}
	return strings.HasPrefix(base, "requirements") && strings.HasSuffix(base, ".txt")
}

// BuildInventory parses the recognised manifests among the supplied files.
// Unknown manifest formats are ignored rather than heuristically guessed.
func BuildInventory(files []Source) Inventory {
	inv := Inventory{
		Dependencies:    []Dependency{},
		Licenses:        []LicenseCount{},
		ManifestFiles:   []string{},
		ManifestReports: []ManifestReport{},
		Limitations: []string{
			"Only package-lock.json, yarn.lock, pnpm-lock.yaml, requirements*.txt, go.mod, Cargo.lock and Gemfile.lock are parsed.",
			"Licenses come from lockfile or manifest metadata when present; missing licenses are reported as UNKNOWN, not inferred.",
			"Versions are reported exactly as written in each manifest; lockfile ranges are not resolved against a registry.",
		},
	}
	seen := map[string]bool{}
	add := func(d Dependency) {
		d.License = normalizeLicense(d.License)
		key := d.Ecosystem + "|" + d.Name + "|" + d.Version
		if d.Name == "" || seen[key] {
			return
		}
		seen[key] = true
		inv.Dependencies = append(inv.Dependencies, d)
	}
	for _, f := range files {
		if !IsManifest(f.Path) {
			continue
		}
		inv.ManifestFiles = append(inv.ManifestFiles, f.Path)
		base := f.Path
		if i := strings.LastIndex(base, "/"); i >= 0 {
			base = base[i+1:]
		}
		kind := base
		if strings.HasPrefix(base, "requirements") && strings.HasSuffix(base, ".txt") {
			kind = "requirements.txt"
		}
		report := ManifestReport{Path: f.Path, Kind: kind, Status: "parsed"}
		before := len(inv.Dependencies)
		fileAdd := func(d Dependency) { add(d) }
		parseFailed := false
		if base == "package-lock.json" || base == "npm-shrinkwrap.json" {
			var probe any
			if json.Unmarshal([]byte(f.Content), &probe) != nil {
				parseFailed = true
			}
		}
		if parseFailed {
			report.Status = "parse_error"
			report.Warning = "invalid JSON; no dependencies were parsed from this file"
		} else {
			switch base {
			case "package-lock.json", "npm-shrinkwrap.json":
				parsePackageLock(f.Path, f.Content, fileAdd)
			case "yarn.lock":
				parseYarnLock(f.Path, f.Content, fileAdd)
			case "pnpm-lock.yaml":
				parsePNPMLock(f.Path, f.Content, fileAdd)
			case "go.mod":
				parseGoMod(f.Path, f.Content, fileAdd)
			case "Cargo.lock":
				parseCargoLock(f.Path, f.Content, fileAdd)
			case "Gemfile.lock":
				parseGemfileLock(f.Path, f.Content, fileAdd)
			default:
				if strings.HasPrefix(base, "requirements") && strings.HasSuffix(base, ".txt") {
					parseRequirements(f.Path, f.Content, fileAdd)
				}
			}
			report.Dependencies = len(inv.Dependencies) - before
			if report.Dependencies == 0 {
				report.Status = "parsed_no_dependencies"
				report.Warning = "file was recognised but no pinned dependencies matched the expected format"
			}
		}
		inv.ManifestReports = append(inv.ManifestReports, report)
	}
	sort.Slice(inv.Dependencies, func(i, j int) bool {
		if inv.Dependencies[i].Ecosystem != inv.Dependencies[j].Ecosystem {
			return inv.Dependencies[i].Ecosystem < inv.Dependencies[j].Ecosystem
		}
		if inv.Dependencies[i].Name != inv.Dependencies[j].Name {
			return inv.Dependencies[i].Name < inv.Dependencies[j].Name
		}
		return inv.Dependencies[i].Version < inv.Dependencies[j].Version
	})
	counts := map[string]int{}
	for _, d := range inv.Dependencies {
		counts[d.License]++
		if d.License == "UNKNOWN" {
			inv.UnknownLicense++
		}
	}
	inv.LicenseCount = len(inv.Dependencies)
	keys := make([]string, 0, len(counts))
	for k := range counts {
		keys = append(keys, k)
	}
	sort.Slice(keys, func(i, j int) bool {
		if counts[keys[i]] != counts[keys[j]] {
			return counts[keys[i]] > counts[keys[j]]
		}
		return keys[i] < keys[j]
	})
	for _, k := range keys {
		inv.Licenses = append(inv.Licenses, LicenseCount{License: k, Count: counts[k]})
	}
	return inv
}

func normalizeLicense(value string) string {
	v := strings.TrimSpace(value)
	if v == "" {
		return "UNKNOWN"
	}
	return v
}

func licenseFromJSON(raw json.RawMessage) string {
	if len(raw) == 0 {
		return ""
	}
	var s string
	if json.Unmarshal(raw, &s) == nil {
		return s
	}
	var obj struct {
		Type string `json:"type"`
		Name string `json:"name"`
	}
	if json.Unmarshal(raw, &obj) == nil {
		if obj.Type != "" {
			return obj.Type
		}
		return obj.Name
	}
	var list []struct {
		Type string `json:"type"`
	}
	if json.Unmarshal(raw, &list) == nil && len(list) > 0 {
		return list[0].Type
	}
	return ""
}

func parsePackageLock(path, content string, add func(Dependency)) {
	var doc struct {
		Packages map[string]struct {
			Version  string          `json:"version"`
			License  json.RawMessage `json:"license"`
			Dev      bool            `json:"dev"`
			Optional bool            `json:"optional"`
		} `json:"packages"`
		Dependencies map[string]struct {
			Version      string                     `json:"version"`
			Dev          bool                       `json:"dev"`
			Optional     bool                       `json:"optional"`
			Dependencies map[string]json.RawMessage `json:"dependencies"`
		} `json:"dependencies"`
	}
	if json.Unmarshal([]byte(content), &doc) != nil {
		return
	}
	for key, pkg := range doc.Packages {
		if key == "" || pkg.Version == "" {
			continue
		}
		idx := strings.LastIndex(key, "node_modules/")
		if idx < 0 {
			continue
		}
		name := key[idx+len("node_modules/"):]
		if name == "" || strings.Contains(name, "/node_modules/") {
			continue
		}
		add(Dependency{Name: name, Version: pkg.Version, Ecosystem: "npm", License: licenseFromJSON(pkg.License), SourceFile: path})
	}
	if len(doc.Packages) == 0 {
		// Decode recursive v1 dependencies as a generic tree.
		var raw struct {
			Dependencies map[string]json.RawMessage `json:"dependencies"`
		}
		if json.Unmarshal([]byte(content), &raw) == nil {
			var walkRaw func(map[string]json.RawMessage, int)
			walkRaw = func(nodes map[string]json.RawMessage, depth int) {
				if depth > 6 {
					return
				}
				names := make([]string, 0, len(nodes))
				for n := range nodes {
					names = append(names, n)
				}
				sort.Strings(names)
				for _, name := range names {
					var item struct {
						Version      string                     `json:"version"`
						Dev          bool                       `json:"dev"`
						License      json.RawMessage            `json:"license"`
						Dependencies map[string]json.RawMessage `json:"dependencies"`
					}
					if json.Unmarshal(nodes[name], &item) != nil {
						continue
					}
					add(Dependency{Name: name, Version: item.Version, Ecosystem: "npm", License: licenseFromJSON(item.License), SourceFile: path})
					if len(item.Dependencies) > 0 {
						walkRaw(item.Dependencies, depth+1)
					}
				}
			}
			walkRaw(raw.Dependencies, 0)
		}
	}
}

func npmNameFromSpec(spec string) string {
	spec = strings.Trim(spec, "\"'")
	// Scoped: @scope/name@range → strip the last @
	if strings.HasPrefix(spec, "@") {
		if i := strings.Index(spec[1:], "@"); i >= 0 {
			return spec[:i+1]
		}
		return spec
	}
	if i := strings.Index(spec, "@"); i >= 0 {
		return spec[:i]
	}
	return spec
}

func parseYarnLock(path, content string, add func(Dependency)) {
	lines := strings.Split(content, "\n")
	current := ""
	for _, line := range lines {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" || strings.HasPrefix(trimmed, "#") {
			continue
		}
		if !strings.HasPrefix(line, " ") && strings.HasSuffix(trimmed, ":") {
			header := strings.TrimSuffix(trimmed, ":")
			first := strings.Split(header, ",")[0]
			current = npmNameFromSpec(first)
			continue
		}
		if current != "" && strings.HasPrefix(trimmed, "version ") {
			v := strings.Trim(strings.TrimPrefix(trimmed, "version "), "\"'")
			add(Dependency{Name: current, Version: v, Ecosystem: "npm", SourceFile: path})
			current = ""
		}
	}
}

func parsePNPMLock(path, content string, add func(Dependency)) {
	lines := strings.Split(content, "\n")
	current := ""
	for _, line := range lines {
		trimmed := strings.TrimSpace(line)
		if strings.HasPrefix(trimmed, "/") && strings.HasSuffix(trimmed, ":") {
			entry := strings.TrimSuffix(strings.TrimPrefix(trimmed, "/"), ":")
			entry = strings.Trim(entry, "'\"")
			// Remove peer suffix "(react@18.2.0)".
			if i := strings.Index(entry, "("); i >= 0 {
				entry = entry[:i]
			}
			if at := strings.LastIndex(entry, "@"); at > 0 {
				current = entry[:at]
				v := entry[at+1:]
				add(Dependency{Name: current, Version: v, Ecosystem: "npm", SourceFile: path})
			}
		}
	}
}

func parseRequirements(path, content string, add func(Dependency)) {
	for _, line := range strings.Split(content, "\n") {
		t := strings.TrimSpace(line)
		if t == "" || strings.HasPrefix(t, "#") || strings.HasPrefix(t, "-") {
			continue
		}
		if i := strings.Index(t, ";"); i >= 0 {
			t = strings.TrimSpace(t[:i])
		}
		if i := strings.Index(t, "=="); i > 0 {
			name := strings.TrimSpace(t[:i])
			version := strings.TrimSpace(t[i+2:])
			if j := strings.IndexAny(version, " #,"); j >= 0 {
				version = version[:j]
			}
			add(Dependency{Name: name, Version: version, Ecosystem: "PyPI", SourceFile: path})
		}
	}
}

func parseGoMod(path, content string, add func(Dependency)) {
	inBlock := false
	for _, line := range strings.Split(content, "\n") {
		t := strings.TrimSpace(line)
		if idx := strings.Index(t, "//"); idx >= 0 {
			t = strings.TrimSpace(t[:idx])
		}
		if t == "" {
			continue
		}
		if strings.HasPrefix(t, "require (") {
			inBlock = true
			continue
		}
		if inBlock && t == ")" {
			inBlock = false
			continue
		}
		fields := strings.Fields(t)
		if inBlock && len(fields) >= 2 {
			add(Dependency{Name: fields[0], Version: fields[1], Ecosystem: "Go", SourceFile: path})
			continue
		}
		if strings.HasPrefix(t, "require ") {
			fields = strings.Fields(strings.TrimPrefix(t, "require "))
			if len(fields) >= 2 {
				add(Dependency{Name: fields[0], Version: fields[1], Ecosystem: "Go", SourceFile: path})
			}
		}
	}
}

func parseCargoLock(path, content string, add func(Dependency)) {
	var name, version string
	flush := func() {
		if name != "" && version != "" {
			add(Dependency{Name: name, Version: version, Ecosystem: "crates.io", SourceFile: path})
		}
		name, version = "", ""
	}
	for _, line := range strings.Split(content, "\n") {
		t := strings.TrimSpace(line)
		if t == "[[package]]" {
			flush()
			continue
		}
		if strings.HasPrefix(t, "name = ") {
			name = strings.Trim(strings.TrimPrefix(t, "name = "), "\"")
		} else if strings.HasPrefix(t, "version = ") {
			version = strings.Trim(strings.TrimPrefix(t, "version = "), "\"")
		}
	}
	flush()
}

func parseGemfileLock(path, content string, add func(Dependency)) {
	inSpecs := false
	for _, line := range strings.Split(content, "\n") {
		if line == "  specs:" {
			inSpecs = true
			continue
		}
		if inSpecs {
			if !strings.HasPrefix(line, "    ") || strings.HasPrefix(line, "      ") {
				if strings.TrimSpace(line) != "" && !strings.HasPrefix(line, "    ") {
					inSpecs = false
				}
				continue
			}
			t := strings.TrimSpace(line)
			if open := strings.Index(t, " ("); open > 0 && strings.HasSuffix(t, ")") {
				name := t[:open]
				version := strings.TrimSuffix(t[open+2:], ")")
				if i := strings.Index(version, "-"); i > 0 {
					version = version[:i]
				}
				add(Dependency{Name: name, Version: version, Ecosystem: "RubyGems", SourceFile: path})
			}
		}
	}
}

// ---------------------------------------------------------------------------
// Advisories
// ---------------------------------------------------------------------------

type AdvisoryMatch struct {
	Advisory   models.OSVAdvisory `json:"advisory"`
	Dependency Dependency         `json:"dependency"`
}

// MatchAdvisories returns advisory/package pairs whose ecosystem and package
// name match and whose version satisfies the advisory's comma-separated
// comparator expression. Unparseable expressions never match (they are not
// treated as "affected").
func MatchAdvisories(inv Inventory, advisories []models.OSVAdvisory) []AdvisoryMatch {
	out := []AdvisoryMatch{}
	for _, adv := range advisories {
		for _, dep := range inv.Dependencies {
			if !strings.EqualFold(adv.Ecosystem, dep.Ecosystem) {
				continue
			}
			if !strings.EqualFold(adv.PackageName, dep.Name) {
				continue
			}
			if !VersionAffected(dep.Version, adv.AffectedVersions) {
				continue
			}
			out = append(out, AdvisoryMatch{Advisory: adv, Dependency: dep})
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Advisory.PackageName != out[j].Advisory.PackageName {
			return out[i].Advisory.PackageName < out[j].Advisory.PackageName
		}
		return out[i].Advisory.AdvisoryID < out[j].Advisory.AdvisoryID
	})
	return out
}

// VersionAffected evaluates a comma-separated comparator list. Supported
// clauses: "<1.2.3", "<=1.2.3", ">1.2.3", ">=1.2.3", "=1.2.3", "1.2.x" (prefix
// wildcard) and "*". All clauses must hold.
func VersionAffected(version, spec string) bool {
	version = strings.TrimPrefix(strings.TrimSpace(version), "v")
	if version == "" {
		return false
	}
	spec = strings.TrimSpace(spec)
	if spec == "" || spec == "*" {
		return spec == "*"
	}
	for _, raw := range strings.Split(spec, ",") {
		clause := strings.TrimSpace(raw)
		if clause == "" {
			continue
		}
		if clause == "*" {
			continue
		}
		switch {
		case strings.HasPrefix(clause, "<="):
			if compareVersions(version, strings.TrimSpace(clause[2:])) > 0 {
				return false
			}
		case strings.HasPrefix(clause, ">="):
			if compareVersions(version, strings.TrimSpace(clause[2:])) < 0 {
				return false
			}
		case strings.HasPrefix(clause, "<"):
			if compareVersions(version, strings.TrimSpace(clause[1:])) >= 0 {
				return false
			}
		case strings.HasPrefix(clause, ">"):
			if compareVersions(version, strings.TrimSpace(clause[1:])) <= 0 {
				return false
			}
		case strings.HasPrefix(clause, "="):
			if compareVersions(version, strings.TrimSpace(clause[1:])) != 0 {
				return false
			}
		case strings.Contains(clause, "x") || strings.Contains(clause, "*"):
			prefix := strings.TrimRight(clause, "xX*.")
			if prefix == "" {
				continue
			}
			if !strings.HasPrefix(version+".", prefix+".") && version != prefix {
				return false
			}
		default:
			if compareVersions(version, clause) != 0 {
				return false
			}
		}
	}
	return true
}

func compareVersions(a, b string) int {
	a = strings.TrimPrefix(strings.TrimSpace(a), "v")
	b = strings.TrimPrefix(strings.TrimSpace(b), "v")
	pa := strings.Split(strings.Split(a, "-")[0], ".")
	pb := strings.Split(strings.Split(b, "-")[0], ".")
	n := len(pa)
	if len(pb) > n {
		n = len(pb)
	}
	for i := 0; i < n; i++ {
		va, vb := 0, 0
		if i < len(pa) {
			if parsed, err := strconv.Atoi(pa[i]); err == nil {
				va = parsed
			}
		}
		if i < len(pb) {
			if parsed, err := strconv.Atoi(pb[i]); err == nil {
				vb = parsed
			}
		}
		if va < vb {
			return -1
		}
		if va > vb {
			return 1
		}
	}
	return 0
}

// ---------------------------------------------------------------------------
// CycloneDX 1.5 export
// ---------------------------------------------------------------------------

type cdxLicense struct {
	License *cdxLicenseInfo `json:"license,omitempty"`
}

type cdxLicenseInfo struct {
	ID string `json:"id,omitempty"`
}

type cdxProperty struct {
	Name  string `json:"name"`
	Value string `json:"value"`
}

type cdxComponent struct {
	Type       string        `json:"type"`
	BOMRef     string        `json:"bom-ref"`
	Name       string        `json:"name"`
	Version    string        `json:"version"`
	Purl       string        `json:"purl,omitempty"`
	Licenses   []cdxLicense  `json:"licenses,omitempty"`
	Properties []cdxProperty `json:"properties,omitempty"`
}

type cdxBOM struct {
	BOMFormat   string `json:"bomFormat"`
	SpecVersion string `json:"specVersion"`
	Serial      string `json:"serialNumber"`
	Version     int    `json:"version"`
	Metadata    struct {
		Timestamp string `json:"timestamp"`
		Tools     struct {
			Components []map[string]any `json:"components"`
		} `json:"tools"`
		Component struct {
			Type    string `json:"type"`
			Name    string `json:"name"`
			Version string `json:"version"`
		} `json:"component"`
	} `json:"metadata"`
	Components []cdxComponent `json:"components"`
	Properties []cdxProperty  `json:"properties"`
}

func purl(d Dependency) string {
	name := d.Name
	switch d.Ecosystem {
	case "npm":
		name = strings.ReplaceAll(name, "@", "%40")
	case "PyPI":
		name = strings.ToLower(name)
	}
	if d.Version == "" {
		return "pkg:" + strings.ToLower(d.Ecosystem) + "/" + name
	}
	return "pkg:" + strings.ToLower(d.Ecosystem) + "/" + name + "@" + d.Version
}

func licenseID(license string) string {
	if license == "" || license == "UNKNOWN" {
		return ""
	}
	trimmed := strings.TrimSpace(license)
	// SPDX identifiers are short and ASCII; free-form values stay as properties
	// only so we do not claim a valid SPDX id we cannot verify.
	if len(trimmed) <= 64 && !strings.ContainsAny(trimmed, " /") {
		return trimmed
	}
	return ""
}

func serialNumber() string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "urn:uuid:00000000-0000-4000-8000-000000000000"
	}
	b[6] = (b[6] & 0x0f) | 0x40
	b[8] = (b[8] & 0x3f) | 0x80
	return fmt.Sprintf("urn:uuid:%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:16])
}

// BOMOptions names the logical project the SBOM describes.
type BOMOptions struct {
	Name      string
	Version   string
	Timestamp string
}

// CycloneDXJSON renders a CycloneDX 1.5 JSON document.
func (inv Inventory) CycloneDXJSON(opts BOMOptions) ([]byte, error) {
	if opts.Timestamp == "" {
		opts.Timestamp = time.Now().UTC().Format(time.RFC3339)
	}
	if opts.Name == "" {
		opts.Name = "repository"
	}
	var bom cdxBOM
	bom.BOMFormat = "CycloneDX"
	bom.SpecVersion = "1.5"
	bom.Serial = serialNumber()
	bom.Version = 1
	bom.Metadata.Timestamp = opts.Timestamp
	bom.Metadata.Tools.Components = []map[string]any{{"type": "application", "name": "LeKnowde", "version": "0.1.0"}}
	bom.Metadata.Component.Type = "application"
	bom.Metadata.Component.Name = opts.Name
	bom.Metadata.Component.Version = opts.Version
	bom.Components = []cdxComponent{}
	for _, d := range inv.Dependencies {
		comp := cdxComponent{
			Type: "library", BOMRef: purl(d), Name: d.Name, Version: d.Version, Purl: purl(d),
			Properties: []cdxProperty{
				{Name: "leknowde:ecosystem", Value: d.Ecosystem},
				{Name: "leknowde:source_file", Value: d.SourceFile},
				{Name: "leknowde:license_declared", Value: d.License},
			},
		}
		if id := licenseID(d.License); id != "" {
			comp.Licenses = []cdxLicense{{License: &cdxLicenseInfo{ID: id}}}
		}
		bom.Components = append(bom.Components, comp)
	}
	manifestReportJSON, _ := json.Marshal(inv.ManifestReports)
	bom.Properties = []cdxProperty{
		{Name: "leknowde:generated_by", Value: "LeKnowde deterministic lockfile parser"},
		{Name: "leknowde:limitations", Value: strings.Join(inv.Limitations, " | ")},
		{Name: "leknowde:manifest_files", Value: strings.Join(inv.ManifestFiles, ",")},
		{Name: "leknowde:manifest_reports", Value: string(manifestReportJSON)},
		{Name: "leknowde:dependencies_total", Value: strconv.Itoa(len(inv.Dependencies))},
	}
	return json.MarshalIndent(bom, "", "  ")
}

type xmlLicense struct {
	ID string `xml:"id,omitempty"`
}

type xmlComponent struct {
	Type     string        `xml:"type,attr"`
	BOMRef   string        `xml:"bom-ref,attr"`
	Name     string        `xml:"name"`
	Version  string        `xml:"version,omitempty"`
	Purl     string        `xml:"purl,omitempty"`
	Licenses []xmlLicense  `xml:"licenses>license,omitempty"`
	Props    []xmlProperty `xml:"properties>property,omitempty"`
}

type xmlProperty struct {
	Name  string `xml:"name,attr"`
	Value string `xml:",chardata"`
}

type xmlBOM struct {
	XMLName     xml.Name       `xml:"bom"`
	Xmlns       string         `xml:"xmlns,attr"`
	Serial      string         `xml:"serialNumber,attr"`
	Version     int            `xml:"version,attr"`
	BOMFormat   string         `xml:"bomFormat"`
	SpecVersion string         `xml:"specVersion"`
	Metadata    xmlMetadata    `xml:"metadata"`
	Components  []xmlComponent `xml:"components>component"`
	Properties  []xmlProperty  `xml:"properties>property"`
}

type xmlMetadata struct {
	Timestamp string `xml:"timestamp"`
	Component struct {
		Type    string `xml:"type,attr"`
		Name    string `xml:"name"`
		Version string `xml:"version,omitempty"`
	} `xml:"component"`
}

// CycloneDXXML renders a CycloneDX 1.5 XML document.
func (inv Inventory) CycloneDXXML(opts BOMOptions) ([]byte, error) {
	if opts.Timestamp == "" {
		opts.Timestamp = time.Now().UTC().Format(time.RFC3339)
	}
	if opts.Name == "" {
		opts.Name = "repository"
	}
	bom := xmlBOM{
		Xmlns:       "http://cyclonedx.org/schema/bom/1.5",
		Serial:      serialNumber(),
		Version:     1,
		BOMFormat:   "CycloneDX",
		SpecVersion: "1.5",
	}
	bom.Metadata.Timestamp = opts.Timestamp
	bom.Metadata.Component.Type = "application"
	bom.Metadata.Component.Name = opts.Name
	bom.Metadata.Component.Version = opts.Version
	for _, d := range inv.Dependencies {
		comp := xmlComponent{
			Type: "library", BOMRef: purl(d), Name: d.Name, Version: d.Version, Purl: purl(d),
			Props: []xmlProperty{
				{Name: "leknowde:ecosystem", Value: d.Ecosystem},
				{Name: "leknowde:source_file", Value: d.SourceFile},
				{Name: "leknowde:license_declared", Value: d.License},
			},
		}
		if id := licenseID(d.License); id != "" {
			comp.Licenses = []xmlLicense{{ID: id}}
		}
		bom.Components = append(bom.Components, comp)
	}
	manifestReportJSON, _ := json.Marshal(inv.ManifestReports)
	bom.Properties = []xmlProperty{
		{Name: "leknowde:generated_by", Value: "LeKnowde deterministic lockfile parser"},
		{Name: "leknowde:limitations", Value: strings.Join(inv.Limitations, " | ")},
		{Name: "leknowde:manifest_files", Value: strings.Join(inv.ManifestFiles, ",")},
		{Name: "leknowde:manifest_reports", Value: string(manifestReportJSON)},
		{Name: "leknowde:dependencies_total", Value: strconv.Itoa(len(inv.Dependencies))},
	}
	raw, err := xml.MarshalIndent(bom, "", "  ")
	if err != nil {
		return nil, err
	}
	return append([]byte(xml.Header), raw...), nil
}
