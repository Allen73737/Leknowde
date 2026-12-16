package httpapi

import (
	"errors"
	"fmt"
	"io"
	"net/http"
	"path"
	"strings"
	"unicode"

	"github.com/gin-gonic/gin"

	"github.com/leknowde/platform/backend/internal/sourcearchive"
	"github.com/leknowde/platform/backend/internal/store"
)

// archiveBranch is the synthetic ref local snapshots are indexed under. It has
// no relationship to a Git branch and is never fetched from a host.
const archiveBranch = "archive"

// handleUploadArchive accepts a ZIP snapshot and turns it into an indexable
// repository. This is the self-hosted path: no Git host, token or outbound
// network access is required, and nothing is written outside the database.
func (s *Server) handleUploadArchive(c *gin.Context) {
	maxUpload := s.cfg.ArchiveMaxBytes
	if maxUpload <= 0 {
		maxUpload = 16 << 20
	}
	// One megabyte of multipart framing allowance on top of the archive itself.
	// Parsing with the same memory budget keeps the whole upload in memory, so
	// nothing is staged to a temporary file before it is validated.
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, maxUpload+(1<<20))
	if err := c.Request.ParseMultipartForm(maxUpload + (1 << 20)); err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			fail(c, http.StatusRequestEntityTooLarge, "upload_too_large",
				fmt.Sprintf("Archives are limited to %s compressed.", humanBytes(maxUpload)))
			return
		}
		fail(c, http.StatusBadRequest, "invalid_upload", "Send the archive as a multipart form with a workspace_id and an archive file.")
		return
	}
	ctx := c.Request.Context()

	workspaceID := strings.TrimSpace(c.PostForm("workspace_id"))
	if workspaceID == "" {
		fail(c, http.StatusBadRequest, "invalid_request", "workspace_id is required.")
		return
	}
	if _, err := s.store.WorkspaceRole(ctx, workspaceID, userID(c)); err != nil {
		fail(c, http.StatusForbidden, "forbidden", "You are not a member of this workspace.")
		return
	}

	headers := c.Request.MultipartForm.File["archive"]
	if len(headers) == 0 {
		fail(c, http.StatusBadRequest, "missing_archive", "Attach a .zip, .tar or .tar.gz file in the field named archive.")
		return
	}
	header := headers[0]
	upload, err := header.Open()
	if err != nil {
		fail(c, http.StatusBadRequest, "upload_failed", "The uploaded file could not be opened.")
		return
	}
	defer upload.Close()
	data, err := io.ReadAll(io.LimitReader(upload, maxUpload+1))
	if err != nil {
		fail(c, http.StatusBadRequest, "upload_failed", "The uploaded file could not be read.")
		return
	}
	if int64(len(data)) > maxUpload {
		fail(c, http.StatusRequestEntityTooLarge, "upload_too_large",
			fmt.Sprintf("Archives are limited to %s compressed.", humanBytes(maxUpload)))
		return
	}

	filename := path.Base(strings.ReplaceAll(header.Filename, "\\", "/"))
	if filename == "." || filename == "" {
		filename = "source.zip"
	}
	name := sanitizeArchiveName(c.PostForm("name"))
	if name == "" {
		base := strings.TrimSuffix(filename, ".gz")
		name = sanitizeArchiveName(strings.TrimSuffix(base, path.Ext(base)))
	}
	if name == "" {
		fail(c, http.StatusBadRequest, "invalid_name", "Give the repository a name containing letters, digits, dots, dashes or underscores.")
		return
	}

	result, err := sourcearchive.ReadArchive(data, filename, sourcearchive.Limits{
		MaxEntries:    s.cfg.MaxFilesPerRepo,
		MaxFileBytes:  s.cfg.MaxFileBytes,
		MaxTotalBytes: s.cfg.ArchiveMaxUncompressed,
	})
	maxExpanded := s.cfg.ArchiveMaxUncompressed
	if maxExpanded <= 0 {
		maxExpanded = sourcearchive.DefaultMaxTotalBytes
	}
	switch {
	case err == nil:
	case errors.Is(err, sourcearchive.ErrTooManyEntries):
		fail(c, http.StatusBadRequest, "too_many_files",
			fmt.Sprintf("The archive contains more files than this instance indexes in one repository (%d).", s.cfg.MaxFilesPerRepo))
		return
	case errors.Is(err, sourcearchive.ErrUncompressedTooLarge):
		fail(c, http.StatusRequestEntityTooLarge, "archive_expands_too_large",
			fmt.Sprintf("The archive expands beyond %s. Upload a smaller snapshot.", humanBytes(maxExpanded)))
		return
	default:
		fail(c, http.StatusBadRequest, "invalid_archive", "The file is not a readable ZIP, TAR or TAR.GZ archive.")
		return
	}
	if len(result.Files) == 0 {
		fail(c, http.StatusBadRequest, "empty_archive",
			"No UTF-8 text source files were found. Binary files, dependencies, build output and archives of archives are skipped.")
		return
	}

	language := sourcearchive.DominantLanguage(result.Files)
	if language == "" {
		language = "Text"
	}
	description := fmt.Sprintf("Local source snapshot uploaded as %s. No commit or pull-request history is recorded; the index reflects this upload.", filename)
	if _, err := store.NormalizePathScope(c.PostForm("path_scope")); err != nil {
		fail(c, http.StatusBadRequest, "invalid_scope", err.Error())
		return
	}
	repo, err := s.store.CreateRepository(ctx, store.NewRepository{
		WorkspaceID: workspaceID, Provider: "archive", Name: name,
		Description: description, Language: language, Visibility: "private",
		DefaultBranch: archiveBranch, ExternalID: filename, Private: true,
		PathScope: c.PostForm("path_scope"),
	})
	if err != nil {
		fail(c, http.StatusInternalServerError, "create_failed", "Could not save the repository: "+err.Error())
		return
	}
	// CreateRepository returns an existing row for the same name without
	// touching its metadata, so refresh it for re-uploads.
	if err := s.store.UpdateRepositoryMeta(ctx, repo.ID, description, language, "private", "", archiveBranch); err != nil {
		fail(c, http.StatusInternalServerError, "create_failed", "Could not update the repository: "+err.Error())
		return
	}
	repo, _ = s.store.GetRepository(ctx, repo.ID)
	if repo.ID == "" {
		fail(c, http.StatusInternalServerError, "create_failed", "The repository could not be reloaded after saving.")
		return
	}

	files := make([]store.ArchiveFileInput, 0, len(result.Files))
	for _, f := range result.Files {
		files = append(files, store.ArchiveFileInput{Path: f.Path, SHA: f.SHA, Content: f.Content, Size: f.Size})
	}
	archive, err := s.store.ReplaceSourceArchive(ctx, repo.ID, userID(c), filename, files, len(result.Skipped))
	if err != nil {
		fail(c, http.StatusInternalServerError, "store_failed", "The snapshot could not be stored: "+err.Error())
		return
	}
	job, err := s.store.CreateJob(ctx, repo.ID, archiveBranch, "index")
	if err != nil {
		fail(c, http.StatusInternalServerError, "queue_failed", "Snapshot stored but indexing could not be queued.")
		return
	}

	s.audit(c, "repository.upload_archive", "repository", repo.ID,
		fmt.Sprintf(`{"filename":%q,"files":%d,"skipped":%d,"bytes":%d}`, filename, archive.FileCount, archive.Skipped, archive.TotalBytes))

	c.JSON(http.StatusCreated, gin.H{
		"repository":    repo,
		"job":           job,
		"archive":       archive,
		"stripped_root": result.StrippedRoot,
		"skipped":       summarizeSkips(result.Skipped, 8),
		"note":          "This repository is a local snapshot, not a Git checkout. Commit history, branches and pull requests are not invented for it.",
	})
}

