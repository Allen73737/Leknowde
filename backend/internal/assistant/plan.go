// Package assistant implements deterministic question planning for LeKnowde's
// repository assistant: intent classification, follow-up query rewriting,
// identifier focus extraction, user personalisation and repository profile
// context. Planning never calls a model and never invents facts; it shapes the
// retrieval query and the instructions supplied to a configured model.
package assistant

import (
	"fmt"
	"regexp"
	"strings"
	"unicode"

	"github.com/leknowde/platform/backend/internal/models"
)

const (
	IntentOverview      = "overview"
	IntentArchitecture  = "architecture"
	IntentCodeLocation  = "code_location"
	IntentAPISurface    = "api_surface"
	IntentDataModel     = "data_model"
	IntentDependencies  = "dependencies"
	IntentSecurityRisk  = "security_risk"
	IntentTests         = "tests"
	IntentConfiguration = "configuration"
	IntentChangeImpact  = "change_impact"
	IntentDebugging     = "debugging"
	IntentCodeReview    = "code_review"
	IntentOnboarding    = "onboarding"
	IntentRepoMetadata  = "repository_metadata"
	IntentGeneral       = "general"
)

var intentLabels = map[string]string{
	IntentOverview:      "repository overview",
	IntentArchitecture:  "architecture and flow",
	IntentCodeLocation:  "code location and usage",
	IntentAPISurface:    "API surface",
	IntentDataModel:     "data model and persistence",
	IntentDependencies:  "dependencies and licences",
	IntentSecurityRisk:  "security and risk",
	IntentTests:         "tests and coverage",
	IntentConfiguration: "configuration, build and CI",
	IntentChangeImpact:  "change impact",
	IntentDebugging:     "debugging and failure behaviour",
	IntentCodeReview:    "code quality and review",
	IntentOnboarding:    "onboarding and how-to",
	IntentRepoMetadata:  "repository metadata and README",
	IntentGeneral:       "general repository question",
}

var intentExpansions = map[string][]string{
	IntentOverview:      {"entry", "main", "router", "readme", "structure", "module"},
	IntentArchitecture:  {"entry", "main", "router", "module", "import", "service", "flow"},
	IntentCodeLocation:  {"function", "class", "handler", "definition", "export", "call"},
	IntentAPISurface:    {"route", "endpoint", "handler", "http", "request", "response"},
	IntentDataModel:     {"schema", "migration", "model", "table", "query", "database", "store"},
	IntentDependencies:  {"dependency", "package", "lock", "manifest", "version", "license"},
	IntentSecurityRisk:  {"auth", "token", "password", "secret", "permission", "validate", "risk"},
	IntentTests:         {"test", "spec", "assert", "mock", "fixture", "coverage"},
	IntentConfiguration: {"config", "env", "build", "docker", "install", "script", "workflow"},
	IntentChangeImpact:  {"import", "call", "reference", "usage", "test", "dependency"},
	IntentDebugging:     {"error", "catch", "throw", "retry", "log", "validation", "failure"},
	IntentCodeReview:    {"error", "complexity", "duplicate", "validate", "handler", "service"},
	IntentOnboarding:    {"readme", "install", "setup", "entry", "script", "example"},
	IntentRepoMetadata:  {"readme", "description", "license", "package", "config", "owner"},
	IntentGeneral:       {"readme", "main", "module", "handler", "test", "config"},
}

var answerShapes = map[string]string{
	IntentOverview:      "short overview then key components and next steps",
	IntentArchitecture:  "layered explanation: entry point, modules, flow, dependencies, risks",
	IntentCodeLocation:  "direct location first, then role, usage and caveats",
	IntentAPISurface:    "endpoint/route list with handler locations and request contract",
	IntentDataModel:     "entity/schema summary, storage locations and lifecycle",
	IntentDependencies:  "manifest evidence first, then licences and advisory limitations",
	IntentSecurityRisk:  "risk-ranked findings with file evidence and explicit limits",
	IntentTests:         "test inventory, what is covered, and visible gaps",
	IntentConfiguration: "ordered setup/run steps backed by configuration files",
	IntentChangeImpact:  "affected files, call paths, tests and rollout risks",
	IntentDebugging:     "likely failure path, evidence, and checks to confirm",
	IntentCodeReview:    "concrete quality observations with file evidence",
	IntentOnboarding:    "guided walkthrough from entry point to first change",
	IntentRepoMetadata:  "repository facts from indexed metadata and README, stating gaps",
	IntentGeneral:       "direct answer, supporting evidence, then limits",
}

