package index

import (
	"context"
	"crypto/sha1"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"sort"
	"strings"

	"github.com/leknowde/platform/backend/internal/gitprov"
	"github.com/leknowde/platform/backend/internal/models"
	"github.com/leknowde/platform/backend/internal/store"
)

// archiveProvider adapts an uploaded source snapshot to the same Provider
// contract the Git hosts implement. Keeping it inside the ingestion package
// avoids teaching the store about providers, and means the pipeline itself is
// unchanged: it still fetches metadata, lists files and reads blobs.
type archiveProvider struct {
	store *store.Store
	repo  models.Repository
}

func newArchiveProvider(st *store.Store, repo models.Repository) *archiveProvider {
	return &archiveProvider{store: st, repo: repo}
}

func (p *archiveProvider) Name() string { return "archive" }

func (p *archiveProvider) Validate(ctx context.Context, token string) (string, string, error) {
	return "local-upload", "read", nil
}

func (p *archiveProvider) meta() gitprov.Repo {
	return gitprov.Repo{
		Owner:         p.repo.Owner,
		Name:          p.repo.Name,
		FullName:      p.repo.FullName,
		Description:   p.repo.Description,
		Language:      p.repo.Language,
		DefaultBranch: p.repo.DefaultBranch,
		Private:       true,
	}
}

func (p *archiveProvider) ListRepositories(ctx context.Context, token string) ([]gitprov.Repo, error) {
	return []gitprov.Repo{p.meta()}, nil
}

func (p *archiveProvider) GetRepository(ctx context.Context, token, owner, name string) (gitprov.Repo, error) {
	if _, ok, err := p.store.SourceArchiveForRepository(ctx, p.repo.ID); err != nil {
		return gitprov.Repo{}, err
	} else if !ok {
		return gitprov.Repo{}, gitprov.ErrNotFound
	}
	return p.meta(), nil
}

func (p *archiveProvider) ListBranches(ctx context.Context, token, owner, name string) ([]models.Branch, error) {
	entries, err := p.store.ListArchiveEntries(ctx, p.repo.ID)
	if err != nil {
		return nil, err
	}
	if len(entries) == 0 {
		return nil, gitprov.ErrNotFound
	}
	return []models.Branch{{
		Name:      p.repo.DefaultBranch,
		HeadSHA:   snapshotSHA(entries),
		IsDefault: true,
	}}, nil
}

func (p *archiveProvider) ListTree(ctx context.Context, token, owner, name, branch, prefix string, maxFiles int) ([]gitprov.FileEntry, error) {
	entries, err := p.store.ListArchiveEntries(ctx, p.repo.ID)
	if err != nil {
		return nil, err
	}
	if len(entries) == 0 {
		return nil, fmt.Errorf("this local repository has no uploaded snapshot; upload an archive before indexing")
	}
	prefix = strings.Trim(strings.ReplaceAll(strings.TrimSpace(prefix), "\\", "/"), "/")
	out := make([]gitprov.FileEntry, 0, len(entries))
	for _, e := range entries {
		if prefix != "" && !strings.HasPrefix(e.Path, prefix+"/") {
			continue
		}
		if maxFiles > 0 && len(out) >= maxFiles {
			break
		}
		out = append(out, gitprov.FileEntry{Path: e.Path, SHA: e.SHA, Size: e.Size})
	}
	return out, nil
}

func (p *archiveProvider) GetFile(ctx context.Context, token, owner, name, filePath, ref string, maxBytes int64) (string, error) {
	content, err := p.store.ArchiveFileContent(ctx, p.repo.ID, filePath, maxBytes)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return "", gitprov.ErrNotFound
		}
		return "", err
	}
	return content, nil
}

// A local snapshot has no commit or pull-request history. Returning an empty
// list is honest: the interface shows "no commits" rather than inventing one.
func (p *archiveProvider) ListCommits(ctx context.Context, token, owner, name, branch string, limit int) ([]models.Commit, error) {
	return []models.Commit{}, nil
}

func (p *archiveProvider) ListPullRequests(ctx context.Context, token, owner, name, state string) ([]gitprov.PullRequest, error) {
	return []gitprov.PullRequest{}, nil
}

func (p *archiveProvider) GetPullRequestFiles(ctx context.Context, token, owner, name string, number int) ([]gitprov.PullFile, error) {
	return []gitprov.PullFile{}, gitprov.ErrNotFound
}

// snapshotSHA derives a stable synthetic ref from the file listing so a
// re-upload of identical content keeps the same head and a changed snapshot
// produces a new one.
func snapshotSHA(entries []store.ArchiveEntry) string {
	sorted := make([]store.ArchiveEntry, len(entries))
	copy(sorted, entries)
	sort.Slice(sorted, func(i, j int) bool { return sorted[i].Path < sorted[j].Path })
	h := sha1.New()
	for _, e := range sorted {
		fmt.Fprintf(h, "%s:%s\n", e.Path, e.SHA)
	}
	return hex.EncodeToString(h.Sum(nil))
}
