package analysis

import (
	"fmt"
	"sort"
	"strings"
)

// Explanation is the deterministic, structured description of one indexed
// file (and optionally one symbol inside it). Every sentence is derived from
// stored facts: the file record, extracted symbols, resolved graph edges and
// static findings. Nothing here is generated prose, and the payload says so.
type Explanation struct {
	Mode       string             `json:"mode"`
	Notice     string             `json:"notice"`
	File       ExplanationFile    `json:"file"`
	Symbol     *ExplainSymbol     `json:"symbol,omitempty"`
	Summary    []string           `json:"summary"`
	Structure  []ExplainSymbol    `json:"structure"`
	Imports    []ExplainEdge      `json:"imports"`
	Dependents []ExplainEdge      `json:"dependents"`
	References []ExplainCall      `json:"references"`
	Findings   []ExplainFinding   `json:"findings"`
	Metrics    ExplanationMetrics `json:"metrics"`
	Risks      []ExplainRisk      `json:"risks"`
	Evidence   []ExplainEvidence  `json:"evidence"`
	Limits     []string           `json:"limits"`
}

type ExplanationFile struct {
	Path       string `json:"path"`
	Language   string `json:"language"`
	LineCount  int    `json:"line_count"`
	Size       int    `json:"size"`
	IsBinary   bool   `json:"is_binary"`
	ContentSHA string `json:"content_sha"`
}

type ExplainSymbol struct {
	ID            string `json:"id,omitempty"`
	Kind          string `json:"kind"`
	Name          string `json:"name"`
	QualifiedName string `json:"qualified_name"`
	Signature     string `json:"signature"`
	StartLine     int    `json:"start_line"`
	EndLine       int    `json:"end_line"`
	Exported      bool   `json:"exported"`
	DocComment    string `json:"doc_comment"`
}

type ExplainEdge struct {
	Path       string  `json:"path"`
	Relation   string  `json:"relation"`
	Line       int     `json:"line"`
	Direction  string  `json:"direction"`
	Confidence float64 `json:"confidence,omitempty"`
}

type ExplainCall struct {
	Direction    string  `json:"direction"`
	FromLabel    string  `json:"from_label"`
	ToLabel      string  `json:"to_label"`
	FromFilePath string  `json:"from_file_path"`
	ToFilePath   string  `json:"to_file_path"`
	Line         int     `json:"line"`
	Confidence   float64 `json:"confidence"`
}

type ExplainFinding struct {
	ID          string `json:"id"`
	Kind        string `json:"kind"`
	Severity    string `json:"severity"`
	Title       string `json:"title"`
	Description string `json:"description"`
	StartLine   int    `json:"start_line"`
	EndLine     int    `json:"end_line"`
	Evidence    string `json:"evidence"`
}

type ExplainRisk struct {
	Label    string `json:"label"`
	Severity string `json:"severity"`
	Detail   string `json:"detail"`
}

type ExplainEvidence struct {
	Path      string `json:"path"`
	StartLine int    `json:"start_line"`
	EndLine   int    `json:"end_line"`
	Reason    string `json:"reason"`
}

type ExplanationMetrics struct {
	Lines           int    `json:"lines"`
	Symbols         int    `json:"symbols"`
	ExportedSymbols int    `json:"exported_symbols"`
	Imports         int    `json:"imports"`
	Dependents      int    `json:"dependents"`
	CallsOut        int    `json:"calls_out"`
	CallsIn         int    `json:"calls_in"`
	Findings        int    `json:"findings"`
	Language        string `json:"language"`
}

type ExplainInput struct {
	Path       string
	Language   string
	Lines      int
	Size       int
	Binary     bool
	ContentSHA string
	Symbols    []ExplainSymbol
	Imports    []ExplainEdge
	Dependents []ExplainEdge
	Calls      []ExplainCall
	Findings   []ExplainFinding
	Selected   *ExplainSymbol
}

const deterministicNotice = "Deterministic explanation assembled from indexed source. No language model is used; every statement below comes from the file record, extracted symbols, graph edges or static findings."

