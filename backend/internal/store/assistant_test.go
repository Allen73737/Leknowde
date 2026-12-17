package store

import (
	"testing"

	"github.com/leknowde/platform/backend/internal/models"
)

func TestAssistantPreferencesDefaultsAndNormalization(t *testing.T) {
	st, ctx := openStoreWithSchema(t, "assistant-prefs-test")
	user, err := st.CreateUser(ctx, "assistant-prefs@example.com", "hash", "Prefs User")
	if err != nil {
		t.Fatalf("create user: %v", err)
	}
	defaults, err := st.GetAssistantPreferences(ctx, user.ID)
	if err != nil {
		t.Fatalf("defaults: %v", err)
	}
	if defaults.Detail != "balanced" || defaults.Style != "technical" || defaults.Focus != "" {
		t.Errorf("unexpected defaults: %+v", defaults)
	}
	saved, err := st.SetAssistantPreferences(ctx, user.ID, models.AssistantPreferences{
		Detail: "deep", Style: "plain-spoken", Focus: "  security review  ",
	})
	if err != nil {
		t.Fatalf("save: %v", err)
	}
	if saved.Detail != "thorough" || saved.Style != "mentor" || saved.Focus != "security review" {
		t.Errorf("normalisation failed: %+v", saved)
	}
	loaded, err := st.GetAssistantPreferences(ctx, user.ID)
	if err != nil {
		t.Fatalf("load: %v", err)
	}
	if loaded.Detail != "thorough" || loaded.Style != "mentor" || loaded.Focus != "security review" || loaded.UpdatedAt == "" {
		t.Errorf("saved preferences not persisted: %+v", loaded)
	}
}

func TestAdvisoryImportReplaceDeleteAndHistory(t *testing.T) {
	st, ctx := openStoreWithSchema(t, "advisory-management-test")
	orgID, _ := seedOwnerAndWorkspace(t, st, ctx, "advisory-mgmt@example.com")

	imported, err := st.ImportOSVAdvisories(ctx, orgID, "user-1", []models.OSVAdvisory{
		{AdvisoryID: "GHSA-1", Ecosystem: "npm", PackageName: "left-pad", AffectedVersions: "<1.3.1", Severity: "high"},
		{AdvisoryID: "GHSA-2", Ecosystem: "Go", PackageName: "example.com/x", AffectedVersions: "=1.0.0"},
	})
	if err != nil || imported != 2 {
		t.Fatalf("import: imported=%d err=%v", imported, err)
	}
	list, err := st.ListOSVAdvisories(ctx, orgID)
	if err != nil || len(list) != 2 {
		t.Fatalf("list after import: %v err=%v", list, err)
	}
	deleted, err := st.DeleteOSVAdvisory(ctx, orgID, "user-1", "GHSA-1")
	if err != nil || deleted.AdvisoryID != "GHSA-1" {
		t.Fatalf("delete by advisory_id: %+v err=%v", deleted, err)
	}
	if _, err := st.DeleteOSVAdvisory(ctx, orgID, "user-1", "does-not-exist"); err != ErrNotFound {
		t.Errorf("deleting missing advisory = %v, want ErrNotFound", err)
	}
	replaced, err := st.ReplaceOSVAdvisories(ctx, orgID, "user-2", []models.OSVAdvisory{
		{AdvisoryID: "GHSA-3", Ecosystem: "PyPI", PackageName: "flask", AffectedVersions: "<3.0.1"},
	})
	if err != nil || replaced != 1 {
		t.Fatalf("replace: replaced=%d err=%v", replaced, err)
	}
	list, err = st.ListOSVAdvisories(ctx, orgID)
	if err != nil || len(list) != 1 || list[0].AdvisoryID != "GHSA-3" {
		t.Fatalf("list after replace: %+v err=%v", list, err)
	}
	cleared, err := st.ReplaceOSVAdvisories(ctx, orgID, "user-2", nil)
	if err != nil || cleared != 0 {
		t.Fatalf("clear replace: cleared=%d err=%v", cleared, err)
	}
	list, _ = st.ListOSVAdvisories(ctx, orgID)
	if len(list) != 0 {
		t.Errorf("replace with empty list should clear advisories: %+v", list)
	}
	history, err := st.ListAdvisoryHistory(ctx, orgID, 50)
	if err != nil {
		t.Fatalf("history: %v", err)
	}
	actions := map[string]int{}
	for _, entry := range history {
		actions[entry.Action]++
	}
	if actions["import"] != 1 || actions["delete"] != 1 || actions["replace"] != 2 {
		t.Errorf("unexpected history actions: %+v (%+v)", actions, history)
	}
}