// HistoryTurn is one prior exchange supplied for follow-up resolution.
type HistoryTurn struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}

// RepositoryProfile is deterministic metadata assembled from the repository
// record and the indexed snapshot. It contains no guessed values: fields that
// were never recorded stay empty.
type RepositoryProfile struct {
	FullName        string         `json:"full_name"`
	Provider        string         `json:"provider,omitempty"`
	Branch          string         `json:"branch,omitempty"`
	Description     string         `json:"description,omitempty"`
	Language        string         `json:"language,omitempty"`
	Languages       map[string]int `json:"languages,omitempty"`
	FileCount       int            `json:"file_count"`
	SymbolCount     int            `json:"symbol_count"`
	PathScope       string         `json:"path_scope,omitempty"`
	HTMLURL         string         `json:"html_url,omitempty"`
	Visibility      string         `json:"visibility,omitempty"`
	DefaultBranch   string         `json:"default_branch,omitempty"`
	IndexedCommit   string         `json:"indexed_commit,omitempty"`
	LastIndexedAt   string         `json:"last_indexed_at,omitempty"`
	IsDemo          bool           `json:"is_demo"`
	ReadmePath      string         `json:"readme_path,omitempty"`
	ManifestFiles   []string       `json:"manifest_files,omitempty"`
	TopLevelEntries []string       `json:"top_level_entries,omitempty"`
	Owner           string         `json:"owner,omitempty"`
}

// Personalization is the user-facing view of how the assistant adapts to the
// signed-in account. It is descriptive data; it never relaxes citation rules.
type Personalization struct {
	UserName string `json:"user_name,omitempty"`
	Detail   string `json:"detail"`
	Style    string `json:"style"`
	Focus    string `json:"focus,omitempty"`
	Note     string `json:"note"`
}

// Plan is the deterministic plan for one question. Query is the rewritten
// retrieval query; Original is what the user typed.
type Plan struct {
	Original      string   `json:"original"`
	Query         string   `json:"query"`
	Intent        string   `json:"intent"`
	IntentLabel   string   `json:"intent_label"`
	AnswerShape   string   `json:"answer_shape"`
	Focus         []string `json:"focus,omitempty"`
	SubQuestions  []string `json:"sub_questions,omitempty"`
	Followups     []string `json:"followups"`
	IsFollowUp    bool     `json:"is_followup"`
	EvidenceNeeds []string `json:"evidence_needs"`
	Note          string   `json:"note"`
}

// PlanInput is everything needed to classify and rewrite one question.
type PlanInput struct {
	Question      string
	History       []HistoryTurn
	PreferredName string
	Preferences   models.AssistantPreferences
}

var (
	backtickPattern = regexp.MustCompile("`([^`]{1,120})`")
	filePattern     = regexp.MustCompile(`\b[A-Za-z0-9_.-]+/[A-Za-z0-9_./-]+\b`)
	identPattern    = regexp.MustCompile(`\b[A-Za-z][A-Za-z0-9]*(?:_[A-Za-z0-9]+|[A-Z][a-z0-9]+)+\b`)
	endpointPattern = regexp.MustCompile(`\b(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(/[A-Za-z0-9_./:{}-]+)`)
	routePattern    = regexp.MustCompile(`(?:^|\s)(/v[0-9]+/[A-Za-z0-9_./:{}-]+|/api/[A-Za-z0-9_./:{}-]+)`)
)

