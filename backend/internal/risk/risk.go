// Package risk implements LeKnowde's deterministic, pattern-based risk scanner.
// It looks for credential-shaped strings and dangerous constructs using fixed
// regular expressions and an entropy check, and converts imported advisory
// matches into findings. It is explicitly a pattern scan, not full SAST, and it
// never stores the matched secret literal in a finding.
package risk

import (
	"encoding/json"
	"fmt"
	"math"
	"regexp"
	"sort"
	"strings"

	"github.com/leknowde/platform/backend/internal/models"
	"github.com/leknowde/platform/backend/internal/store"
	"github.com/leknowde/platform/backend/internal/supplychain"
)

type secretRule struct {
	id       string
	pattern  *regexp.Regexp
	severity string
	title    string
	desc     string
}

var secretRules = []secretRule{
	{
		id: "private-key", severity: "critical", title: "Private key block in source",
		desc:    "A PEM-style private key block is present in repository text. Treat the key as compromised if it was real, move it to a secret store and rotate it.",
		pattern: regexp.MustCompile(`-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----`),
	},
	{
		id: "aws-access-key", severity: "high", title: "AWS access key identifier pattern",
		desc:    "Text matches the AWS access key ID format (AKIA...). Confirm whether this is a live credential and rotate it.",
		pattern: regexp.MustCompile(`\bAKIA[0-9A-Z]{16}\b`),
	},
	{
		id: "github-token", severity: "high", title: "GitHub token pattern",
		desc:    "Text matches a GitHub personal access or app token prefix (ghp_/gho_/ghu_/ghs_/ghr_). Revoke and rotate if real.",
		pattern: regexp.MustCompile(`\bgh[pousr]_[A-Za-z0-9]{36}\b`),
	},
	{
		id: "slack-token", severity: "high", title: "Slack token pattern",
		desc:    "Text matches a Slack token prefix (xox...). Revoke and rotate if real.",
		pattern: regexp.MustCompile(`\bxox[baprs]-[A-Za-z0-9-]{10,}\b`),
	},
	{
		id: "google-api-key", severity: "high", title: "Google API key pattern",
		desc:    "Text matches the Google API key format (AIza...). Restrict or rotate the key if real.",
		pattern: regexp.MustCompile(`\bAIza[0-9A-Za-z\-_]{35}\b`),
	},
}

var genericSecret = regexp.MustCompile(`(?i)\b(api[_-]?key|secret|password|passwd|access[_-]?token|auth[_-]?token|private[_-]?key)\b\s*[:=]\s*["']([^"'\s]{12,})["']`)

var placeholderMarkers = []string{
	"example", "changeme", "change_me", "your_", "your-", "${", "{{", "<", "xxxx", "dummy",
	"placeholder", "process.env", "os.environ", "getenv", "replace", "redacted", "test",
}

type dangerRule struct {
	id       string
	pattern  *regexp.Regexp
	severity string
	title    string
	desc     string
}

