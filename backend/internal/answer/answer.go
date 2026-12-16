// Package answer enforces LeKnowde's answer-quality contract: a generated
// answer is acceptable only when it cites retrieved files or symbols, and
// otherwise the response must be labelled insufficient evidence. It also hosts
// the deterministic question/evaluation suite used to catch retrieval
// regressions.
package answer

import (
	"context"
	"fmt"
	"sort"
	"strings"

	"github.com/leknowde/platform/backend/internal/models"
	"github.com/leknowde/platform/backend/internal/retrieval"
	"github.com/leknowde/platform/backend/internal/store"
)

type Citation struct {
	FilePath  string `json:"file_path"`
	StartLine int    `json:"start_line"`
	EndLine   int    `json:"end_line"`
	Symbol    string `json:"symbol,omitempty"`
	Kind      string `json:"kind,omitempty"`
}

// Contract is the machine-readable result of validating an answer against the
// evidence that was supplied to the model.
type Contract struct {
	Passed           bool       `json:"passed"`
	Grounded         bool       `json:"grounded"`
	Confidence       string     `json:"confidence"`
	Citations        []Citation `json:"citations"`
	CitedFiles       []string   `json:"cited_files"`
	ClaimUnits       int        `json:"claim_units"`
	UncitedClaims    int        `json:"uncited_claims"`
	RequiredCitation bool       `json:"required_citation"`
	Rule             string     `json:"rule"`
	Notice           string     `json:"notice,omitempty"`
}

// Validate applies the answer-quality contract. Every substantive paragraph or
// bullet must mention at least one retrieved file path or attached symbol;
// otherwise the contract fails and the answer is marked insufficient evidence
// rather than presented as grounded.
func Validate(answerText string, evidence []models.Evidence, reportedConfidence string, reportedGrounded bool) Contract {
	res := Contract{
		Citations: []Citation{}, CitedFiles: []string{}, RequiredCitation: true,
		Rule: "every substantive claim paragraph or bullet must cite a retrieved file path or symbol",
	}
	if len(evidence) == 0 {
		res.Confidence = "insufficient"
		res.Notice = "Insufficient evidence: retrieval returned no indexed source matching this question."
		return res
	}
	// Index evidence by path and symbol so a mention becomes a citation.
	byPath := map[string][]models.Evidence{}
	symbols := []string{}
	for _, e := range evidence {
		byPath[e.FilePath] = append(byPath[e.FilePath], e)
		if e.Symbol != "" && !contains(symbols, e.Symbol) {
			symbols = append(symbols, e.Symbol)
		}
	}
	answeredLower := strings.ToLower(answerText)
	seen := map[string]bool{}
	for path, list := range byPath {
		if strings.Contains(answeredLower, strings.ToLower(path)) {
			seen[path] = true
			for _, e := range list {
				res.Citations = append(res.Citations, Citation{
					FilePath: e.FilePath, StartLine: e.StartLine, EndLine: e.EndLine,
					Symbol: e.Symbol, Kind: e.Kind,
				})
				if !contains(res.CitedFiles, e.FilePath) {
					res.CitedFiles = append(res.CitedFiles, e.FilePath)
				}
				break
			}
		}
	}
	sort.Slice(res.Citations, func(i, j int) bool {
		if res.Citations[i].FilePath != res.Citations[j].FilePath {
			return res.Citations[i].FilePath < res.Citations[j].FilePath
		}
		return res.Citations[i].StartLine < res.Citations[j].StartLine
	})
	sort.Strings(res.CitedFiles)

	units := claimUnits(answerText)
	res.ClaimUnits = len(units)
	for _, unit := range units {
		if unitCitations(unit, seen, symbols) {
			continue
		}
		res.UncitedClaims++
	}
	res.Grounded = reportedGrounded && res.UncitedClaims == 0 && len(res.Citations) > 0
	confidence := strings.ToLower(strings.TrimSpace(reportedConfidence))
	if confidence == "" {
		confidence = "medium"
	}
	switch {
	case len(res.Citations) == 0:
		res.Passed = false
		res.Grounded = false
		res.Confidence = "insufficient"
		res.Notice = "Insufficient evidence: the generated answer did not cite any retrieved file, so it is withheld by the answer-quality contract."
	case res.UncitedClaims > 0:
		res.Passed = false
		res.Grounded = false
		res.Confidence = "insufficient"
		res.Notice = fmt.Sprintf("Insufficient evidence: %d of %d claim units did not cite a retrieved file or symbol, so the generated answer is withheld by the answer-quality contract.", res.UncitedClaims, res.ClaimUnits)
	default:
		res.Passed = true
		res.Confidence = confidence
	}
	return res
}

func unitCitations(unit string, cited map[string]bool, symbols []string) bool {
	lower := strings.ToLower(unit)
	for path := range cited {
		if strings.Contains(lower, strings.ToLower(path)) {
			return true
		}
	}
	for _, sym := range symbols {
		if len(sym) >= 3 && strings.Contains(lower, strings.ToLower(sym)) {
			return true
		}
	}
	return false
}

