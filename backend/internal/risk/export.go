package risk

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"sort"
	"strings"

	"github.com/leknowde/platform/backend/internal/models"
)

// ExportMeta names the snapshot a risk export was produced from.
type ExportMeta struct {
	Repository         string `json:"repository"`
	RepositoryID       string `json:"repository_id,omitempty"`
	Branch             string `json:"branch"`
	PathScope          string `json:"path_scope,omitempty"`
	GeneratedAt        string `json:"generated_at"`
	FilesScanned       int    `json:"files_scanned"`
	AdvisoriesImported int    `json:"advisories_imported"`
	AdvisoryMatches    int    `json:"advisory_matches"`
}

const riskNotice = "Pattern-based scan: fixed regular expressions plus entropy checks for credential-shaped strings, dangerous constructs, and exact matching against operator-imported advisory records. It is not full SAST, executes no code, and does not query a live vulnerability database. Findings are review candidates, not confirmed vulnerabilities."

var riskLimitations = []string{
	"Regular expressions and a character-entropy threshold catch common credential shapes; they cannot prove whether a value is live.",
	"Matched secret literals are redacted and never stored in findings or returned here.",
	"Dangerous-construct rules point to review locations; they do not establish exploitability.",
	"Advisory matching only uses records an operator imported into this organization; check the import timestamps before relying on them.",
	"Files under node_modules/, vendor/, dist/, generated binaries and files larger than 900 KB are skipped.",
}

func sarifLevel(severity string) string {
	switch strings.ToLower(strings.TrimSpace(severity)) {
	case "critical", "high":
		return "error"
	case "medium":
		return "warning"
	default:
		return "note"
	}
}

func findingEvidence(f models.Finding) map[string]any {
	out := map[string]any{}
	if strings.TrimSpace(f.Evidence) == "" {
		return out
	}
	_ = json.Unmarshal([]byte(f.Evidence), &out)
	return out
}

// ruleID derives a stable SARIF rule identifier from the finding kind and the
// matched pattern or advisory. It contains no secret material.
func ruleID(f models.Finding, evidence map[string]any) string {
	switch f.Kind {
	case "risk_secret":
		pattern := strings.TrimSpace(stripForID(asString(evidence["pattern"])))
		if pattern == "" {
			pattern = "credential"
		}
		return "LK-SECRET-" + pattern
	case "risk_dangerous_construct":
		pattern := strings.TrimSpace(stripForID(asString(evidence["pattern"])))
		if pattern == "" {
			pattern = "construct"
		}
		return "LK-DANGER-" + pattern
	case "vulnerable_dependency":
		return "LK-ADVISORY-MATCH"
	default:
		return "LK-FINDING-" + stripForID(f.Kind)
	}
}

func stripForID(value string) string {
	value = strings.ToLower(strings.TrimSpace(value))
	var b strings.Builder
	for _, r := range value {
		switch {
		case r >= 'a' && r <= 'z', r >= '0' && r <= '9', r == '-', r == '_':
			b.WriteRune(r)
		case r == ' ' || r == '.':
			b.WriteByte('-')
		}
	}
	out := strings.Trim(b.String(), "-")
	if out == "" {
		return "rule"
	}
	return out
}

func asString(v any) string {
	if s, ok := v.(string); ok {
		return s
	}
	return ""
}

func fingerprint(parts ...string) string {
	sum := sha256.Sum256([]byte(strings.Join(parts, "|")))
	return hex.EncodeToString(sum[:12])
}