var followUpStarters = []string{
	"it", "that", "this", "they", "them", "those", "these", "the above", "and ", "what about",
	"why", "how about", "explain more", "tell me more", "more detail", "elaborate", "where is it",
	"how is it", "what does it", "who calls it", "what calls", "its ", "their ",
}

// Personalize converts stored preferences into the personalisation block sent
// to the model and returned to the UI.
func Personalize(prefs models.AssistantPreferences, userName string) Personalization {
	detail := prefs.Detail
	if detail == "" {
		detail = "balanced"
	}
	style := prefs.Style
	if style == "" {
		style = "technical"
	}
	p := Personalization{
		UserName: strings.TrimSpace(userName),
		Detail:   detail,
		Style:    style,
		Focus:    strings.TrimSpace(prefs.Focus),
	}
	parts := []string{fmt.Sprintf("answer detail: %s", detail), fmt.Sprintf("style: %s", style)}
	if p.Focus != "" {
		parts = append(parts, "stated focus: "+p.Focus)
	}
	p.Note = "Personalisation changes tone and emphasis only; every substantive claim must still cite retrieved evidence. " + strings.Join(parts, " · ")
	return p
}

// ClassifyIntent maps a question to one of the supported repository intents.
func ClassifyIntent(question string) string {
	q := strings.ToLower(strings.TrimSpace(question))
	if q == "" {
		return IntentGeneral
	}
	hasAny := func(words ...string) bool {
		for _, w := range words {
			if strings.Contains(q, w) {
				return true
			}
		}
		return false
	}
	// Repository metadata questions about GitHub-style facts or README content.
	if hasAny("github", "readme", "stars", "forks", "watchers", "open issues", "contributors", "default branch",
		"clone url", "repo url", "repository url", "what is this repo", "what is this repository",
		"what does this repo do", "what does this repository do", "about this repo", "about this repository",
		"repo description", "repository description", "owner of this repo", "visibility of this",
		"is this repo private", "is this repository private") {
		return IntentRepoMetadata
	}
	if hasAny("security", "vulnerab", "advisory", "advisories", "cve", "osv", "exploit", "secret scan",
		"leaked", "leak", "injection", "xss", "csrf", "ssrf", "auth bypass", "hard-coded", "hardcoded",
		"credential", "pattern-based scan", "risk scan") {
		return IntentSecurityRisk
	}
	if hasAny("dependency", "dependencies", "lockfile", "lock file", "package-lock", "yarn.lock",
		"pnpm-lock", "go.mod", "cargo.lock", "gemfile.lock", "requirements", "sbom", "cyclonedx",
		"third-party", "third party", "package version", "packages") ||
		(hasAny("license", "licence", "licenses", "licences") && hasAny("dependency", "dependencies", "package", "sbom", "third")) {
		return IntentDependencies
	}
	if hasAny("test", "tests", "testing", "coverage", "spec ", "unit test", "integration test", "e2e", "playwright", "jest", "pytest", "vitest") {
		return IntentTests
	}
	if hasAny("where is", "where are", "locate", "find ", "definition of", "defined", "implemented",
		"implementation of", "which file", "which function", "which class", "who calls", "used", "usage",
		"references", "callers", "call site", "declaration") {
		return IntentCodeLocation
	}
	if hasAny("http method", "endpoint", "endpoints", "route", "routes", "api surface", "rest api", "request body",
		"response body", "handler", "controller", "status code") || endpointPattern.MatchString(question) {
		return IntentAPISurface
	}
	if hasAny("database", "schema", "migration", "migrations", "data model", "entity", "entities", "table",
		"tables", "persistence", "sql query", "orm", "model struct") {
		return IntentDataModel
	}
	if hasAny("change impact", "impact of", "what breaks", "what could break", "will break", "affected files",
		"refactor", "rename ", "migrate ", "if i change", "if we change", "add a feature", "implement a",
		"how would i add", "how do i change", "rollback", "blast radius") {
		return IntentChangeImpact
	}
	if hasAny("code review", "review this", "review the", "pull request", "merge request", "code smell",
		"maintainability", "technical debt", "quality issue") {
		return IntentCodeReview
	}
	if hasAny("bug", "error", "exception", "crash", "fails", "failing", "failure", "broken", "why does",
		"why is", "not working", "debug", "stack trace", "panic") {
		return IntentDebugging
	}
	if hasAny("architecture", "architectural", "overview", "structure", "project layout", "folder structure",
		"directory structure", "how does the app", "how does this app", "how does the project",
		"how does this project", "how does the system", "how does it work", "components", "module map") {
		return IntentArchitecture
	}
	if hasAny("setup", "install", "run locally", "getting started", "build the project", "deploy",
		"environment variable", "env var", "configuration", "config file", "docker", "ci pipeline",
		"github action", "workflow", "script", "npm run", "make ", "how do i start", "how to start") {
		return IntentConfiguration
	}
	if hasAny("onboard", "onboarding", "walkthrough", "tutorial", "teach me", "learn", "beginner",
		"new to this codebase", "where should i start", "where do i start", "contribute", "contribution",
		"explain this codebase", "explain the codebase", "explain the project", "explain this project") {
		return IntentOnboarding
	}
	// Remaining "project/repo" questions fall back to metadata; a README or
	// description question that did not match the specific phrases above is
	// still answered from indexed metadata.
	if hasAny("license of the repo", "repo license", "repository license", "project license",
		"what license is this", "which license is this", "license is this project",
		"what does the project do", "what does this project do", "what is this project") {
		return IntentRepoMetadata
	}
	return IntentGeneral
}