// ExplainFile builds the structured explanation served by the code explainer.
func ExplainFile(in ExplainInput) Explanation {
	// Empty lists must serialize as [] rather than null: the web client maps
	// over these fields directly and a null breaks the render.
	symbols := append([]ExplainSymbol{}, in.Symbols...)
	sort.SliceStable(symbols, func(i, j int) bool {
		if symbols[i].StartLine != symbols[j].StartLine {
			return symbols[i].StartLine < symbols[j].StartLine
		}
		return symbols[i].Name < symbols[j].Name
	})

	imports := append([]ExplainEdge{}, in.Imports...)
	dependents := append([]ExplainEdge{}, in.Dependents...)
	sortEdges(imports)
	sortEdges(dependents)

	calls := append([]ExplainCall{}, in.Calls...)
	sort.SliceStable(calls, func(i, j int) bool { return calls[i].Line < calls[j].Line })

	findings := append([]ExplainFinding{}, in.Findings...)
	sort.SliceStable(findings, func(i, j int) bool {
		si, sj := severityRank(findings[i].Severity), severityRank(findings[j].Severity)
		if si != sj {
			return si < sj
		}
		return findings[i].StartLine < findings[j].StartLine
	})

	exported := 0
	for _, s := range symbols {
		if s.Exported {
			exported++
		}
	}
	callsOut, callsIn := 0, 0
	for _, c := range calls {
		switch c.Direction {
		case "outgoing":
			callsOut++
		case "incoming":
			callsIn++
		}
	}

	language := strings.TrimSpace(in.Language)
	if language == "" {
		language = "plain-text"
	}

	exp := Explanation{
		Mode:   "deterministic",
		Notice: deterministicNotice,
		File: ExplanationFile{
			Path: in.Path, Language: language, LineCount: in.Lines, Size: in.Size,
			IsBinary: in.Binary, ContentSHA: in.ContentSHA,
		},
		Symbol:     in.Selected,
		Structure:  symbols,
		Imports:    imports,
		Dependents: dependents,
		References: calls,
		Findings:   findings,
		Metrics: ExplanationMetrics{
			Lines: in.Lines, Symbols: len(symbols), ExportedSymbols: exported,
			Imports: len(imports), Dependents: len(dependents),
			CallsOut: callsOut, CallsIn: callsIn, Findings: len(findings), Language: language,
		},
		Limits: []string{
			"Structural reading of indexed facts; no code is executed and no runtime behaviour is observed.",
			"Import and call edges are parser heuristics; dynamic dispatch, reflection and re-exports may be missed.",
			"Static findings are patterns that deserve review, not confirmed defects.",
			"Line numbers refer to the indexed branch, not necessarily the working copy on disk.",
			"A generated narrative requires a configured AI provider; the structured explanation above does not.",
		},
	}

	// Summary: each sentence restates a counted fact.
	exp.Summary = append(exp.Summary, fmt.Sprintf(
		"%s is a %s file with %s indexed %s and %d extracted %s, %d of them exported.",
		in.Path, language, count(in.Lines), pluralWord(in.Lines, "line", "lines"),
		len(symbols), pluralWord(len(symbols), "symbol", "symbols"), exported,
	))
	if len(imports) > 0 || len(dependents) > 0 {
		exp.Summary = append(exp.Summary, fmt.Sprintf(
			"It imports %d indexed %s and is imported by %d.",
			len(imports), pluralWord(len(imports), "file", "files"), len(dependents),
		))
	} else {
		exp.Summary = append(exp.Summary, "No indexed file imports this file, and it imports no indexed files, so its relationships are outside the indexed workspace.")
	}
	if callsOut+callsIn > 0 {
		exp.Summary = append(exp.Summary, fmt.Sprintf(
			"The graph records %d %s out of this file's symbols and %d %s into them.",
			callsOut, pluralWord(callsOut, "call", "calls"), callsIn, pluralWord(callsIn, "call", "calls"),
		))
	}

	if in.Selected != nil {
		s := *in.Selected
		visibility := "internal to the file"
		if s.Exported {
			visibility = "exported"
		}
		exp.Summary = append(exp.Summary, fmt.Sprintf(
			"%s %s spans lines %d–%d and is %s.",
			capitalise(s.Kind), s.QualifiedName, s.StartLine, s.EndLine, visibility,
		))
		if strings.TrimSpace(s.Signature) != "" {
			exp.Summary = append(exp.Summary, fmt.Sprintf("Its signature is %s.", oneLine(s.Signature)))
		}
		if doc := cleanDoc(s.DocComment); doc != "" {
			exp.Summary = append(exp.Summary, "Its source doc comment reads: "+truncate(doc, 240))
		}
	} else if doc := firstDoc(symbols); doc != "" {
		exp.Summary = append(exp.Summary, "The source documents its symbols as: "+doc)
	}

	if len(findings) > 0 {
		exp.Summary = append(exp.Summary, fmt.Sprintf(
			"%d static %s reference this file; the highest severity is %s.",
			len(findings), pluralWord(len(findings), "finding", "findings"), findings[0].Severity,
		))
	} else {
		exp.Summary = append(exp.Summary, "No static findings reference this file in the current analysis.")
	}

	exp.Risks = buildRisks(in, findings, callsIn, exported, symbols)
	exp.Evidence = buildEvidence(in, exp, findings)
	return exp
}