// SARIF renders findings as a SARIF 2.1.0 document with honest tool metadata.
// Secret literals are never present in models.Finding, so redaction is
// preserved by construction.
func SARIF(meta ExportMeta, findings []models.Finding) map[string]any {
	type ruleInfo struct {
		id       string
		title    string
		desc     string
		severity string
	}
	rulesByID := map[string]ruleInfo{}
	results := make([]map[string]any, 0, len(findings))
	for _, f := range findings {
		ev := findingEvidence(f)
		rid := ruleID(f, ev)
		if _, exists := rulesByID[rid]; !exists {
			rulesByID[rid] = ruleInfo{id: rid, title: f.Title, desc: f.Description, severity: f.Severity}
		}
		line := f.StartLine
		if line < 1 {
			line = 1
		}
		endLine := f.EndLine
		if endLine < line {
			endLine = line
		}
		props := map[string]any{
			"leknowde_kind": f.Kind,
			"severity":      f.Severity,
			"method":        asString(ev["method"]),
			"redacted":      true,
		}
		if pattern := asString(ev["pattern"]); pattern != "" && f.Kind != "risk_secret" {
			props["pattern"] = pattern
		}
		if adv := asString(ev["advisory_id"]); adv != "" {
			props["advisory_id"] = adv
			props["imported_at"] = asString(ev["imported_at"])
			props["ecosystem"] = asString(ev["ecosystem"])
			props["package"] = asString(ev["package"])
			props["version"] = asString(ev["version"])
		}
		results = append(results, map[string]any{
			"ruleId":  rid,
			"level":   sarifLevel(f.Severity),
			"message": map[string]any{"text": f.Title + " — " + f.Description},
			"locations": []map[string]any{{
				"physicalLocation": map[string]any{
					"artifactLocation": map[string]any{"uri": f.FilePath},
					"region":           map[string]any{"startLine": line, "endLine": endLine},
				},
			}},
			"partialFingerprints": map[string]any{
				"leknowdeFinding/v1": fingerprint(f.Kind, f.FilePath, asString(ev["pattern"]), asString(ev["advisory_id"]), asString(ev["key"])),
			},
			"properties": props,
		})
	}
	ids := make([]string, 0, len(rulesByID))
	for id := range rulesByID {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	rules := make([]map[string]any, 0, len(ids))
	for _, id := range ids {
		r := rulesByID[id]
		rules = append(rules, map[string]any{
			"id":               r.id,
			"name":             r.title,
			"shortDescription": map[string]any{"text": r.title},
			"fullDescription":  map[string]any{"text": r.desc},
			"defaultConfiguration": map[string]any{
				"level": sarifLevel(r.severity),
			},
			"properties": map[string]any{"tags": []string{"security", "pattern-scan", "review-candidate"}},
		})
	}
	severityCounts := map[string]int{"critical": 0, "high": 0, "medium": 0, "low": 0}
	for _, f := range findings {
		severityCounts[strings.ToLower(f.Severity)]++
	}
	return map[string]any{
		"$schema": "https://json.schemastore.org/sarif-2.1.0.json",
		"version": "2.1.0",
		"runs": []map[string]any{{
			"tool": map[string]any{
				"driver": map[string]any{
					"name":            "LeKnowde Pattern Risk Scanner",
					"version":         "1.0.0",
					"semanticVersion": "1.0.0",
					"informationUri":  "https://github.com/Allen73737/Leknowde",
					"rules":           rules,
				},
			},
			"results": results,
			"properties": map[string]any{
				"method":              "pattern-based scan + imported-advisory match",
				"not_full_sast":       true,
				"notice":              riskNotice,
				"limitations":         riskLimitations,
				"repository":          meta.Repository,
				"repository_id":       meta.RepositoryID,
				"branch":              meta.Branch,
				"path_scope":          meta.PathScope,
				"generated_at":        meta.GeneratedAt,
				"files_scanned":       meta.FilesScanned,
				"advisories_imported": meta.AdvisoriesImported,
				"advisory_matches":    meta.AdvisoryMatches,
				"counts": map[string]any{
					"total":    len(findings),
					"severity": severityCounts,
				},
			},
		}},
	}
}

// CIJSON renders the CI-friendly JSON envelope for the same pattern scan.
func CIJSON(meta ExportMeta, findings []models.Finding) map[string]any {
	severityCounts := map[string]int{"critical": 0, "high": 0, "medium": 0, "low": 0}
	byKind := map[string]int{}
	items := make([]map[string]any, 0, len(findings))
	for _, f := range findings {
		severityCounts[strings.ToLower(f.Severity)]++
		byKind[f.Kind]++
		item := map[string]any{
			"kind":        f.Kind,
			"severity":    f.Severity,
			"title":       f.Title,
			"description": f.Description,
			"file_path":   f.FilePath,
			"start_line":  f.StartLine,
			"end_line":    f.EndLine,
			"status":      f.Status,
			"evidence":    findingEvidence(f),
		}
		items = append(items, item)
	}
	return map[string]any{
		"schema":              "leknowde.risk-export.v1",
		"generated_at":        meta.GeneratedAt,
		"repository":          meta.Repository,
		"repository_id":       meta.RepositoryID,
		"branch":              meta.Branch,
		"path_scope":          meta.PathScope,
		"method":              "pattern-based scan + imported-advisory match",
		"not_full_sast":       true,
		"notice":              riskNotice,
		"files_scanned":       meta.FilesScanned,
		"advisories_imported": meta.AdvisoriesImported,
		"advisory_matches":    meta.AdvisoryMatches,
		"counts": map[string]any{
			"total":    len(findings),
			"severity": severityCounts,
			"by_kind":  byKind,
		},
		"findings":    items,
		"limitations": riskLimitations,
	}
}