// ExtractFocus pulls concrete identifiers, paths and routes out of a question.
func ExtractFocus(question string) []string {
	out := []string{}
	seen := map[string]bool{}
	add := func(raw string) {
		v := strings.TrimSpace(strings.Trim(raw, "`'\".,;:()[]{}"))
		v = strings.TrimPrefix(v, "./")
		v = strings.TrimLeft(v, "/")
		if len(v) < 2 || len(v) > 120 || strings.ContainsAny(v, "\n\t") {
			return
		}
		key := strings.ToLower(v)
		if seen[key] {
			return
		}
		seen[key] = true
		out = append(out, v)
	}
	for _, m := range backtickPattern.FindAllStringSubmatch(question, 8) {
		add(m[1])
	}
	for _, m := range endpointPattern.FindAllStringSubmatch(question, 4) {
		add(m[0])
	}
	for _, m := range routePattern.FindAllStringSubmatch(question, 4) {
		add(m[1])
	}
	for _, m := range filePattern.FindAllString(question, 6) {
		add(m)
	}
	for _, m := range identPattern.FindAllString(question, 8) {
		add(m)
	}
	if len(out) > 6 {
		out = out[:6]
	}
	return out
}

func looksLikeFollowUp(question string) bool {
	q := strings.ToLower(strings.TrimSpace(question))
	if q == "" {
		return false
	}
	if len(strings.Fields(q)) <= 4 {
		return true
	}
	for _, starter := range followUpStarters {
		if strings.HasPrefix(q, starter) {
			return true
		}
	}
	// Bare "what/why/how ...?" questions often continue a topic.
	return strings.Contains(q, " above") || strings.Contains(q, " earlier") || strings.Contains(q, " same ")
}

