package check

import (
	"crypto/sha256"
	"encoding/hex"
	"sort"
	"strings"
)

// ExportMeta names the stored policy run or ad-hoc check being exported.
type ExportMeta struct {
	RepositoryFullName string `json:"repository"`
	RepositoryID       string `json:"repository_id,omitempty"`
	Branch             string `json:"branch"`
	CommitSHA          string `json:"commit_sha,omitempty"`
	PolicyID           string `json:"policy_id,omitempty"`
	PolicyName         string `json:"policy_name,omitempty"`
	RunID              string `json:"run_id,omitempty"`
	GeneratedAt        string `json:"generated_at"`
	Source             string `json:"source"`
}

func gateLevel(severity string) string {
	switch strings.ToLower(strings.TrimSpace(severity)) {
	case "critical", "high":
		return "error"
	case "medium":
		return "warning"
	default:
		return "note"
	}
}

func gateRuleID(v Violation) string {
	base := strings.TrimSpace(v.Rule)
	if base == "" {
		base = strings.TrimSpace(v.Code)
	}
	if base == "" {
		base = "policy"
	}
	var b strings.Builder
	for _, r := range strings.ToLower(base) {
		switch {
		case r >= 'a' && r <= 'z', r >= '0' && r <= '9', r == '-', r == '_':
			b.WriteRune(r)
		case r == ' ' || r == '.' || r == '/':
			b.WriteByte('-')
		}
	}
	id := strings.Trim(b.String(), "-")
	if id == "" {
		id = "policy"
	}
	if v.Code != "" && v.Code != v.Rule {
		var c strings.Builder
		for _, r := range strings.ToLower(v.Code) {
			switch {
			case r >= 'a' && r <= 'z', r >= '0' && r <= '9', r == '-', r == '_':
				c.WriteRune(r)
			case r == ' ' || r == '.' || r == '/':
				c.WriteByte('-')
			}
		}
		extra := strings.Trim(c.String(), "-")
		if extra != "" && len(id)+len(extra) < 120 {
			id = id + "." + extra
		}
	}
	return "LK-GATE-" + id
}

func gateFingerprint(v Violation) string {
	sum := sha256.Sum256([]byte(strings.Join([]string{v.Rule, v.Code, v.File, itoa(v.Line), v.Message}, "|")))
	return hex.EncodeToString(sum[:12])
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	neg := n < 0
	if neg {
		n = -n
	}
	var buf [20]byte
	i := len(buf)
	for n > 0 {
		i--
		buf[i] = byte('0' + n%10)
		n /= 10
	}
	if neg {
		i--
		buf[i] = '-'
	}
	return string(buf[i:])
}

// SARIF renders a guardrail evaluation as SARIF 2.1.0. Each violation is a
// result; the rule ID combines the policy rule and violation code. Policy
// violations that point at no file are reported on a synthetic repository-wide
// artifact location so consumers can still display them.
func SARIF(result Result) map[string]any {
	type ruleInfo struct {
		id       string
		name     string
		severity string
	}
	rulesByID := map[string]ruleInfo{}
	results := make([]map[string]any, 0, len(result.Violations))
	for _, v := range result.Violations {
		rid := gateRuleID(v)
		if _, exists := rulesByID[rid]; !exists {
			rulesByID[rid] = ruleInfo{id: rid, name: strings.TrimSpace(v.Rule + " / " + v.Code), severity: v.Severity}
		}
		line := v.Line
		if line < 1 {
			line = 1
		}
		endLine := v.EndLine
		if endLine < line {
			endLine = line
		}
		uri := strings.TrimSpace(v.File)
		if uri == "" {
			uri = "."
		}
		results = append(results, map[string]any{
			"ruleId":  rid,
			"level":   gateLevel(v.Severity),
			"message": map[string]any{"text": v.Code + ": " + v.Message},
			"locations": []map[string]any{{
				"physicalLocation": map[string]any{
					"artifactLocation": map[string]any{"uri": uri},
					"region":           map[string]any{"startLine": line, "endLine": endLine},
				},
			}},
			"partialFingerprints": map[string]any{"leknowdeGuardrail/v1": gateFingerprint(v)},
			"properties": map[string]any{
				"code":     v.Code,
				"severity": v.Severity,
				"rule":     v.Rule,
			},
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
			"id":                   r.id,
			"name":                 r.name,
			"shortDescription":     map[string]any{"text": r.name},
			"defaultConfiguration": map[string]any{"level": gateLevel(r.severity)},
			"properties":           map[string]any{"tags": []string{"guardrail", "fitness-policy"}},
		})
	}
	generated := result.GeneratedAt
	props := map[string]any{
		"verdict":          result.Verdict,
		"passed":           result.Passed,
		"health_score":     result.Health.Score,
		"health_grade":     result.Health.Grade,
		"restricted_to":    "indexed snapshot in LeKnowde; not a formal proof of defects",
		"limitations":      result.Limitations,
		"counts":           result.Counts,
		"generated_at":     generated,
		"policy_gate_only": true,
	}
	return map[string]any{
		"$schema": "https://json.schemastore.org/sarif-2.1.0.json",
		"version": "2.1.0",
		"runs": []map[string]any{{
			"tool": map[string]any{
				"driver": map[string]any{
					"name":            "LeKnowde Guardrail Gate",
					"version":         "1.0.0",
					"semanticVersion": "1.0.0",
					"informationUri":  "https://github.com/Allen73737/Leknowde",
					"rules":           rules,
				},
			},
			"results": results,
			"invocations": []map[string]any{{
				"executionSuccessful": result.Passed,
				"exitCode":            exitCode(result.Passed),
				"endTimeUtc":          generated,
			}},
			"properties": props,
		}},
	}
}

func exitCode(passed bool) int {
	if passed {
		return 0
	}
	return 1
}

// CIJSON renders the JSON CI envelope for a guardrail evaluation or stored run.
func CIJSON(meta ExportMeta, result Result) map[string]any {
	items := make([]map[string]any, 0, len(result.Violations))
	for _, v := range result.Violations {
		items = append(items, map[string]any{
			"code":     v.Code,
			"severity": v.Severity,
			"rule":     v.Rule,
			"message":  v.Message,
			"file":     v.File,
			"line":     v.Line,
			"end_line": v.EndLine,
		})
	}
	generated := meta.GeneratedAt
	if generated == "" {
		generated = result.GeneratedAt
	}
	branch := meta.Branch
	if branch == "" {
		branch = result.Branch
	}
	repoName := meta.RepositoryFullName
	if repoName == "" {
		repoName = result.Repository.FullName
	}
	return map[string]any{
		"schema":         "leknowde.guardrail-run.v1",
		"generated_at":   generated,
		"repository":     repoName,
		"repository_id":  meta.RepositoryID,
		"branch":         branch,
		"commit_sha":     meta.CommitSHA,
		"policy_id":      meta.PolicyID,
		"policy_name":    meta.PolicyName,
		"run_id":         meta.RunID,
		"source":         meta.Source,
		"verdict":        result.Verdict,
		"passed":         result.Passed,
		"health":         map[string]any{"score": result.Health.Score, "grade": result.Health.Grade},
		"counts":         result.Counts,
		"policy":         result.Policy,
		"violations":     items,
		"limitations":    result.Limitations,
		"generated_from": "deterministic check.Evaluate over the indexed snapshot",
	}
}
