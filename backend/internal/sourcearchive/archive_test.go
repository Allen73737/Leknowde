package sourcearchive

import (
	"archive/tar"
	"archive/zip"
	"bytes"
	"compress/gzip"
	"errors"
	"testing"
)

func buildZip(t *testing.T, entries map[string][]byte) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for name, body := range entries {
		w, err := zw.Create(name)
		if err != nil {
			t.Fatalf("create entry %q: %v", name, err)
		}
		if _, err := w.Write(body); err != nil {
			t.Fatalf("write entry %q: %v", name, err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatalf("close zip: %v", err)
	}
	return buf.Bytes()
}

func paths(files []File) []string {
	out := make([]string, 0, len(files))
	for _, f := range files {
		out = append(out, f.Path)
	}
	return out
}

func TestReadZipExtractsTextAndSkipsUnsafeEntries(t *testing.T) {
	data := buildZip(t, map[string][]byte{
		"app/main.go":            []byte("package main\n\nfunc main() {}\n"),
		"app/../escape.go":       []byte("package escape\n"),
		"/absolute/path.go":      []byte("package absolute\n"),
		"app/node_modules/x.js":  []byte("module.exports = 1\n"),
		"app/logo.png":           {0x89, 0x50, 0x4e, 0x47, 0x00, 0x01},
		"app/readme.md":          []byte("# Notes\n"),
		"app/duplicate/main.go":  []byte("package duplicate\n"),
		"app/duplicate/main.go2": []byte("package duplicate\n"),
	})
	res, err := ReadZip(data, "app.zip", Limits{})
	if err != nil {
		t.Fatalf("read zip: %v", err)
	}
	got := paths(res.Files)
	want := []string{"duplicate/main.go", "duplicate/main.go2", "main.go", "readme.md"}
	if len(got) != len(want) {
		t.Fatalf("files = %v, want %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("files = %v, want %v", got, want)
		}
	}
	if res.StrippedRoot != "app" {
		t.Fatalf("stripped root = %q, want app", res.StrippedRoot)
	}
	if res.Files[0].SHA == "" {
		t.Fatal("expected a content hash")
	}
	reasons := res.CountByReason()
	if reasons["unsafe path"] < 2 {
		t.Fatalf("expected unsafe paths to be skipped, got %v", reasons)
	}
	if reasons["binary content"]+reasons["vendor, build or binary artefact"] < 2 {
		t.Fatalf("expected the image and node_modules to be skipped, got %v", reasons)
	}
}

func TestReadZipKeepsGenuineTopLevelDirectory(t *testing.T) {
	data := buildZip(t, map[string][]byte{
		"src/main.go": []byte("package main\n"),
		"src/util.go": []byte("package main\n"),
	})
	res, err := ReadZip(data, "unrelated.zip", Limits{})
	if err != nil {
		t.Fatalf("read zip: %v", err)
	}
	if res.StrippedRoot != "" {
		t.Fatalf("stripped root = %q, want none", res.StrippedRoot)
	}
	if got := paths(res.Files); got[0] != "src/main.go" {
		t.Fatalf("paths = %v", got)
	}
}

func TestReadZipStripsGitHubStyleRoot(t *testing.T) {
	data := buildZip(t, map[string][]byte{
		"mineral-notes-main/server/auth.ts": []byte("export const a = 1;\n"),
		"mineral-notes-main/web/app.tsx":    []byte("export const b = 2;\n"),
	})
	res, err := ReadZip(data, "mineral-notes.zip", Limits{})
	if err != nil {
		t.Fatalf("read zip: %v", err)
	}
	if res.StrippedRoot != "mineral-notes-main" {
		t.Fatalf("stripped root = %q", res.StrippedRoot)
	}
	if got := paths(res.Files); got[0] != "server/auth.ts" || got[1] != "web/app.tsx" {
		t.Fatalf("paths = %v", got)
	}
}

func TestReadZipEnforcesLimits(t *testing.T) {
	many := map[string][]byte{}
	for i := 0; i < 6; i++ {
		many[string(rune('a'+i))+".go"] = []byte("package x\n")
	}
	if _, err := ReadZip(buildZip(t, many), "many.zip", Limits{MaxEntries: 3}); !errors.Is(err, ErrTooManyEntries) {
		t.Fatalf("err = %v, want ErrTooManyEntries", err)
	}

	big := buildZip(t, map[string][]byte{"big.go": bytes.Repeat([]byte("a"), 64)})
	if _, err := ReadZip(big, "big.zip", Limits{MaxFileBytes: 8}); err != nil {
		t.Fatalf("read zip: %v", err)
	}
	res, _ := ReadZip(big, "big.zip", Limits{MaxFileBytes: 8})
	if len(res.Files) != 0 {
		t.Fatalf("expected the oversized file to be skipped, got %v", paths(res.Files))
	}

	if _, err := ReadZip(buildZip(t, many), "many.zip", Limits{MaxTotalBytes: 8}); !errors.Is(err, ErrUncompressedTooLarge) {
		t.Fatalf("err = %v, want ErrUncompressedTooLarge", err)
	}
}

func TestReadZipDropsImplicitDirectories(t *testing.T) {
	data := buildZip(t, map[string][]byte{
		"pkg":         {},
		"pkg/main.go": []byte("package pkg\n"),
		"empty/":      {},
	})
	res, err := ReadZip(data, "bundle.zip", Limits{})
	if err != nil {
		t.Fatalf("read zip: %v", err)
	}
	got := paths(res.Files)
	if len(got) != 1 || got[0] != "pkg/main.go" {
		t.Fatalf("files = %v, want [pkg/main.go]", got)
	}
}

func TestReadZipRejectsNonZip(t *testing.T) {
	if _, err := ReadZip([]byte("not a zip"), "x.zip", Limits{}); !errors.Is(err, ErrInvalidArchive) {
		t.Fatalf("err = %v, want ErrInvalidArchive", err)
	}
}

func TestDominantLanguage(t *testing.T) {
	files := []File{{Path: "a.ts"}, {Path: "b.ts"}, {Path: "c.go"}, {Path: "readme.md"}}
	if got := DominantLanguage(files); got != "TypeScript" {
		t.Fatalf("language = %q, want TypeScript", got)
	}
}

func buildTar(t *testing.T, entries map[string][]byte, compress bool) []byte {
	t.Helper()
	var buf bytes.Buffer
	tw := tar.NewWriter(&buf)
	for name, body := range entries {
		if err := tw.WriteHeader(&tar.Header{Name: name, Mode: 0o644, Size: int64(len(body)), Typeflag: tar.TypeReg}); err != nil {
			t.Fatalf("tar header %q: %v", name, err)
		}
		if _, err := tw.Write(body); err != nil {
			t.Fatalf("tar body %q: %v", name, err)
		}
	}
	if err := tw.Close(); err != nil {
		t.Fatalf("close tar: %v", err)
	}
	if !compress {
		return buf.Bytes()
	}
	var out bytes.Buffer
	zw := gzip.NewWriter(&out)
	if _, err := zw.Write(buf.Bytes()); err != nil {
		t.Fatalf("gzip: %v", err)
	}
	if err := zw.Close(); err != nil {
		t.Fatalf("close gzip: %v", err)
	}
	return out.Bytes()
}

func TestReadArchiveAcceptsTarAndTarGz(t *testing.T) {
	entries := map[string][]byte{
		"mineral-notes-main/server/auth.ts": []byte("export const a = 1;\n"),
		"mineral-notes-main/web/App.tsx":    []byte("export const b = 2;\n"),
	}
	for _, compress := range []bool{false, true} {
		name := "mineral-notes.tar"
		if compress {
			name = "mineral-notes.tar.gz"
		}
		res, err := ReadArchive(buildTar(t, entries, compress), name, Limits{})
		if err != nil {
			t.Fatalf("%s: read archive: %v", name, err)
		}
		if res.StrippedRoot != "mineral-notes-main" {
			t.Fatalf("%s: stripped root = %q", name, res.StrippedRoot)
		}
		got := paths(res.Files)
		if len(got) != 2 || got[0] != "server/auth.ts" || got[1] != "web/App.tsx" {
			t.Fatalf("%s: files = %v", name, got)
		}
	}
}

func TestReadTarRejectsTraversalAndNonRegularEntries(t *testing.T) {
	data := buildTar(t, map[string][]byte{
		"../escape.go":      []byte("package escape\n"),
		"/absolute/evil.go": []byte("package evil\n"),
		"ok/real.ts":        []byte("export const ok = 1;\n"),
		"node_modules/x.js": []byte("module.exports = 1\n"),
	}, false)
	res, err := ReadArchive(data, "bundle.tar", Limits{})
	if err != nil {
		t.Fatalf("read tar: %v", err)
	}
	got := paths(res.Files)
	if len(got) != 1 || got[0] != "ok/real.ts" {
		t.Fatalf("files = %v, want [ok/real.ts]", got)
	}
	reasons := res.CountByReason()
	if reasons["unsafe path"] != 2 {
		t.Fatalf("unsafe paths = %d, want 2 (%v)", reasons["unsafe path"], reasons)
	}
}

func TestReadTarGzEnforcesExpansionLimit(t *testing.T) {
	data := buildTar(t, map[string][]byte{
		"a.go": bytes.Repeat([]byte("a"), 1024),
		"b.go": bytes.Repeat([]byte("b"), 1024),
	}, true)
	if _, err := ReadArchive(data, "big.tar.gz", Limits{MaxTotalBytes: 512}); !errors.Is(err, ErrUncompressedTooLarge) {
		t.Fatalf("err = %v, want ErrUncompressedTooLarge", err)
	}
}

func TestReadArchiveRejectsUnknownData(t *testing.T) {
	if _, err := ReadArchive([]byte("plain text, not an archive"), "notes.zip", Limits{}); !errors.Is(err, ErrInvalidArchive) {
		t.Fatalf("err = %v, want ErrInvalidArchive", err)
	}
}

func TestArchiveRootNameStripsContainerSuffix(t *testing.T) {
	cases := map[string]string{
		"mineral-notes.zip":         "mineral-notes",
		"mineral-notes.tar.gz":      "mineral-notes",
		"my.repo.tar":               "my.repo",
		"bundle.tgz":                "bundle",
		"repo-main.tar.gz":          "repo-main",
		"C:\\uploads\\snapshot.zip": "snapshot",
	}
	for filename, want := range cases {
		if got := archiveRootName(filename); got != want {
			t.Errorf("archiveRootName(%q) = %q, want %q", filename, got, want)
		}
	}
}
