// Package sourcearchive turns an uploaded ZIP snapshot into the text files the
// ingestion pipeline indexes. It exists so a self-hosted instance can analyse
// source without a Git host, an access token or outbound network access.
//
// The reader is deliberately conservative: it never trusts a ZIP header, never
// writes to disk, rejects absolute and escaping paths, refuses binary and
// non-UTF-8 payloads, and stops reading as soon as a configured limit is
// crossed. A rejected entry is recorded as a skip; a crossed limit aborts the
// whole upload so a decompression bomb cannot quietly consume the instance.
package sourcearchive

import (
	"archive/zip"
	"bytes"
	"crypto/sha1"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"path"
	"sort"
	"strings"
	"unicode/utf8"

	"github.com/leknowde/platform/backend/internal/gitprov"
)

var (
	ErrInvalidArchive       = errors.New("the upload is not a readable ZIP archive")
	ErrTooManyEntries       = errors.New("the archive contains more entries than the configured limit")
	ErrUncompressedTooLarge = errors.New("the archive expands beyond the configured limit")
)

// Defaults mirror the index pipeline guardrails when an operator leaves the
// limits unset.
const (
	DefaultMaxEntries    = 4000
	DefaultMaxFileBytes  = 512 << 10
	DefaultMaxTotalBytes = 64 << 20
)

// Limits caps one archive read. Zero means "use the default".
type Limits struct {
	MaxEntries    int
	MaxFileBytes  int64
	MaxTotalBytes int64
}

// File is one extracted, text-safe source file.
type File struct {
	Path    string
	SHA     string
	Content string
	Size    int
}

// Skip records an entry that was deliberately not stored.
type Skip struct {
	Path   string
	Reason string
}

// Result is a successfully read archive.
type Result struct {
	Files        []File
	Skipped      []Skip
	StrippedRoot string
	TotalBytes   int
}

func (r Result) CountByReason() map[string]int {
	out := map[string]int{}
	for _, s := range r.Skipped {
		out[s.Reason]++
	}
	return out
}

// ReadZip parses an in-memory ZIP archive. The caller has already enforced the
// compressed upload size; this function enforces everything after decompression.
func ReadZip(data []byte, filename string, limits Limits) (Result, error) {
	if len(data) == 0 {
		return Result{}, ErrInvalidArchive
	}
	zr, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		return Result{}, ErrInvalidArchive
	}
	if limits.MaxEntries <= 0 {
		limits.MaxEntries = DefaultMaxEntries
	}
	if limits.MaxFileBytes <= 0 {
		limits.MaxFileBytes = DefaultMaxFileBytes
	}
	if limits.MaxTotalBytes <= 0 {
		limits.MaxTotalBytes = DefaultMaxTotalBytes
	}

	result := Result{Files: []File{}, Skipped: []Skip{}}
	seen := map[string]bool{}
	candidates := 0
	var total int64

	for _, entry := range zr.File {
		if entry.FileInfo().IsDir() || strings.HasSuffix(entry.Name, "/") || strings.HasSuffix(entry.Name, "\\") {
			continue
		}
		raw := entry.Name
		clean, ok := cleanPath(raw)
		if !ok {
			result.Skipped = append(result.Skipped, Skip{Path: raw, Reason: "unsafe path"})
			continue
		}
		if entry.Mode()&os.ModeSymlink != 0 {
			result.Skipped = append(result.Skipped, Skip{Path: clean, Reason: "symlink"})
			continue
		}
		if entry.Flags&0x1 != 0 {
			result.Skipped = append(result.Skipped, Skip{Path: clean, Reason: "encrypted entry"})
			continue
		}
		if shouldSkip(clean) {
			result.Skipped = append(result.Skipped, Skip{Path: clean, Reason: "vendor, build or binary artefact"})
			continue
		}
		if seen[clean] {
			result.Skipped = append(result.Skipped, Skip{Path: clean, Reason: "duplicate path"})
			continue
		}
		candidates++
		if candidates > limits.MaxEntries {
			return Result{}, ErrTooManyEntries
		}
		if int64(entry.UncompressedSize64) > limits.MaxFileBytes {
			result.Skipped = append(result.Skipped, Skip{Path: clean, Reason: "file larger than the per-file limit"})
			continue
		}
		if total+int64(entry.UncompressedSize64) > limits.MaxTotalBytes {
			return Result{}, ErrUncompressedTooLarge
		}

		body, err := readEntry(entry, limits.MaxFileBytes)
		if err != nil {
			result.Skipped = append(result.Skipped, Skip{Path: clean, Reason: err.Error()})
			continue
		}
		total += int64(len(body))
		if total > limits.MaxTotalBytes {
			return Result{}, ErrUncompressedTooLarge
		}
		if bytes.IndexByte(body, 0) >= 0 {
			result.Skipped = append(result.Skipped, Skip{Path: clean, Reason: "binary content"})
			continue
		}
		if !utf8.Valid(body) {
			result.Skipped = append(result.Skipped, Skip{Path: clean, Reason: "not UTF-8 text"})
			continue
		}
		sum := sha1.Sum(body)
		result.Files = append(result.Files, File{
			Path:    clean,
			SHA:     hex.EncodeToString(sum[:]),
			Content: string(body),
			Size:    len(body),
		})
		result.TotalBytes += len(body)
		seen[clean] = true
	}

	result.Files = dropImplicitDirectories(result.Files)
	if len(result.Files) == 0 {
		return result, nil
	}
	if root := commonRootFor(result.Files, filename); root != "" {
		for i := range result.Files {
			result.Files[i].Path = strings.TrimPrefix(result.Files[i].Path, root+"/")
		}
		result.StrippedRoot = root
		for i := range result.Skipped {
			if strings.HasPrefix(result.Skipped[i].Path, root+"/") {
				result.Skipped[i].Path = strings.TrimPrefix(result.Skipped[i].Path, root+"/")
			}
		}
	}
	sort.Slice(result.Files, func(i, j int) bool { return result.Files[i].Path < result.Files[j].Path })
	return result, nil
}