// claimUnits splits markdown prose into substantive paragraphs and bullets,
// ignoring headings, blank lines, code fences and very short lead-ins.
func claimUnits(text string) []string {
	lines := strings.Split(strings.ReplaceAll(text, "\r\n", "\n"), "\n")
	units := []string{}
	var paragraph []string
	flush := func() {
		if len(paragraph) > 0 {
			candidate := strings.TrimSpace(strings.Join(paragraph, " "))
			paragraph = paragraph[:0]
			if len(candidate) >= 25 && !strings.HasPrefix(candidate, "#") {
				units = append(units, candidate)
			}
		}
	}
	inFence := false
	for _, line := range lines {
		trimmed := strings.TrimSpace(line)
		if strings.HasPrefix(trimmed, "```") {
			inFence = !inFence
			continue
		}
		if inFence {
			continue
		}
		if trimmed == "" {
			flush()
			continue
		}
		if strings.HasPrefix(trimmed, "#") {
			flush()
			continue
		}
		if isBullet(trimmed) {
			flush()
			candidate := strings.TrimSpace(strings.TrimLeft(trimmed, "-*+ "))
			if len(candidate) >= 25 {
				units = append(units, candidate)
			}
			continue
		}
		paragraph = append(paragraph, trimmed)
	}
	flush()
	return units
}

func isBullet(line string) bool {
	if strings.HasPrefix(line, "- ") || strings.HasPrefix(line, "* ") || strings.HasPrefix(line, "+ ") {
		return true
	}
	i := 0
	for i < len(line) && line[i] >= '0' && line[i] <= '9' {
		i++
	}
	return i > 0 && i+1 < len(line) && (line[i] == '.' || line[i] == ')') && line[i+1] == ' '
}

func contains(list []string, v string) bool {
	for _, item := range list {
		if item == v {
			return true
		}
	}
	return false
}

// DeterministicSummary renders retrieved evidence as markdown with an explicit
// path and line range for every bullet. It is used when no model is configured
// and as the safe replacement when a generated answer fails the contract.
func DeterministicSummary(question string, res retrieval.Result) string {
	var b strings.Builder
	b.WriteString("## Deterministic retrieval summary\n\n")
	if len(res.Evidence) == 0 {
		b.WriteString("Insufficient evidence: no indexed chunk matched this question. Try naming a symbol, file, module or contract, or re-index the branch if it changed recently.")
		return b.String()
	}
	files := map[string]bool{}
	for _, e := range res.Evidence {
		files[e.FilePath] = true
	}
	firstPath := res.Evidence[0].FilePath
	fmt.Fprintf(&b, "Matched **%d source chunk(s)** across **%d file(s)** using %s. This summary is assembled directly from indexed source rather than generated prose; citation coverage begins with `%s`.\n\n", len(res.Evidence), len(files), res.Strategy, firstPath)
	b.WriteString("**Strongest matches**\n\n")
	limit := len(res.Evidence)
	if limit > 6 {
		limit = 6
	}
	for i := 0; i < limit; i++ {
		e := res.Evidence[i]
		symbol := ""
		if e.Symbol != "" {
			symbol = " (`" + e.Symbol + "`)"
		}
		fmt.Fprintf(&b, "%d. `%s` lines %d-%d%s — %s\n", i+1, e.FilePath, e.StartLine, e.EndLine, symbol, e.Reason)
	}
	if len(res.Symbols) > 0 {
		b.WriteString("\n**Symbols in scope**\n\n")
		symLimit := len(res.Symbols)
		if symLimit > 8 {
			symLimit = 8
		}
		for i := 0; i < symLimit; i++ {
			sy := res.Symbols[i]
			fmt.Fprintf(&b, "- `%s` (%s) in `%s` line %d\n", sy.Name, sy.Kind, sy.FilePath, sy.StartLine)
		}
	}
	fmt.Fprintf(&b, "\nOpen the evidence panel to read the exact lines for `%s`. A reasoned answer requires a configured model.", firstPath)
	return b.String()
}

// ---------------------------------------------------------------------------
// Deterministic evaluation suite
// ---------------------------------------------------------------------------

type EvalCase struct {
	ID             string `json:"id"`
	Question       string `json:"question"`
	ExpectedFile   string `json:"expected_file"`
	ExpectedSymbol string `json:"expected_symbol,omitempty"`
}

type EvalResult struct {
	ID                string   `json:"id"`
	Question          string   `json:"question"`
	ExpectedFile      string   `json:"expected_file"`
	ExpectedSymbol    string   `json:"expected_symbol,omitempty"`
	Passed            bool     `json:"passed"`
	ContractPassed    bool     `json:"contract_passed"`
	ExpectedFileFound bool     `json:"expected_file_found"`
	EvidenceFiles     []string `json:"evidence_files"`
	CitedFiles        []string `json:"cited_files"`
	CandidateChunks   int      `json:"candidate_chunks"`
	Strategy          string   `json:"strategy"`
	Failure           string   `json:"failure,omitempty"`
}

