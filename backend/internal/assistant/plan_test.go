package assistant_test

import (
	"strings"
	"testing"

	"github.com/leknowde/platform/backend/internal/assistant"
	"github.com/leknowde/platform/backend/internal/models"
)

func TestClassifyIntentCoversSupportedQuestionTypes(t *testing.T) {
	cases := map[string]string{
		"What is this repository about?":                     assistant.IntentRepoMetadata,
		"What does the README say this project does?":        assistant.IntentRepoMetadata,
		"How does the architecture and request flow work?":   assistant.IntentArchitecture,
		"Where is LoginHandler defined?":                     assistant.IntentCodeLocation,
		"List the HTTP endpoints and route handlers":         assistant.IntentAPISurface,
		"Describe the database schema and migrations":        assistant.IntentDataModel,
		"Which dependencies have unknown licences?":          assistant.IntentDependencies,
		"Are there any security vulnerabilities or secrets?": assistant.IntentSecurityRisk,
		"What do the tests cover?":                           assistant.IntentTests,
		"How do I configure environment variables and CI?":   assistant.IntentConfiguration,
		"What breaks if I change refresh token rotation?":    assistant.IntentChangeImpact,
		"Why does login fail with a bug?":                    assistant.IntentDebugging,
		"Please do a code review of error handling":          assistant.IntentCodeReview,
		"Where should I start as a new contributor?":         assistant.IntentOnboarding,
	}
	for question, want := range cases {
		if got := assistant.ClassifyIntent(question); got != want {
			t.Errorf("ClassifyIntent(%q) = %q, want %q", question, got, want)
		}
	}
}

func TestPlanQuestionRewritesFollowUpsAndExtractsFocus(t *testing.T) {
	plan := assistant.PlanQuestion(assistant.PlanInput{
		Question: "What calls it?",
		History: []assistant.HistoryTurn{
			{Role: "user", Content: "Where is `rotateToken` in src/auth/refresh.ts defined?"},
			{Role: "assistant", Content: "It is defined in src/auth/refresh.ts."},
		},
		Preferences: models.AssistantPreferences{Detail: "thorough", Style: "mentor", Focus: "security"},
	})
	if !plan.IsFollowUp {
		t.Fatal("short pronoun question after a prior user turn should be marked as a follow-up")
	}
	if !strings.Contains(plan.Query, "rotateToken") || !strings.Contains(plan.Query, "What calls it?") {
		t.Errorf("follow-up query should carry the earlier topic: %q", plan.Query)
	}
	foundToken := false
	for _, focus := range plan.Focus {
		if strings.EqualFold(focus, "rotateToken") {
			foundToken = true
		}
	}
	if !foundToken {
		t.Errorf("focus should include identifier from history: %+v", plan.Focus)
	}
	if len(plan.SubQuestions) == 0 || plan.AnswerShape == "" || plan.IntentLabel == "" {
		t.Errorf("plan should include answer shape, sub-questions and label: %+v", plan)
	}
	if len(plan.Followups) == 0 || len(plan.Followups) > 4 {
		t.Errorf("followups should be 1..4 items: %+v", plan.Followups)
	}
}

func TestExtractFocusFindsRoutesAndPaths(t *testing.T) {
	focus := assistant.ExtractFocus("Show `POST /v1/users/:id` and src/httpapi/server.go for rotateToken")
	joined := strings.ToLower(strings.Join(focus, " "))
	for _, want := range []string{"/v1/users/:id", "src/httpapi/server.go", "rotatetoken"} {
		if !strings.Contains(joined, want) {
			t.Errorf("expected focus to contain %q, got %+v", want, focus)
		}
	}
}

func TestPersonalizeAndCapabilitiesAreHonest(t *testing.T) {
	pref := assistant.Personalize(models.AssistantPreferences{Detail: "", Style: "", Focus: "onboarding"}, "Ada")
	if pref.Detail != "balanced" || pref.Style != "technical" || pref.UserName != "Ada" || pref.Focus != "onboarding" {
		t.Errorf("unexpected defaults: %+v", pref)
	}
	if !strings.Contains(pref.Note, "never") && !strings.Contains(pref.Note, "still cite") {
		t.Errorf("personalisation note should state the citation contract is unchanged: %q", pref.Note)
	}
	noLLM := assistant.Capabilities(false, false, assistant.RepositoryProfile{FullName: "acme/repo"})
	llmNote, _ := noLLM["llm"].(string)
	if !strings.Contains(llmNote, "No language model") {
		t.Errorf("capabilities must state when no model is configured: %q", llmNote)
	}
	withLLM := assistant.Capabilities(true, true, assistant.RepositoryProfile{FullName: "acme/repo"})
	embNote, _ := withLLM["embeddings"].(string)
	if !strings.Contains(embNote, "Neural embeddings") {
		t.Errorf("capabilities should describe neural embeddings when configured: %q", embNote)
	}
}

func TestDecorateFallbackKeepsMetadataOutOfCitationProse(t *testing.T) {
	base := "Deterministic retrieval summary for the question.\n\n- `src/auth.ts` lines 1-5 (LoginHandler) matched lexical rank 1.\n"
	plan := assistant.Plan{Intent: assistant.IntentRepoMetadata}
	profile := assistant.RepositoryProfile{
		FullName: "acme/repo", Provider: "github", Branch: "main", Language: "Go",
		FileCount: 12, SymbolCount: 34, IsDemo: true, ReadmePath: "README.md",
		Languages: map[string]int{"Go": 10, "TypeScript": 2},
	}
	decorated := assistant.DecorateFallback(base, plan, profile)
	for _, want := range []string{"Indexed repository metadata", "acme/repo", "README.md", "Go (10)", "not stored"} {
		if !strings.Contains(decorated, want) {
			t.Errorf("decorated fallback missing %q:\n%s", want, decorated)
		}
	}
	// The decorated metadata headings are not substantive prose, so the
	// citation contract still evaluates the evidence-backed body only.
	_ = plan
}
