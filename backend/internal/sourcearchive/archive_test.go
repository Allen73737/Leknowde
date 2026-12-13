package sourcearchive

import (
	"archive/zip"
	"bytes"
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
