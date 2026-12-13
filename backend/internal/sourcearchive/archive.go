// Package sourcearchive turns an uploaded source snapshot into the text files
// the ingestion pipeline indexes. It exists so a self-hosted instance can
// analyse source without a Git host, an access token or outbound network
// access.
//
// ZIP, TAR and TAR.GZ are accepted. The reader is deliberately conservative: it
// never writes to disk, rejects absolute and escaping paths, refuses binary and
// non-UTF-8 payloads, and stops reading as soon as a configured limit is
// crossed. A rejected entry is recorded as a skip; a crossed limit aborts the
// whole upload so a decompression bomb cannot quietly consume the instance.
package sourcearchive

import (
	"archive/tar"
	"archive/zip"
	"bytes"
	"compress/gzip"
	"crypto/sha1"
	"encoding/hex"
	"errors"
	"io"
	"math"
	"os"
	"path"
	"sort"
	"strings"
	"unicode/utf8"

	"github.com/leknowde/platform/backend/internal/gitprov"
)

var (
	ErrInvalidArchive       = errors.New("the upload is not a readable ZIP, TAR or TAR.GZ archive")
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

// ReadArchive detects the container by magic bytes rather than trusting the
// filename, then defers to the matching reader. Callers have already enforced
// the compressed upload size; this function enforces everything after
// decompression.
func ReadArchive(data []byte, filename string, limits Limits) (Result, error) {
	switch {
	case len(data) >= 2 && data[0] == 0x1f && data[1] == 0x8b:
		return readTarGz(data, filename, limits)
	case len(data) >= 4 && bytes.Equal(data[:4], []byte("PK\x03\x04")):
		return ReadZip(data, filename, limits)
	case len(data) >= 4 && bytes.Equal(data[:4], []byte("PK\x05\x06")):
		return Result{Files: []File{}, Skipped: []Skip{}}, nil
	default:
		return readTar(data, filename, limits)
	}
}

// ReadZip parses an in-memory ZIP archive.
func ReadZip(data []byte, filename string, limits Limits) (Result, error) {
	if len(data) == 0 {
		return Result{}, ErrInvalidArchive
	}
	zr, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		return Result{}, ErrInvalidArchive
	}
	r := newReader(normalizeLimits(limits))
	for _, entry := range zr.File {
		if entry.FileInfo().IsDir() || strings.HasSuffix(entry.Name, "/") || strings.HasSuffix(entry.Name, "\\") {
			continue
		}
		declared := int64(entry.UncompressedSize64)
		if entry.UncompressedSize64 > uint64(math.MaxInt64) {
			declared = math.MaxInt64
		}
		item := entry
		if err := r.add(item.Name, item.Mode(), declared, item.Flags&0x1 != 0, item.Open); err != nil {
			return Result{}, err
		}
	}
	return r.finish(filename), nil
}

// readTar parses an uncompressed TAR archive.
func readTar(data []byte, filename string, limits Limits) (Result, error) {
	if len(data) == 0 {
		return Result{}, ErrInvalidArchive
	}
	return readTarStream(bytes.NewReader(data), filename, limits)
}

// readTarGz inflates a TAR.GZ upload in memory under the configured expansion
// cap, then reads it like a plain TAR. The gzip stream is bounded before it is
// inflated so a tiny upload cannot exhaust memory.
func readTarGz(data []byte, filename string, limits Limits) (Result, error) {
	limits = normalizeLimits(limits)
	zr, err := gzip.NewReader(bytes.NewReader(data))
	if err != nil {
		return Result{}, ErrInvalidArchive
	}
	defer zr.Close()
	// TAR headers take 512 bytes per entry; allow that on top of the text cap.
	slack := int64(limits.MaxEntries)*512 + (1 << 20)
	body, err := io.ReadAll(io.LimitReader(zr, limits.MaxTotalBytes+slack+1))
	if err != nil {
		return Result{}, ErrInvalidArchive
	}
	if int64(len(body)) > limits.MaxTotalBytes+slack {
		return Result{}, ErrUncompressedTooLarge
	}
	return readTarStream(bytes.NewReader(body), filename, limits)
}