// summarizeSkips keeps the response readable while still naming what was
// ignored and why, so a user can fix their archive instead of guessing.
func summarizeSkips(skips []sourcearchive.Skip, limit int) gin.H {
	reasons := map[string]int{}
	for _, skip := range skips {
		reasons[skip.Reason]++
	}
	examples := make([]gin.H, 0, limit)
	for _, skip := range skips {
		if len(examples) >= limit {
			break
		}
		examples = append(examples, gin.H{"path": skip.Path, "reason": skip.Reason})
	}
	return gin.H{"count": len(skips), "reasons": reasons, "examples": examples}
}

// sanitizeArchiveName keeps a repository name printable, distinct and short.
// It never silently invents a name: an empty result means the caller must ask.
func sanitizeArchiveName(raw string) string {
	raw = strings.TrimSpace(raw)
	b := make([]rune, 0, len(raw))
	lastDash := false
	for _, r := range raw {
		switch {
		case unicode.IsLetter(r), unicode.IsDigit(r), r == '.', r == '_':
			b = append(b, r)
			lastDash = false
		case r == '-', r == ' ', r == '/':
			if !lastDash && len(b) > 0 {
				b = append(b, '-')
				lastDash = true
			}
		}
	}
	out := strings.Trim(string(b), "-._")
	if runes := []rune(out); len(runes) > 80 {
		out = strings.TrimRight(string(runes[:80]), "-._")
	}
	return out
}

func humanBytes(n int64) string {
	const unit = 1024
	if n < unit {
		return fmt.Sprintf("%d B", n)
	}
	div, exp := int64(unit), 0
	for value := n / unit; value >= unit && exp < 3; value /= unit {
		div *= unit
		exp++
	}
	return fmt.Sprintf("%.1f %ciB", float64(n)/float64(div), "KMGTPE"[exp])
}