var dangerRules = []dangerRule{
	{
		id: "eval", severity: "medium", title: "Dynamic code evaluation",
		desc:    "eval() executes strings as code. Confirm the argument can never be influenced by untrusted input.",
		pattern: regexp.MustCompile(`\beval\s*\(`),
	},
	{
		id: "new-function", severity: "medium", title: "Runtime function construction",
		desc:    "new Function() compiles a string into code. Confirm inputs are trusted and static.",
		pattern: regexp.MustCompile(`\bnew\s+Function\s*\(`),
	},
	{
		id: "shell-exec", severity: "medium", title: "Shell command execution",
		desc:    "A process or shell execution API is called. Verify arguments are not built from user input.",
		pattern: regexp.MustCompile(`\b(?:os\.system|subprocess\.(?:run|call|Popen|check_output)|child_process\.(?:exec|execSync|spawn|spawnSync))\s*\(`),
	},
	{
		id: "shell-true", severity: "high", title: "Shell execution enabled",
		desc:    "shell=True passes a command string through the system shell. Prefer an argument list and avoid untrusted input.",
		pattern: regexp.MustCompile(`\bshell\s*=\s*True\b`),
	},
	{
		id: "tls-skip-verify", severity: "high", title: "TLS certificate verification disabled",
		desc:    "TLS certificate verification is explicitly disabled. This exposes traffic to interception; enable verification or scope the exception tightly.",
		pattern: regexp.MustCompile(`(?i)(InsecureSkipVerify\s*:\s*true|verify\s*=\s*False|rejectUnauthorized\s*:\s*false)`),
	},
	{
		id: "dangerous-html", severity: "medium", title: "Raw HTML injection point",
		desc:    "dangerouslySetInnerHTML bypasses React escaping. Confirm the markup is sanitised.",
		pattern: regexp.MustCompile(`dangerouslySetInnerHTML`),
	},
	{
		id: "innerhtml", severity: "medium", title: "DOM HTML assignment",
		desc:    "Assigning to innerHTML or calling document.write with untrusted data enables cross-site scripting.",
		pattern: regexp.MustCompile(`(\.innerHTML\s*=|document\.write\s*\()`),
	},
	{
		id: "unsafe-deserialize", severity: "medium", title: "Potentially unsafe deserialisation",
		desc:    "pickle.loads and yaml.load can execute arbitrary objects when fed untrusted data. Prefer safe loaders or signed payloads.",
		pattern: regexp.MustCompile(`\b(?:pickle\.loads|yaml\.load)\s*\(`),
	},
}

// ScanFiles applies the pattern scanner to each text file. Duplicate findings
// at the same path/line/pattern are collapsed and each matched secret is
// redacted before it ever reaches storage.
func ScanFiles(files []store.TextFile) []models.Finding {
	findings := []models.Finding{}
	for _, f := range files {
		if skipFile(f) {
			continue
		}
		lines := strings.Split(f.Content, "\n")
		seen := map[string]bool{}
		add := func(kind, severity, title, desc, pattern string, line int, extra map[string]any) {
			key := fmt.Sprintf("%s|%s|%d", kind, pattern, line)
			if seen[key] {
				return
			}
			seen[key] = true
			evidence := map[string]any{"pattern": pattern, "method": "pattern-scan", "confidence": confidenceFor(severity)}
			for k, v := range extra {
				evidence[k] = v
			}
			raw, _ := json.Marshal(evidence)
			findings = append(findings, models.Finding{
				Kind: kind, Severity: severity, Title: title, Description: desc,
				FilePath: f.Path, StartLine: line, EndLine: line, Status: "open", Evidence: string(raw),
			})
		}
		for _, rule := range secretRules {
			for _, loc := range rule.pattern.FindAllStringIndex(f.Content, 8) {
				line := lineAt(f.Content, loc[0])
				add("risk_secret", rule.severity, rule.title, rule.desc, rule.id, line, map[string]any{
					"redacted": true, "match_length": loc[1] - loc[0],
				})
			}
		}
		for _, m := range genericSecret.FindAllStringSubmatchIndex(f.Content, 12) {
			if len(m) < 6 {
				continue
			}
			key := strings.ToLower(f.Content[m[2]:m[3]])
			literal := f.Content[m[4]:m[5]]
			if isPlaceholder(literal) {
				continue
			}
			entropy := shannonEntropy(literal)
			if entropy < 2.8 {
				continue
			}
			line := lineAt(f.Content, m[0])
			add("risk_secret", "high", "Possible hard-coded credential",
				"A quoted literal assigned to a credential-like name has high character entropy. Move secrets into environment configuration and rotate the value if it was real. The literal is not stored in this finding.",
				"credential-assignment", line, map[string]any{
					"redacted": true, "key": key, "entropy": math.Round(entropy*100) / 100, "literal_length": len(literal),
				})
		}
		for _, rule := range dangerRules {
			for _, loc := range rule.pattern.FindAllStringIndex(f.Content, 5) {
				line := lineAt(f.Content, loc[0])
				excerpt := lines[line-1]
				if len(excerpt) > 140 {
					excerpt = excerpt[:140] + "…"
				}
				add("risk_dangerous_construct", rule.severity, rule.title, rule.desc, rule.id, line, map[string]any{
					"excerpt": strings.TrimSpace(excerpt),
				})
			}
		}
		if len(findings) > 400 {
			break
		}
	}
	sort.SliceStable(findings, func(i, j int) bool {
		if findings[i].Severity != findings[j].Severity {
			return severityRank(findings[i].Severity) > severityRank(findings[j].Severity)
		}
		if findings[i].FilePath != findings[j].FilePath {
			return findings[i].FilePath < findings[j].FilePath
		}
		return findings[i].StartLine < findings[j].StartLine
	})
	if len(findings) > 300 {
		findings = findings[:300]
	}
	return findings
}