func readTarStream(r io.Reader, filename string, limits Limits) (Result, error) {
	reader := newReader(normalizeLimits(limits))
	tr := tar.NewReader(r)
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return Result{}, ErrInvalidArchive
		}
		switch hdr.Typeflag {
		case tar.TypeDir:
			continue
		case tar.TypeSymlink:
			reader.skip(hdr.Name, "symlink")
			continue
		case tar.TypeLink:
			reader.skip(hdr.Name, "hard link")
			continue
		case tar.TypeReg, tar.TypeRegA:
		default:
			reader.skip(hdr.Name, "not a regular file")
			continue
		}
		entry := hdr
		if err := reader.add(entry.Name, os.FileMode(entry.Mode), entry.Size, false, func() (io.ReadCloser, error) {
			return io.NopCloser(tr), nil
		}); err != nil {
			return Result{}, err
		}
	}
	return reader.finish(filename), nil
}

func normalizeLimits(limits Limits) Limits {
	if limits.MaxEntries <= 0 {
		limits.MaxEntries = DefaultMaxEntries
	}
	if limits.MaxFileBytes <= 0 {
		limits.MaxFileBytes = DefaultMaxFileBytes
	}
	if limits.MaxTotalBytes <= 0 {
		limits.MaxTotalBytes = DefaultMaxTotalBytes
	}
	return limits
}

// reader collects accepted files and skips while enforcing the shared limits.
type reader struct {
	limits     Limits
	files      []File
	skipped    []Skip
	seen       map[string]bool
	candidates int
	total      int64
}

func newReader(limits Limits) *reader {
	return &reader{
		limits:  limits,
		files:   []File{},
		skipped: []Skip{},
		seen:    map[string]bool{},
	}
}

func (r *reader) skip(rawPath, reason string) {
	r.skipped = append(r.skipped, Skip{Path: rawPath, Reason: reason})
}

// add applies the path, mode and size policy to one entry, then stores it when
// it is safe UTF-8 text. The returned error signals a crossed global limit.
func (r *reader) add(raw string, mode os.FileMode, declared int64, encrypted bool, open func() (io.ReadCloser, error)) error {
	clean, ok := cleanPath(raw)
	if !ok {
		r.skip(raw, "unsafe path")
		return nil
	}
	if mode&os.ModeSymlink != 0 {
		r.skip(clean, "symlink")
		return nil
	}
	if encrypted {
		r.skip(clean, "encrypted entry")
		return nil
	}
	if shouldSkip(clean) {
		r.skip(clean, "vendor, build or binary artefact")
		return nil
	}
	if r.seen[clean] {
		r.skip(clean, "duplicate path")
		return nil
	}
	r.candidates++
	if r.candidates > r.limits.MaxEntries {
		return ErrTooManyEntries
	}
	if declared > r.limits.MaxFileBytes {
		r.skip(clean, "file larger than the per-file limit")
		return nil
	}
	if declared > 0 && r.total+declared > r.limits.MaxTotalBytes {
		return ErrUncompressedTooLarge
	}

	body, reason := readBody(open, r.limits.MaxFileBytes)
	if reason != "" {
		r.skip(clean, reason)
		return nil
	}
	r.total += int64(len(body))
	if r.total > r.limits.MaxTotalBytes {
		return ErrUncompressedTooLarge
	}
	if bytes.IndexByte(body, 0) >= 0 {
		r.skip(clean, "binary content")
		return nil
	}
	if !utf8.Valid(body) {
		r.skip(clean, "not UTF-8 text")
		return nil
	}
	sum := sha1.Sum(body)
	r.files = append(r.files, File{
		Path:    clean,
		SHA:     hex.EncodeToString(sum[:]),
		Content: string(body),
		Size:    len(body),
	})
	r.seen[clean] = true
	return nil
}

func (r *reader) finish(filename string) Result {
	result := Result{
		Files:      dropImplicitDirectories(r.files),
		Skipped:    r.skipped,
		TotalBytes: 0,
	}
	for _, f := range result.Files {
		result.TotalBytes += f.Size
	}
	if len(result.Files) == 0 {
		return result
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
	return result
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

func readBody(open func() (io.ReadCloser, error), maxBytes int64) ([]byte, string) {
	rc, err := open()
	if err != nil {
		return nil, "unreadable entry"
	}
	defer rc.Close()
	// Read one byte past the limit so a lying header cannot truncate silently.
	body, err := io.ReadAll(io.LimitReader(rc, maxBytes+1))
	if err != nil {
		return nil, "read failed"
	}
	if int64(len(body)) > maxBytes {
		return nil, "file larger than the per-file limit"
	}
	return body, ""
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
	// Drop a known container suffix. GitHub tarballs add ".tar.gz" to the name.
	lower := strings.ToLower(base)
	for _, suffix := range []string{".tar.gz", ".tgz", ".tar", ".zip"} {
		if strings.HasSuffix(lower, suffix) {
			base = base[:len(base)-len(suffix)]
			break
		}
	}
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