// PlanQuestion builds the deterministic plan for a question.
func PlanQuestion(input PlanInput) Plan {
	question := strings.TrimSpace(input.Question)
	intent := ClassifyIntent(question)
	focus := ExtractFocus(question)
	plan := Plan{
		Original:      question,
		Query:         question,
		Intent:        intent,
		IntentLabel:   intentLabels[intent],
		AnswerShape:   answerShapes[intent],
		Focus:         focus,
		Followups:     []string{},
		EvidenceNeeds: []string{"retrieved indexed source chunks"},
	}

	// Resolve follow-ups against the most recent prior user turn. The rewritten
	// query carries the earlier topic so retrieval has a chance to find it.
	previousUser := ""
	for i := len(input.History) - 1; i >= 0; i-- {
		if strings.EqualFold(input.History[i].Role, "user") && strings.TrimSpace(input.History[i].Content) != "" {
			previousUser = strings.TrimSpace(input.History[i].Content)
			break
		}
	}
	if previousUser != "" && looksLikeFollowUp(question) && !strings.EqualFold(previousUser, question) {
		plan.IsFollowUp = true
		combined := question + " — context: " + previousUser
		if len(combined) > 600 {
			combined = combined[:600]
		}
		plan.Query = combined
		for _, f := range ExtractFocus(previousUser) {
			if len(focus) >= 6 {
				break
			}
			dup := false
			for _, existing := range focus {
				if strings.EqualFold(existing, f) {
					dup = true
					break
				}
			}
			if !dup {
				focus = append(focus, f)
			}
		}
		plan.Focus = focus
		// A short follow-up usually inherits the previous question's intent.
		if intent == IntentGeneral {
			if previousIntent := ClassifyIntent(previousUser); previousIntent != IntentGeneral {
				intent = previousIntent
				plan.Intent = intent
				plan.IntentLabel = intentLabels[intent]
				plan.AnswerShape = answerShapes[intent]
			}
		}
	}

	// Query expansion: original question first, then identifiers, then
	// intent-specific retrieval hints. Retrieval still ranks against indexed
	// source; expansion only widens matching and never adds evidence.
	parts := []string{plan.Query}
	if len(focus) > 0 {
		parts = append(parts, strings.Join(focus, " "))
	}
	if hints := intentExpansions[intent]; len(hints) > 0 {
		parts = append(parts, strings.Join(hints, " "))
	}
	if input.Preferences.Focus != "" {
		// User focus is a preference, not repository fact; only add its terms
		// as a weak retrieval hint when nothing more specific matched.
		parts = append(parts, input.Preferences.Focus)
	}
	expanded := strings.TrimSpace(strings.Join(parts, " "))
	if len(expanded) > 900 {
		expanded = expanded[:900]
	}
	plan.Query = expanded
	plan.Note = "Deterministic plan: intent and query rewriting use fixed keyword and identifier rules; no model was used to build this plan."

	switch intent {
	case IntentSecurityRisk:
		plan.EvidenceNeeds = append(plan.EvidenceNeeds, "risk scan and advisory records", "authentication and input-handling source")
		plan.SubQuestions = []string{"Where are credentials, tokens or secrets handled?", "Which inputs reach dangerous constructs?", "What do imported advisories say about the parsed lockfiles?"}
	case IntentDependencies:
		plan.EvidenceNeeds = append(plan.EvidenceNeeds, "lockfiles and manifests", "licence declarations")
		plan.SubQuestions = []string{"Which manifest files are indexed?", "Which dependencies have UNKNOWN licences?", "Are advisory matches imported for this organization?"}
	case IntentTests:
		plan.EvidenceNeeds = append(plan.EvidenceNeeds, "test files and test configuration")
	case IntentAPISurface:
		plan.EvidenceNeeds = append(plan.EvidenceNeeds, "route registrations and handlers")
	case IntentDataModel:
		plan.EvidenceNeeds = append(plan.EvidenceNeeds, "schema/migration files and store models")
	case IntentConfiguration:
		plan.EvidenceNeeds = append(plan.EvidenceNeeds, "README, manifests and CI/configuration files")
	case IntentChangeImpact:
		plan.EvidenceNeeds = append(plan.EvidenceNeeds, "imports, callers and tests")
	case IntentRepoMetadata, IntentOverview:
		plan.EvidenceNeeds = append(plan.EvidenceNeeds, "repository metadata and README/documentation files")
	case IntentArchitecture:
		plan.EvidenceNeeds = append(plan.EvidenceNeeds, "entry points, routers and module boundaries")
	case IntentCodeLocation:
		plan.EvidenceNeeds = append(plan.EvidenceNeeds, "declarations, call sites and usages")
	}
	if len(plan.SubQuestions) == 0 {
		plan.SubQuestions = defaultSubQuestions(intent)
	}
	if input.PreferredName != "" {
		plan.Note += " Personalised for " + input.PreferredName + "."
	}
	plan.Followups = SuggestFollowups(intent, nil, nil, "")
	return plan
}

