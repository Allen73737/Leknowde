"use client";

import Editor, { type BeforeMount, type OnMount } from "@monaco-editor/react";
import { useEffect, useRef, useState } from "react";

const languageMap: Record<string, string> = {
  TypeScript: "typescript",
  JavaScript: "javascript",
  Go: "go",
  Python: "python",
  Rust: "rust",
  Java: "java",
  Kotlin: "kotlin",
  Ruby: "ruby",
  PHP: "php",
  "C#": "csharp",
  C: "c",
  "C++": "cpp",
  Swift: "swift",
  Scala: "scala",
  SQL: "sql",
  Markdown: "markdown",
  JSON: "json",
  YAML: "yaml",
  HTML: "html",
  CSS: "css",
  Shell: "shell",
  Protobuf: "protobuf",
  Terraform: "hcl",
  Config: "ini",
};

export function monacoLanguage(language: string): string {
  return languageMap[language] ?? "plaintext";
}

export function MonacoCode({
  value,
  language,
  path,
  height = "560px",
  focusLine,
  focusEndLine,
  wordWrap = false,
}: {
  value: string;
  language: string;
  path: string;
  height?: string;
  focusLine?: number;
  focusEndLine?: number;
  wordWrap?: boolean;
}) {
  const [theme, setTheme] = useState<"leknowde-dark" | "leknowde-light">("leknowde-dark");
  const editorRef = useRef<Parameters<OnMount>[0] | null>(null);
  const focusRef = useRef<{ line?: number; end?: number }>({ line: focusLine, end: focusEndLine });

  const applyFocus = (editor: Parameters<OnMount>[0]) => {
    const { line, end } = focusRef.current;
    if (!line) return;
    const endLine = end && end >= line ? end : line;
    editor.revealLineInCenter(line);
    editor.setSelection({
      startLineNumber: line,
      startColumn: 1,
      endLineNumber: endLine,
      endColumn: 1,
    });
  };

  useEffect(() => {
    focusRef.current = { line: focusLine, end: focusEndLine };
    if (editorRef.current) applyFocus(editorRef.current);
    // applyFocus only reads refs and the stable editor handle.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusLine, focusEndLine]);

  useEffect(() => {
    function sync() {
      const current = document.documentElement.getAttribute("data-theme");
      setTheme(current === "light" ? "leknowde-light" : "leknowde-dark");
    }
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => observer.disconnect();
  }, []);

  const beforeMount: BeforeMount = (monaco) => {
    monaco.editor.defineTheme("leknowde-dark", {
      base: "vs-dark",
      inherit: true,
      rules: [
        { token: "comment", foreground: "77847B", fontStyle: "italic" },
        { token: "keyword", foreground: "A0B8A8" },
        { token: "string", foreground: "C2AA70" },
        { token: "number", foreground: "C2AA70" },
        { token: "type", foreground: "9DBBA8" },
        { token: "type.identifier", foreground: "9DBBA8" },
        { token: "identifier", foreground: "EAEDE7" },
        { token: "delimiter", foreground: "A5B0A6" },
        { token: "tag", foreground: "A0B8A8" },
        { token: "attribute.name", foreground: "C2AA70" },
      ],
      colors: {
        "editor.background": "#19211E",
        "editor.foreground": "#EAEDE7",
        "editorLineNumber.foreground": "#7F8C82",
        "editorLineNumber.activeForeground": "#A5B0A6",
        "editor.selectionBackground": "#35413B",
        "editor.inactiveSelectionBackground": "#2B3732",
        "editor.lineHighlightBackground": "#202A27",
        "editorCursor.foreground": "#A0B8A8",
        "editorIndentGuide.background1": "#26312C",
        "editorIndentGuide.activeBackground1": "#35413B",
        "editorBracketHighlight.foreground1": "#A5B0A6",
        "editorBracketHighlight.foreground2": "#A5B0A6",
        "editorBracketHighlight.foreground3": "#A5B0A6",
        "editorBracketHighlight.foreground4": "#A5B0A6",
        "editorBracketHighlight.foreground5": "#A5B0A6",
        "editorBracketHighlight.foreground6": "#A5B0A6",
        "editorWidget.background": "#202A27",
        "editorWidget.border": "#35413B",
        "scrollbarSlider.background": "#35413B80",
        "scrollbarSlider.hoverBackground": "#77847B80",
      },
    });
    monaco.editor.defineTheme("leknowde-light", {
      base: "vs",
      inherit: true,
      rules: [
        { token: "comment", foreground: "55705F", fontStyle: "italic" },
        { token: "keyword", foreground: "55705F" },
        { token: "string", foreground: "7A6229" },
        { token: "number", foreground: "7A6229" },
        { token: "type", foreground: "437057" },
        { token: "type.identifier", foreground: "437057" },
        { token: "identifier", foreground: "18201C" },
      ],
      colors: {
        "editor.background": "#F5F6F1",
        "editor.foreground": "#18201C",
        "editorLineNumber.foreground": "#5E6B62",
        "editorLineNumber.activeForeground": "#4B584F",
        "editor.selectionBackground": "#D7E0D6",
        "editor.lineHighlightBackground": "#EAEDE7",
        "editorCursor.foreground": "#415740",
        "editorIndentGuide.background1": "#DDE5DC",
        "editorBracketHighlight.foreground1": "#3E5B47",
        "editorBracketHighlight.foreground2": "#3E5B47",
        "editorBracketHighlight.foreground3": "#3E5B47",
        "editorBracketHighlight.foreground4": "#3E5B47",
        "editorBracketHighlight.foreground5": "#3E5B47",
        "editorBracketHighlight.foreground6": "#3E5B47",
      },
    });
  };

  const onMount: OnMount = (editor) => {
    editorRef.current = editor;
    applyFocus(editor);
  };

  return (
    <Editor
      height={height}
      path={path}
      language={monacoLanguage(language)}
      value={value}
      theme={theme}
      beforeMount={beforeMount}
      onMount={onMount}
      loading={
        <div className="flex h-full items-center justify-center bg-shell font-mono text-[0.8125rem] text-faint">
          Loading source viewer…
        </div>
      }
      options={{
        readOnly: true,
        domReadOnly: true,
        minimap: { enabled: false },
        fontSize: 14,
        lineHeight: 23,
        fontFamily: "var(--font-plex-mono), IBM Plex Mono, monospace",
        scrollBeyondLastLine: false,
        smoothScrolling: true,
        renderLineHighlight: "line",
        padding: { top: 12, bottom: 12 },
        wordWrap: wordWrap ? "on" : "off",
        automaticLayout: true,
        contextmenu: false,
        folding: true,
        glyphMargin: false,
        lineNumbersMinChars: 3,
        // Colourised bracket pairs introduce extra hues and a low-contrast
        // green token in the light theme; the palette stays single-accent.
        bracketPairColorization: { enabled: false },
        guides: { bracketPairs: false },
      }}
    />
  );
}