func buildRisks(in ExplainInput, findings []ExplainFinding, callsIn, exported int, symbols []ExplainSymbol) []ExplainRisk {
	risks := []ExplainRisk{}
	for _, f := range findings {
		rank := severityRank(f.Severity)
		if rank > 2 {
			continue
		}
		risks = append(risks, ExplainRisk{
			Label:    f.Title,
			Severity: normaliseSeverity(f.Severity),
			Detail:   fmt.Sprintf("%s finding at lines %d–%d. %s", f.Kind, f.StartLine, f.EndLine, oneLine(f.Description)),
		})
		if len(risks) >= 4 {
			break
		}
	}
	tested := false
	for _, edge := range in.Dependents {
		if strings.EqualFold(edge.Relation, "TESTS") {
			tested = true
			break
		}
	}
	if !tested && !in.Binary {
		risks = append(risks, ExplainRisk{
			Label:    "No indexed test imports this file",
			Severity: "medium",
			Detail:   "Test coverage is inferred from import relationships only. A test outside the indexed workspace or a dynamic harness would not appear here.",
		})
	}
	if exported > 0 && callsIn == 0 {
		risks = append(risks, ExplainRisk{
			Label:    "Exported symbols have no indexed callers",
			Severity: "low",
			Detail:   "Consumers may be external, dynamically resolved, or the call graph may be incomplete. Treat this as a lead, not proof of dead code.",
		})
	}
	if len(in.Imports) > 12 {
		risks = append(risks, ExplainRisk{
			Label:    "High fan-out",
			Severity: "low",
			Detail:   fmt.Sprintf("This file imports %d indexed files, which increases the number of modules affected by a change.", len(in.Imports)),
		})
	}
	if in.Binary {
		risks = append(risks, ExplainRisk{
			Label:    "Binary file",
			Severity: "info",
			Detail:   "No source text was parsed, so the explanation is limited to file metadata and graph edges.",
		})
	} else if len(symbols) == 0 {
		risks = append(risks, ExplainRisk{
			Label:    "No symbols extracted",
			Severity: "info",
			Detail:   "The parser found no functions, types or classes. The file may be data, configuration or a syntax the parser does not support.",
		})
	}
	return risks
}

func buildEvidence(in ExplainInput, exp Explanation, findings []ExplainFinding) []ExplainEvidence {
	out := []ExplainEvidence{{
		Path: in.Path, StartLine: 1, EndLine: maxInt(1, minInt(in.Lines, 40)),
		Reason: "Source file header",
	}}
	if in.Selected != nil {
		out = append(out, ExplainEvidence{
			Path: in.Path, StartLine: in.Selected.StartLine, EndLine: in.Selected.EndLine,
			Reason: "Selected " + in.Selected.Kind + " " + in.Selected.QualifiedName,
		})
	}
	for _, f := range findings {
		if len(out) >= 12 {
			break
		}
		out = append(out, ExplainEvidence{
			Path: in.Path, StartLine: f.StartLine, EndLine: f.EndLine,
			Reason: "Static finding: " + f.Title,
		})
	}
	return out
}

func sortEdges(edges []ExplainEdge) {
	sort.SliceStable(edges, func(i, j int) bool {
		if edges[i].Path != edges[j].Path {
			return edges[i].Path < edges[j].Path
		}
		return edges[i].Line < edges[j].Line
	})
}

func firstDoc(symbols []ExplainSymbol) string {
	for _, s := range symbols {
		if s.Exported {
			if doc := cleanDoc(s.DocComment); doc != "" {
				return truncate(doc, 240)
			}
		}
	}
	for _, s := range symbols {
		if doc := cleanDoc(s.DocComment); doc != "" {
			return truncate(doc, 240)
		}
	}
	return ""
}

func cleanDoc(doc string) string {
	lines := strings.Split(doc, "\n")
	cleaned := make([]string, 0, len(lines))
	for _, line := range lines {
		line = strings.TrimSpace(line)
		line = strings.TrimPrefix(line, "//")
		line = strings.TrimPrefix(line, "/*")
		line = strings.TrimSuffix(line, "*/")
		line = strings.TrimSpace(strings.TrimPrefix(line, "*"))
		line = strings.TrimSpace(strings.TrimPrefix(line, "#"))
		if line != "" {
			cleaned = append(cleaned, line)
		}
	}
	return strings.TrimSpace(strings.Join(cleaned, " "))
}

func oneLine(value string) string {
	return strings.Join(strings.Fields(value), " ")
}

func truncate(value string, limit int) string {
	if len(value) <= limit {
		return value
	}
	return strings.TrimSpace(value[:limit-1]) + "…"
}

func capitalise(value string) string {
	if value == "" {
		return value
	}
	return strings.ToUpper(value[:1]) + value[1:]
}

func count(value int) string { return fmt.Sprintf("%d", value) }

func pluralWord(n int, singular, plural string) string {
	if n == 1 || plural == "" {
		return singular
	}
	return plural
}

func severityRank(severity string) int {
	switch strings.ToLower(strings.TrimSpace(severity)) {
	case "critical":
		return 0
	case "high":
		return 1
	case "medium":
		return 2
	case "low":
		return 3
	default:
		return 4
	}
}

func normaliseSeverity(severity string) string {
	switch severityRank(severity) {
	case 0:
		return "critical"
	case 1:
		return "high"
	case 2:
		return "medium"
	case 3:
		return "low"
	default:
		return "info"
	}
}