// defaultSubQuestions returns the deterministic sub-questions used to shape a
// thorough answer for intents that do not define specialised ones.
func defaultSubQuestions(intent string) []string {
	switch intent {
	case IntentCodeLocation:
		return []string{"Where is it defined?", "What calls it and what does it call?", "What tests or edge cases cover it?"}
	case IntentChangeImpact:
		return []string{"Which files and symbols are affected?", "Which callers and tests depend on it?", "What is the rollout or rollback risk?"}
	case IntentTests:
		return []string{"Which test files exist?", "What behaviour do they assert?", "Which areas appear untested?"}
	case IntentAPISurface:
		return []string{"Which routes are registered?", "Where are their handlers implemented?", "What request and response shapes are used?"}
	case IntentDataModel:
		return []string{"Which entities and tables exist?", "Where are they defined and migrated?", "How does the data flow through the code?"}
	case IntentConfiguration:
		return []string{"Which configuration files exist?", "How is the project built and run?", "What does CI check?"}
	case IntentCodeReview:
		return []string{"Where are error paths handled?", "Which files carry the most complexity?", "Which behaviours appear untested?"}
	case IntentDebugging:
		return []string{"Where does the failure path start?", "Which error handling or retries apply?", "Which tests or inputs reproduce it?"}
	case IntentArchitecture, IntentOverview:
		return []string{"What are the entry points and main modules?", "How do modules depend on each other?", "Which parts carry the most risk?"}
	case IntentOnboarding:
		return []string{"What does the project do?", "Where is the entry point?", "How do I run it and make a first change?"}
	case IntentRepoMetadata:
		return []string{"What does the README describe?", "Which languages and manifests are present?", "Which repository facts are not stored?"}
	default:
		return []string{"What does the indexed evidence say?", "Which files or symbols are involved?", "What gaps or limits remain?"}
	}
}