// dropImplicitDirectories removes zero-byte entries that are really folders.
// Some archivers (Windows Compress-Archive among them) write folder entries
// without the Unix directory bit, so mode-based checks alone are not enough.
func dropImplicitDirectories(files []File) []File {
	dirs := map[string]bool{}
	for _, f := range files {
		for i := 0; i < len(f.Path); i++ {
			if f.Path[i] == '/' {
				dirs[f.Path[:i]] = true
			}
		}
	}
	out := make([]File, 0, len(files))
	for _, f := range files {
		if f.Size == 0 && dirs[f.Path] {
			continue
		}
		out = append(out, f)
	}
	return out
}

// skipSegments extends the provider-level path filter to nested directories.
// A Git tree may legitimately contain a "build" package, so the shared filter
// only looks at the top level; an uploaded archive is a whole checkout, where a
// nested node_modules or vendor directory is always noise.
var skipSegments = map[string]bool{
	"node_modules": true, "vendor": true, "dist": true, "build": true, ".next": true,
	"target": true, "coverage": true, "__pycache__": true, ".venv": true, "venv": true,
	".git": true, ".gradle": true, ".idea": true, ".vscode": true, ".cache": true,
	"obj": true, "pods": true,
}

func shouldSkip(p string) bool {
	if gitprov.ShouldSkipPath(p) {
		return true
	}
	for _, segment := range strings.Split(p, "/") {
		if skipSegments[strings.ToLower(segment)] {
			return true
		}
	}
	return false
}

func readEntry(entry *zip.File, maxBytes int64) ([]byte, error) {
	rc, err := entry.Open()
	if err != nil {
		return nil, errors.New("unreadable entry")
	}
	defer rc.Close()
	// Read one byte past the limit so a lying header cannot truncate silently.
	body, err := io.ReadAll(io.LimitReader(rc, maxBytes+1))
	if err != nil {
		return nil, errors.New("read failed")
	}
	if int64(len(body)) > maxBytes {
		return nil, errors.New("file larger than the per-file limit")
	}
	return body, nil
}

// cleanPath normalises an archive entry name and rejects anything that could
// escape the virtual root or address a host path.
func cleanPath(raw string) (string, bool) {
	p := strings.ReplaceAll(strings.TrimSpace(raw), "\\", "/")
	if p == "" {
		return "", false
	}
	if strings.HasPrefix(p, "/") {
		return "", false
	}
	if len(p) >= 2 && p[1] == ':' {
		return "", false
	}
	for _, segment := range strings.Split(p, "/") {
		if segment == ".." {
			return "", false
		}
	}
	p = path.Clean(p)
	if p == "." || p == ".." || strings.HasPrefix(p, "../") {
		return "", false
	}
	return p, true
}

// commonRootFor strips the single enclosing folder that archivers add when a
// user zips a folder, and that GitHub adds as "<repo>-<branch>/". It only
// strips when the folder name matches the upload name, so an archive whose
// top level is a genuine "src" directory keeps its paths intact.
func commonRootFor(files []File, filename string) string {
	first := ""
	for _, f := range files {
		slash := strings.IndexByte(f.Path, '/')
		if slash <= 0 {
			return ""
		}
		segment := f.Path[:slash]
		if first == "" {
			first = segment
			continue
		}
		if segment != first {
			return ""
		}
	}
	if first == "" {
		return ""
	}
	want := archiveRootName(filename)
	if want == "" {
		return ""
	}
	candidates := []string{strings.ToLower(want), strings.ToLower(want + "-main"), strings.ToLower(want + "-master")}
	lower := strings.ToLower(first)
	for _, candidate := range candidates {
		if lower == candidate {
			return first
		}
	}
	return ""
}

func archiveRootName(filename string) string {
	base := path.Base(strings.ReplaceAll(filename, "\\", "/"))
	base = strings.TrimSuffix(base, path.Ext(base))
	base = strings.TrimSpace(base)
	if base == "" || base == "." || base == "/" {
		return ""
	}
	return base
}

// DominantLanguage picks the most common indexable language so a local archive
// shows a useful language label instead of an empty one.
func DominantLanguage(files []File) string {
	counts := map[string]int{}
	for _, f := range files {
		lang := gitprov.DetectLanguage(f.Path)
		if gitprov.IsIndexable(lang) {
			counts[lang]++
		}
	}
	best := ""
	bestCount := 0
	for lang, count := range counts {
		if count > bestCount || (count == bestCount && lang < best) {
			best = lang
			bestCount = count
		}
	}
	return best
}
