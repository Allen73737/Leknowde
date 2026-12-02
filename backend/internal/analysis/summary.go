package analysis

import (
	"context"

	"github.com/leknowde/platform/backend/internal/models"
	"github.com/leknowde/platform/backend/internal/store"
)

// Summary computes the same deterministic health summary the HTTP handler
// serves, so indexing and snapshot creation can persist an identical score.
func Summary(ctx context.Context, st *store.Store, repoID, branch string) (HealthSummary, error) {
	findings, err := st.ListFindings(ctx, repoID, "")
	if err != nil {
		return HealthSummary{}, err
	}
	stats, _ := st.RepoStats(ctx, repoID, branch)
	cycles, _ := st.FindCycles(ctx, repoID)
	metrics := Metrics{
		Files:          stats.Files,
		Lines:          stats.Lines,
		Functions:      stats.Functions,
		CircularGroups: len(cycles),
	}
	for _, f := range findings {
		switch f.Kind {
		case "duplication":
			metrics.DuplicateBlocks++
		case "missing_tests":
			metrics.UntestedFiles++
		}
	}
	return SummariseHealth(findings, metrics), nil
}

// SeverityCounts collapses findings into the map stored on snapshots.
func SeverityCounts(findings []models.Finding) map[string]int {
	out := map[string]int{}
	for _, f := range findings {
		out[f.Severity]++
	}
	return out
}