func skipFile(f store.TextFile) bool {
	lower := strings.ToLower(f.Path)
	if strings.Contains(lower, "node_modules/") || strings.Contains(lower, "vendor/") || strings.HasPrefix(lower, "dist/") {
		return true
	}
	if len(f.Content) > 900_000 {
		return true
	}
	return false
}

func confidenceFor(severity string) float64 {
	switch severity {
	case "critical":
		return 0.8
	case "high":
		return 0.7
	case "medium":
		return 0.55
	default:
		return 0.4
	}
}

func severityRank(s string) int {
	switch s {
	case "critical":
		return 4
	case "high":
		return 3
	case "medium":
		return 2
	case "low":
		return 1
	default:
		return 0
	}
}

func lineAt(content string, offset int) int {
	if offset < 0 {
		return 1
	}
	if offset > len(content) {
		offset = len(content)
	}
	return strings.Count(content[:offset], "\n") + 1
}

func isPlaceholder(literal string) bool {
	lower := strings.ToLower(literal)
	for _, marker := range placeholderMarkers {
		if strings.Contains(lower, marker) {
			return true
		}
	}
	// Repeated single character (e.g. "aaaaaaaaaaaa") is not a credential.
	if len(literal) >= 4 && strings.Count(literal, literal[:1]) == len(literal) {
		return true
	}
	return false
}

func shannonEntropy(s string) float64 {
	if s == "" {
		return 0
	}
	freq := map[rune]int{}
	total := 0
	for _, r := range s {
		freq[r]++
		total++
	}
	entropy := 0.0
	for _, count := range freq {
		p := float64(count) / float64(total)
		entropy -= p * math.Log2(p)
	}
	return entropy
}

// AdvisoryFindings converts imported-advisory matches into deterministic
// findings. The description always names the advisory record and its import
// date so it is never mistaken for a live vulnerability feed.
func AdvisoryFindings(matches []supplychain.AdvisoryMatch) []models.Finding {
	out := []models.Finding{}
	for _, m := range matches {
		adv := m.Advisory
		dep := m.Dependency
		fixed := strings.TrimSpace(adv.FixedVersion)
		desc := fmt.Sprintf("Imported advisory record %s matches %s@%s (ecosystem %s, declared in %s). Summary: %s Imported %s via %s.",
			adv.AdvisoryID, dep.Name, dep.Version, dep.Ecosystem, dep.SourceFile, firstNonEmpty(adv.Summary, "no summary supplied."), adv.ImportedAt, firstNonEmpty(adv.Source, "osv-import"))
		if fixed != "" {
			desc += " Fixed version listed: " + fixed + "."
		}
		desc += " This is a match against operator-imported advisory data, not a live registry query."
		raw, _ := json.Marshal(map[string]any{
			"advisory_id": adv.AdvisoryID, "ecosystem": adv.Ecosystem, "package": dep.Name,
			"version": dep.Version, "affected_versions": adv.AffectedVersions, "fixed_version": fixed,
			"source": firstNonEmpty(adv.Source, "osv-import"), "imported_at": adv.ImportedAt,
			"method": "imported-advisory-match",
		})
		out = append(out, models.Finding{
			Kind: "vulnerable_dependency", Severity: adv.Severity,
			Title:       fmt.Sprintf("Advisory %s: %s@%s", adv.AdvisoryID, dep.Name, dep.Version),
			Description: desc, FilePath: dep.SourceFile, StartLine: 1, EndLine: 1,
			Status: "open", Evidence: string(raw),
		})
	}
	return out
}

func firstNonEmpty(values ...string) string {
	for _, v := range values {
		if strings.TrimSpace(v) != "" {
			return v
		}
	}
	return ""
}