type EvalReport struct {
	Method string       `json:"method"`
	Cases  []EvalResult `json:"cases"`
	Passed int          `json:"passed"`
	Failed int          `json:"failed"`
	Notes  []string     `json:"notes"`
}

// BuildSuite derives a small, deterministic evaluation set from indexed
// exported symbols (falling back to files when no symbols exist). It is stable
// for a given snapshot, so a CI run or the API endpoint compares like records.
func BuildSuite(ctx context.Context, st *store.Store, repoID, branch string, limit int) ([]EvalCase, error) {
	if limit <= 0 || limit > 12 {
		limit = 6
	}
	rows, err := st.DB.QueryContext(ctx, `SELECT c.name, f.path FROM code_symbols c
		JOIN repository_files f ON f.id = c.file_id
		WHERE c.repository_id = ? AND f.branch = ? AND c.exported = 1
		  AND c.kind IN ('function','class','component','method')
		  AND LENGTH(c.name) >= 3
		ORDER BY f.path ASC, c.start_line ASC LIMIT 60`, repoID, branch)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	suite := []EvalCase{}
	seenFile := map[string]bool{}
	for rows.Next() {
		var name, filePath string
		if err := rows.Scan(&name, &filePath); err != nil {
			return nil, err
		}
		if seenFile[filePath] {
			continue
		}
		seenFile[filePath] = true
		suite = append(suite, EvalCase{
			ID:             fmt.Sprintf("symbol-%d", len(suite)+1),
			Question:       fmt.Sprintf("How is %s implemented in %s?", name, filePath),
			ExpectedFile:   filePath,
			ExpectedSymbol: name,
		})
		if len(suite) >= limit {
			break
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if len(suite) == 0 {
		files, ferr := st.ListFilePaths(ctx, repoID, branch)
		if ferr != nil {
			return nil, ferr
		}
		for _, f := range files {
			if f.IsBinary || f.Path == "" {
				continue
			}
			suite = append(suite, EvalCase{
				ID:           fmt.Sprintf("file-%d", len(suite)+1),
				Question:     fmt.Sprintf("What does %s contain?", f.Path),
				ExpectedFile: f.Path,
			})
			if len(suite) >= limit {
				break
			}
		}
	}
	return suite, nil
}

// SearchFunc is the retrieval entry point used by the evaluator; tests inject a
// stub and the API passes retrieval.SearchWithOptions.
type SearchFunc func(question string) (retrieval.Result, error)

// RunEvaluation executes the fixed suite and checks that the deterministic
// answer's citations include the expected file and that the answer contract
// passes. It never calls a language model.
func RunEvaluation(suite []EvalCase, search SearchFunc) EvalReport {
	report := EvalReport{
		Method: "deterministic retrieval + citation contract (no language model)",
		Cases:  []EvalResult{},
		Notes: []string{
			"The suite is fixed for a repository snapshot; expected files are derived from indexed exported symbols or files.",
			"Passing means retrieval surfaced the expected file and the citation contract held, not that prose is correct.",
		},
	}
	for _, c := range suite {
		result := EvalResult{
			ID: c.ID, Question: c.Question, ExpectedFile: c.ExpectedFile, ExpectedSymbol: c.ExpectedSymbol,
			EvidenceFiles: []string{}, CitedFiles: []string{},
		}
		res, err := search(c.Question)
		if err != nil {
			result.Failure = "search failed: " + err.Error()
			report.Cases = append(report.Cases, result)
			report.Failed++
			continue
		}
		for _, e := range res.Evidence {
			if !contains(result.EvidenceFiles, e.FilePath) {
				result.EvidenceFiles = append(result.EvidenceFiles, e.FilePath)
			}
		}
		result.CandidateChunks = res.Candidates
		result.Strategy = res.Strategy
		result.ExpectedFileFound = contains(result.EvidenceFiles, c.ExpectedFile)
		summary := DeterministicSummary(c.Question, res)
		contract := Validate(summary, res.Evidence, "medium", true)
		result.ContractPassed = contract.Passed
		result.CitedFiles = contract.CitedFiles
		result.Passed = result.ExpectedFileFound && contract.Passed && (c.ExpectedSymbol == "" || strings.Contains(summary, c.ExpectedSymbol))
		if !result.Passed {
			switch {
			case !result.ContractPassed:
				result.Failure = "citation contract failed: " + contract.Notice
			case !result.ExpectedFileFound:
				result.Failure = "expected file was not in retrieved evidence"
			default:
				result.Failure = "expected symbol did not appear in the deterministic summary"
			}
		}
		report.Cases = append(report.Cases, result)
		if result.Passed {
			report.Passed++
		} else {
			report.Failed++
		}
	}
	return report
}