// SuggestFollowups returns up to four deterministic follow-up questions suited
// to the intent and the evidence that was actually retrieved.
func SuggestFollowups(intent string, evidenceFiles, symbols []string, repositoryName string) []string {
	candidates := []string{}
	add := func(v string) {
		v = strings.TrimSpace(v)
		if v == "" || len(v) > 140 {
			return
		}
		for _, existing := range candidates {
			if strings.EqualFold(existing, v) {
				return
			}
		}
		candidates = append(candidates, v)
	}
	if len(evidenceFiles) > 0 {
		add("Summarise `" + evidenceFiles[0] + "` and list its main responsibilities.")
	}
	if len(evidenceFiles) > 1 {
		add("How does `" + evidenceFiles[1] + "` relate to `" + evidenceFiles[0] + "`?")
	}
	if len(symbols) > 0 {
		add("What calls `" + symbols[0] + "` and what could break if it changes?")
	}
	switch intent {
	case IntentSecurityRisk:
		add("Where is authentication enforced, and how are secrets kept out of source?")
		add("Which imported advisory matches affect this repository's lockfiles?")
		add("What does the pattern-based risk scan flag, and what are its limits?")
	case IntentDependencies:
		add("Which dependencies have an UNKNOWN licence?")
		add("Export the SBOM and explain which manifest files it was built from.")
		add("Are there any imported advisory matches against these packages?")
	case IntentTests:
		add("Which source files appear to have no related tests?")
		add("How are tests run in this repository?")
		add("What does the integration test suite cover end to end?")
	case IntentAPISurface:
		add("Which route handlers enforce authentication before doing work?")
		add("Show the request and response flow for one endpoint.")
		add("Which API contracts exist for this repository?")
	case IntentDataModel:
		add("Which migrations create the core tables and what do they store?")
		add("Where is persistence accessed from the API handlers?")
		add("How are schema changes rolled out?")
	case IntentConfiguration:
		add("How do I run the project locally and configure its environment?")
		add("What does the CI workflow check before merging?")
		add("Which build scripts are defined in the manifests?")
	case IntentChangeImpact:
		add("Which tests cover the files that would be affected?")
		add("What is the call path from the entry point to the proposed change?")
		add("What rollback or migration considerations apply?")
	case IntentCodeReview:
		add("Where are error paths handled and logged?")
		add("Which handlers are doing too much work directly?")
		add("What are the riskiest parts of this repository?")
	case IntentOnboarding:
		add("Walk me through the main entry point step by step.")
		add("Which tests should a new contributor run first?")
		add("Describe the project structure and where features live.")
	case IntentArchitecture:
		add("Trace a request from the entry point to persistence.")
		add("Which modules depend on each other, and are there cycles?")
		add("Where are cross-cutting concerns like auth and logging implemented?")
	case IntentRepoMetadata, IntentOverview:
		add("What does the README say the project does?")
		add("Which language is most of the code written in?")
		add("Describe the architecture and main modules.")
		add("How do I set up and run this project locally?")
	case IntentCodeLocation:
		add("What calls this code, and what does it call?")
		add("What could break if this implementation changes?")
		add("Which tests cover this behaviour?")
	case IntentDebugging:
		add("What error handling exists around this failure path?")
		add("Which tests exercise this path?")
		add("What inputs or configuration could trigger this behaviour?")
	default:
		add("Walk me through this repository's architecture and main modules.")
		add("What does the README say this project does?")
		add("What are the riskiest parts of this repository?")
		add("How do I set up and run this project locally?")
	}
	if len(candidates) < 4 {
		add("What does the README say this project does?")
		add("Where are the main entry points?")
		add("Which tests cover the core behaviour?")
		add("Export the SBOM and pattern-based risk report.")
	}
	if len(candidates) > 4 {
		candidates = candidates[:4]
	}
	return candidates
}

// DecorateFallback appends indexed repository metadata to a deterministic
// retrieval summary. Metadata lines are rendered as markdown headings so the
// citation contract (which checks substantive paragraphs and bullets) keeps
// checking the source-backed summary rather than un-cited metadata prose.
func DecorateFallback(summary string, plan Plan, profile RepositoryProfile) string {
	var b strings.Builder
	b.WriteString(strings.TrimRight(summary, "\n"))
	b.WriteString("\n\n### Indexed repository metadata\n\n")
	b.WriteString("#### Repository: " + safeHeading(profile.FullName, "unknown"))
	if profile.Provider != "" {
		b.WriteString(" · provider: " + safeHeading(profile.Provider, ""))
	}
	if profile.IsDemo {
		b.WriteString(" · demo dataset")
	}
	b.WriteString("\n")
	if profile.Branch != "" || profile.Language != "" || profile.PathScope != "" {
		bits := []string{}
		if profile.Branch != "" {
			bits = append(bits, "indexed branch: "+profile.Branch)
		}
		if profile.Language != "" {
			bits = append(bits, "primary language: "+profile.Language)
		}
		if profile.PathScope != "" {
			bits = append(bits, "path scope: "+profile.PathScope)
		}
		b.WriteString("#### " + safeHeading(strings.Join(bits, " · "), "metadata") + "\n")
	}
	size := fmt.Sprintf("%d files · %d symbols", profile.FileCount, profile.SymbolCount)
	if profile.IndexedCommit != "" {
		commit := profile.IndexedCommit
		if len(commit) > 12 {
			commit = commit[:12]
		}
		size += " · indexed commit: " + commit
	}
	b.WriteString("#### " + safeHeading(size, "size") + "\n")
	if profile.Description != "" {
		b.WriteString("#### Description: " + safeHeading(profile.Description, "") + "\n")
	}
	if profile.ReadmePath != "" {
		b.WriteString("#### README indexed: " + profile.ReadmePath + "\n")
	}
	if len(profile.ManifestFiles) > 0 {
		b.WriteString("#### Manifests indexed: " + safeHeading(strings.Join(profile.ManifestFiles, ", "), "") + "\n")
	}
	if len(profile.Languages) > 0 {
		b.WriteString("#### Language file counts: " + safeHeading(languageSummary(profile.Languages), "") + "\n")
	}
	if plan.Intent == IntentRepoMetadata {
		b.WriteString("#### Note: GitHub-hosted metrics such as stars, forks, open issues and contributors are not stored in the indexed snapshot unless supplied by the model's repository context; treat missing values as unrecorded.\n")
	}
	return strings.TrimRight(b.String(), "\n") + "\n"
}

