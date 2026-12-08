"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Copy,
  Download,
  FileCode2,
  Folder,
  FolderOpen,
  MessageSquare,
  ScanSearch,
  Search,
  WrapText,
} from "lucide-react";

import { LogoLoader } from "@/components/brand/logo-loader";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/field";
import { useToast } from "@/components/ui/toast";
import { apiClient } from "@/lib/client-api";
import { cn, formatBytes, formatNumber, plural } from "@/lib/format";
import type { CodeFile, FileResponse, Symbol, TreeNode } from "@/lib/types";

const MonacoCode = dynamic(() => import("@/components/code/monaco-code").then((mod) => mod.MonacoCode), {
  ssr: false,
  loading: () => (
    <div className="flex h-[560px] items-center justify-center bg-shell font-mono text-[0.8125rem] text-faint">
      Loading source viewer…
    </div>
  ),
});

type Pane = "symbols" | "imports";

export function Explorer({
  repositoryID,
  tree,
  files,
  initialPath,
  initialLine,
}: {
  repositoryID: string;
  tree: TreeNode[];
  files: CodeFile[];
  initialPath?: string;
  initialLine?: number;
}) {
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(tree.filter((node) => node.type === "dir").map((node) => node.path)));
  const [selectedPath, setSelectedPath] = useState(initialPath ?? "");
  const [file, setFile] = useState<FileResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [focusLine, setFocusLine] = useState<number | undefined>();
  const [focusEndLine, setFocusEndLine] = useState<number | undefined>();
  const [wrap, setWrap] = useState(false);
  const [pane, setPane] = useState<Pane>("symbols");
  const [copied, setCopied] = useState("");
  const toast = useToast();

  const matchedFiles = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return [];
    return files.filter((candidate) => candidate.path.toLowerCase().includes(needle));
  }, [files, query]);

  const filteredFiles = useMemo(() => matchedFiles.slice(0, 120), [matchedFiles]);

  useEffect(() => {
    let remembered = "";
    try {
      remembered = localStorage.getItem(`lk-last-file:${repositoryID}`) ?? "";
    } catch {
      /* Storage is a preference; the first file is always a safe fallback. */
    }
    const deepLink =
      initialPath && files.some((candidate) => candidate.path === initialPath) ? initialPath : "";
    const resume =
      !deepLink && remembered && files.some((candidate) => candidate.path === remembered)
        ? remembered
        : "";
    const target = deepLink || resume || files.find((candidate) => !candidate.is_binary)?.path;
    if (target) void loadFile(target, target === initialPath ? initialLine : undefined);
    // The initial file is loaded once; later loads are user-driven.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function loadFile(path: string, line?: number) {
    setSelectedPath(path);
    try {
      localStorage.setItem(`lk-last-file:${repositoryID}`, path);
    } catch {
      /* Remembering the last file is a convenience, never required. */
    }
    if (typeof window !== "undefined") {
      const params = new URLSearchParams(window.location.search);
      params.set("path", path);
      if (line) params.set("line", String(line));
      else params.delete("line");
      window.history.replaceState(null, "", `${window.location.pathname}?${params.toString()}`);
    }
    setLoading(true);
    setError("");
    setFile(null);
    setFocusLine(line);
    setFocusEndLine(undefined);
    try {
      const result = await apiClient<FileResponse>(
        `/repositories/${repositoryID}/file?path=${encodeURIComponent(path)}`,
      );
      setFile(result);
      if (line) setFocusLine(line);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load this file.");
    } finally {
      setLoading(false);
    }
  }

  function toggle(path: string) {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }

  function allDirectories(nodes: TreeNode[], bucket: string[] = []): string[] {
    for (const node of nodes) {
      if (node.type === "dir") {
        bucket.push(node.path);
        if (node.children) allDirectories(node.children, bucket);
      }
    }
    return bucket;
  }

  async function copyValue(value: string, label: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(label);
      toast.push({ title: `${label} copied` });
      window.setTimeout(() => setCopied(""), 1800);
    } catch {
      toast.push({ tone: "danger", title: "Clipboard unavailable", description: "Select the text and copy it manually." });
    }
  }

  function downloadFile() {
    if (!file?.file.content) return;
    const blob = new Blob([file.file.content], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = selectedPath.split("/").pop() || "source.txt";
    link.click();
    URL.revokeObjectURL(url);
  }

  function renderNode(node: TreeNode, depth: number): React.ReactNode {
    if (node.type === "dir") {
      const open = expanded.has(node.path);
      return (
        <li key={node.path}>
          <button
            type="button"
            onClick={() => toggle(node.path)}
            className="tap-target flex w-full items-center gap-2 rounded-[6px] px-2 py-1.5 text-left text-[0.875rem] text-muted transition-colors hover:bg-raised/60 hover:text-ink"
            style={{ paddingLeft: `${depth * 12 + 8}px` }}
            aria-expanded={open}
          >
            {open ? (
              <ChevronDown className="h-3 w-3 shrink-0 text-faint" aria-hidden="true" />
            ) : (
              <ChevronRight className="h-3 w-3 shrink-0 text-faint" aria-hidden="true" />
            )}
            {open ? (
              <FolderOpen className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
            ) : (
              <Folder className="h-3.5 w-3.5 shrink-0 text-faint" aria-hidden="true" />
            )}
            <span className="truncate">{node.name}</span>
          </button>
          {open && node.children ? <ul>{node.children.map((child) => renderNode(child, depth + 1))}</ul> : null}
        </li>
      );
    }
    return (
      <li key={node.path}>
        <button
          type="button"
          onClick={() => loadFile(node.path)}
          className={cn(
            "tap-target flex w-full items-center gap-2 rounded-[6px] px-2 py-1.5 text-left text-[0.875rem] transition-colors hover:bg-raised/60 hover:text-ink",
            selectedPath === node.path ? "bg-raised text-ink" : "text-muted",
          )}
          style={{ paddingLeft: `${depth * 12 + 20}px` }}
        >
          <FileCode2 className={cn("h-3.5 w-3.5 shrink-0", selectedPath === node.path ? "text-accent" : "text-faint")} aria-hidden="true" />
          <span className="truncate">{node.name}</span>
        </button>
      </li>
    );
  }

  return (
    <div className="grid gap-2 lg:grid-cols-[272px_minmax(0,1fr)]">
      <aside className="overflow-hidden rounded-card border border-line bg-surface shadow-card lg:sticky lg:top-20 lg:flex lg:max-h-[calc(100vh-7rem)] lg:flex-col lg:self-start">
        <div className="shrink-0 border-b border-line p-2.5">
          <label className="relative block">
            <span className="sr-only">Filter files</span>
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" />
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={`Filter ${plural(files.length, "file")}`}
              className="h-10 pl-9 text-[0.875rem]"
            />
          </label>
        </div>
        <div className="max-h-[520px] overflow-y-auto p-1.5 lg:max-h-none lg:min-h-0 lg:flex-1">
          {query.trim() ? (
            filteredFiles.length === 0 ? (
              <p className="px-2 py-6 text-center text-[0.875rem] text-faint">No paths match.</p>
            ) : (
              <>
                <ul>
                  {filteredFiles.map((candidate) => (
                    <li key={candidate.path}>
                      <button
                        type="button"
                        onClick={() => loadFile(candidate.path)}
                        className={cn(
                          "tap-target flex w-full items-center gap-2 rounded-[6px] px-2 py-1.5 text-left font-mono text-[0.8125rem] transition-colors hover:bg-raised/60",
                          selectedPath === candidate.path ? "bg-raised text-ink" : "text-muted",
                        )}
                      >
                        <FileCode2 className="h-3.5 w-3.5 shrink-0 text-faint" aria-hidden="true" />
                        <span className="truncate">{candidate.path}</span>
                      </button>
                    </li>
                  ))}
                </ul>
                {matchedFiles.length > filteredFiles.length ? (
                  <p className="px-2 py-2 text-center text-[0.75rem] text-faint">
                    Showing {filteredFiles.length} of {matchedFiles.length} matches. Narrow the
                    filter to see the rest.
                  </p>
                ) : null}
              </>
            )
          ) : tree.length === 0 ? (
            <p className="px-2 py-6 text-center text-[0.875rem] text-faint">No indexed files.</p>
          ) : (
            <ul>{tree.map((node) => renderNode(node, 0))}</ul>
          )}
        </div>
        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-line px-2.5 py-1.5 font-mono text-[0.75rem] text-faint">
          <span>
            {files.length} {files.length === 1 ? "file" : "files"} · read-only
          </span>
          <span className="flex items-center gap-0.5">
            <button
              type="button"
              onClick={() => setExpanded(new Set(allDirectories(tree)))}
              className="tap-target inline-flex h-6 items-center gap-1 rounded-[4px] px-1.5 transition-colors hover:bg-raised hover:text-ink"
            >
              <ChevronsUpDown className="h-3 w-3" aria-hidden="true" /> Expand
            </button>
            <button
              type="button"
              onClick={() => setExpanded(new Set())}
              className="tap-target inline-flex h-6 items-center gap-1 rounded-[4px] px-1.5 transition-colors hover:bg-raised hover:text-ink"
            >
              <ChevronsDownUp className="h-3 w-3" aria-hidden="true" /> Collapse
            </button>
          </span>
        </div>
      </aside>

      <div className="min-w-0 space-y-3">
        <div className="overflow-hidden rounded-card border border-line bg-surface shadow-card">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
            <div className="min-w-0">
              <p className="truncate font-mono text-[0.9375rem] text-ink">{selectedPath || "Select a file"}</p>
              {file ? (
                <p className="mt-1 font-mono text-[0.8125rem] text-faint">
                  {file.file.language || "plain text"} · {formatNumber(file.file.line_count)} lines ·{" "}
                  {formatBytes(file.file.size)}
                </p>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center justify-end gap-1.5">
              {selectedPath ? (
                <>
                  <Link
                    href={`/app/repositories/${repositoryID}/explain?path=${encodeURIComponent(selectedPath)}`}
                    className="tap-target inline-flex h-7 items-center gap-1.5 rounded-[6px] border border-accent/40 bg-accent/10 px-2 text-[0.75rem] font-semibold text-accent transition-colors duration-150 hover:bg-accent/15"
                  >
                    <ScanSearch className="h-3 w-3" aria-hidden="true" />
                    Explain
                  </Link>
                  <button
                    type="button"
                    onClick={() => setWrap((value) => !value)}
                    aria-pressed={wrap}
                    title={wrap ? "Disable word wrap" : "Enable word wrap"}
                    className={cn(
                      "tap-target inline-flex h-7 items-center gap-1.5 rounded-[6px] border px-2 text-[0.75rem] font-medium transition-colors duration-150",
                      wrap
                        ? "border-accent/40 bg-accent/10 text-accent"
                        : "border-line bg-canvas text-muted hover:border-line-strong hover:text-ink",
                    )}
                  >
                    <WrapText className="h-3 w-3" aria-hidden="true" />
                    Wrap
                  </button>
                  <button
                    type="button"
                    onClick={downloadFile}
                    disabled={!file?.file.content}
                    title="Download this file"
                    className="tap-target inline-flex h-7 items-center gap-1.5 rounded-[6px] border border-line bg-canvas px-2 text-[0.75rem] font-medium text-muted transition-colors duration-150 hover:border-line-strong hover:text-ink disabled:opacity-40"
                  >
                    <Download className="h-3 w-3" aria-hidden="true" />
                    Save
                  </button>
                  <button
                    type="button"
                    onClick={() => void copyValue(selectedPath, "Path")}
                    className="tap-target inline-flex h-7 items-center gap-1.5 rounded-[6px] border border-line bg-canvas px-2 text-[0.75rem] font-medium text-muted transition-colors duration-150 hover:border-line-strong hover:text-ink"
                  >
                    {copied === "Path" ? <Check className="h-3 w-3 text-success" aria-hidden="true" /> : <Copy className="h-3 w-3 text-faint" aria-hidden="true" />}
                    Path
                  </button>
                  {file?.file.content ? (
                    <button
                      type="button"
                      onClick={() => void copyValue(file.file.content ?? "", "Contents")}
                      className="tap-target inline-flex h-7 items-center gap-1.5 rounded-[6px] border border-line bg-canvas px-2 text-[0.75rem] font-medium text-muted transition-colors duration-150 hover:border-line-strong hover:text-ink"
                    >
                      {copied === "Contents" ? <Check className="h-3 w-3 text-success" aria-hidden="true" /> : <Copy className="h-3 w-3 text-faint" aria-hidden="true" />}
                      Contents
                    </button>
                  ) : null}
                  <Link
                    href={`/app/repositories/${repositoryID}/assistant?q=${encodeURIComponent(`Explain ${selectedPath} and what depends on it.`)}`}
                    className="tap-target inline-flex h-7 items-center gap-1.5 rounded-[6px] border border-line bg-canvas px-2 text-[0.75rem] font-medium text-muted transition-colors duration-150 hover:border-line-strong hover:text-ink"
                  >
                    <MessageSquare className="h-3 w-3 text-faint" aria-hidden="true" />
                    Ask
                  </Link>
                </>
              ) : null}
              {file?.symbols.length ? (
                <Badge tone="accent">
                  {file.symbols.length} {file.symbols.length === 1 ? "symbol" : "symbols"}
                </Badge>
              ) : null}
              {file?.dependencies.length ? (
                <Badge>
                  {file.dependencies.length} {file.dependencies.length === 1 ? "edge" : "edges"}
                </Badge>
              ) : null}
            </div>
          </div>
          {loading ? (
            <div
              className="flex items-center justify-center gap-2.5 bg-shell text-[0.875rem] text-faint"
              style={{ height: "clamp(360px, 62vh, 680px)" }}
            >
              <LogoLoader size={18} decorative /> Loading file…
            </div>
          ) : error ? (
            <div
              className="flex flex-col items-center justify-center gap-2 px-6 text-center"
              style={{ height: "clamp(360px, 62vh, 680px)" }}
            >
              <AlertTriangle className="h-4 w-4 text-danger" aria-hidden="true" />
              <p className="text-[0.875rem] text-danger">{error}</p>
            </div>
          ) : file ? (
            <MonacoCode
              value={file.file.content ?? ""}
              language={file.file.language}
              path={`${repositoryID}/${file.file.path}`}
              height="clamp(360px, 62vh, 680px)"
              focusLine={focusLine}
              focusEndLine={focusEndLine}
              wordWrap={wrap}
            />
          ) : (
            <div
              className="flex items-center justify-center text-[0.875rem] text-faint"
              style={{ height: "clamp(360px, 62vh, 680px)" }}
            >
              Choose a file from the tree.
            </div>
          )}
          {file ? (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-2 font-mono text-[0.75rem] text-faint">
              <span>
                {file.symbols.length} symbols · {file.dependencies.length} resolved edges ·{" "}
                {formatNumber(file.file.line_count)} lines
              </span>
              <span className="hidden sm:inline">Ctrl/⌘F searches within the file</span>
            </div>
          ) : null}
        </div>

        {file ? (
          <div className="overflow-hidden rounded-card border border-line bg-surface shadow-card">
            <div className="flex items-center gap-1 border-b border-line px-2 py-2">
              {(["symbols", "imports"] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => setPane(value)}
                  className={cn(
                    "rounded-lg px-3 py-1.5 text-[0.875rem] font-medium capitalize transition-colors",
                    pane === value ? "bg-raised text-ink" : "text-muted hover:text-ink",
                  )}
                >
                  {value}
                  <span className="ml-1.5 font-mono text-[0.75rem] text-faint">
                    {value === "symbols" ? file.symbols.length : file.dependencies.length}
                  </span>
                </button>
              ))}
            </div>
            {pane === "symbols" ? (
              file.symbols.length === 0 ? (
                <p className="px-4 py-6 text-[0.875rem] text-faint">No symbols were extracted from this file.</p>
              ) : (
                <ul className="divide-y divide-line">
                  {file.symbols.map((symbol: Symbol) => (
                    <li key={symbol.id}>
                      <button
                        type="button"
                        onClick={() => {
                          setFocusLine(symbol.start_line);
                          setFocusEndLine(symbol.end_line);
                        }}
                        className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors hover:bg-raised/50"
                      >
                        <span className="flex min-w-0 items-center gap-2.5">
                          <Badge tone={symbol.exported ? "accent" : "neutral"}>{symbol.kind}</Badge>
                          <span className="truncate font-mono text-[0.875rem] text-ink">{symbol.qualified_name || symbol.name}</span>
                        </span>
                        <span className="shrink-0 font-mono text-[0.75rem] text-faint">
                          {symbol.start_line}–{symbol.end_line}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )
            ) : file.dependencies.length === 0 ? (
              <p className="px-4 py-6 text-[0.875rem] text-faint">
                No resolved import edges for this file. External packages are not represented as graph nodes.
              </p>
            ) : (
              <ul className="divide-y divide-line">
                {file.dependencies.map((dependency, index) => (
                  <li key={`${dependency.counterpart}-${index}`} className="flex items-center justify-between gap-3 px-4 py-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <Badge>{dependency.relation}</Badge>
                        <span className="text-[0.75rem] text-faint">{dependency.direction}</span>
                      </div>
                      <p className="mt-1 truncate font-mono text-[0.75rem] text-muted">{dependency.counterpart_label || dependency.counterpart}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        if (dependency.is_file) void loadFile(dependency.counterpart.replace(/^file:/, ""), dependency.line || undefined);
                      }}
                      disabled={!dependency.is_file}
                      className="shrink-0 text-[0.75rem] text-accent hover:underline disabled:text-faint disabled:no-underline"
                    >
                      {dependency.is_file ? "Open file" : "Not a file"}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}