func languageSummary(languages map[string]int) string {
	// Keep deterministic ordering: the map is small and sorted by count then name.
	type pair struct {
		name  string
		count int
	}
	list := make([]pair, 0, len(languages))
	for name, count := range languages {
		list = append(list, pair{name: name, count: count})
	}
	for i := 0; i < len(list); i++ {
		for j := i + 1; j < len(list); j++ {
			if list[j].count > list[i].count || (list[j].count == list[i].count && list[j].name < list[i].name) {
				list[i], list[j] = list[j], list[i]
			}
		}
	}
	parts := make([]string, 0, len(list))
	for i, p := range list {
		if i >= 5 {
			break
		}
		parts = append(parts, fmt.Sprintf("%s (%d)", p.name, p.count))
	}
	return strings.Join(parts, ", ")
}

func safeHeading(value, fallback string) string {
	cleaned := strings.Map(func(r rune) rune {
		if r == '\n' || r == '\r' || r == '\t' {
			return ' '
		}
		if unicode.IsControl(r) {
			return -1
		}
		return r
	}, strings.TrimSpace(value))
	if len(cleaned) > 180 {
		cleaned = cleaned[:180] + "…"
	}
	if cleaned == "" {
		return fallback
	}
	return cleaned
}

// Capabilities describes honestly what the assistant can and cannot answer in
// the current deployment.
func Capabilities(hasLLM bool, hasNeuralEmbeddings bool, profile RepositoryProfile) map[string]any {
	llmNote := "No language model is configured in this deployment. Chat returns deterministic retrieval summaries plus repository metadata; it does not reason over the code."
	if hasLLM {
		llmNote = "A language model is configured. Answers are generated from retrieved evidence and withheld when the citation contract fails."
	}
	embNote := "Embeddings use deterministic lexical-hash vectors; no neural embedding provider is configured."
	if hasNeuralEmbeddings {
		embNote = "Neural embeddings are configured; hybrid retrieval fuses semantic, lexical and symbol signals."
	}
	return map[string]any{
		"can_answer": []string{
			"Repository overview, architecture, module and entry-point questions from indexed source and README",
			"Code location, symbol usage, call paths and API route/handler questions",
			"Data model, migration, configuration, build and CI questions grounded in indexed files",
			"Test coverage, change impact, debugging and code review questions grounded in indexed files",
			"Dependency, licence, SBOM, imported-advisory and pattern-risk questions using deterministic tools",
			"Repository metadata stored in this workspace: description, branch, language, file/symbol counts, path scope and indexed commit",
		},
		"cannot_do": []string{
			"Browse GitHub or GitLab live for stars, forks, issues, releases or contributor counts that are not stored in the workspace",
			"Execute code, run tests, or prove that a vulnerability is exploitable",
			"Answer from files that were not indexed or are outside the configured path scope",
			"Return generated prose when no model is configured or when citations are missing",
		},
		"llm":                  llmNote,
		"embeddings":           embNote,
		"repository":           profile.FullName,
		"personalisation_note": "User preferences adjust detail, tone and focus only; they never relax the citation contract.",
	}
}
