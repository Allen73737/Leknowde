"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  ClipboardList,
  Copy,
  FileCode2,
  FileDown,
  Info,
  ListTree,
  Loader2,
  MessageSquare,
  Pin,
  ScanSearch,
  Search,
  Sparkles,
  Trash2,
  Waypoints,
} from "lucide-react";

import { Markdown } from "@/components/ui/markdown";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, EmptyState, MetricBand } from "@/components/ui/card";
import { Input } from "@/components/ui/field";
import { useToast } from "@/components/ui/toast";
import { apiClient, apiDelete, apiPost } from "@/lib/client-api";
import { buildExplanationPdf } from "@/lib/explain-pdf";
import { cn, formatBytes, formatNumber, plural } from "@/lib/format";
import type {
  CodeExplainCall,
  CodeExplainEdge,
  CodeExplainSymbol,
  CodeExplanation,
  CodeFile,
  CodeNarrativeResponse,
  FileResponse,
  PinnedExplanation,
} from "@/lib/types";

const MonacoCode = dynamic(() => import("@/components/code/monaco-code").then((mod) => mod.MonacoCode), {
  ssr: false,
  loading: () => (
    <div className="flex h-[320px] items-center justify-center bg-shell font-mono text-[0.8125rem] text-faint">
      Loading excerpt…
    </div>
  ),
});

const severityTone: Record<string, "danger" | "warning" | "neutral" | "accent"> = {
  critical: "danger",
  high: "danger",
  medium: "warning",
  low: "accent",
  info: "neutral",
};

/**
 * Renders the explanation as Markdown for pasting into a review, ticket or
 * doc. Everything comes from the same response the screen renders, so the
 * export cannot claim more than the deterministic model does.
 */
function toMarkdown(
  exp: CodeExplanation,
  references: CodeExplainCall[],
  narrative?: CodeNarrativeResponse | null,
): string {
  const lines: string[] = [];
  const symbol = exp.symbol;
  lines.push(`# ${exp.file.path}${symbol ? ` · ${symbol.name}` : ""}`);
  lines.push("");
  lines.push(
    `> ${exp.notice}`,
  );
  lines.push("");
  lines.push(
    `**${exp.file.language || "plain text"}** · ${exp.file.line_count} lines · ${formatBytes(exp.file.size)} · sha \`${(exp.file.content_sha || "unknown").slice(0, 10)}\``,
  );
  lines.push("");
  lines.push("## Metrics");
  lines.push("");
  lines.push("| Metric | Value |");
  lines.push("| --- | --- |");
  lines.push(`| Symbols | ${exp.metrics.symbols} (${exp.metrics.exported_symbols} exported) |`);
  lines.push(`| Imports | ${exp.metrics.imports} |`);
  lines.push(`| Dependents | ${exp.metrics.dependents} |`);
  lines.push(`| Calls | ${exp.metrics.calls_in} in · ${exp.metrics.calls_out} out |`);
  lines.push(`| Findings | ${exp.metrics.findings} |`);
  lines.push("");
  lines.push("## Summary");
  lines.push("");
  for (const sentence of exp.summary) lines.push(`- ${sentence}`);
  if (exp.summary.length === 0) lines.push("- No summary statements were derived.");
  lines.push("");
  if (exp.structure.length > 0) {
    lines.push("## Structure");
    lines.push("");
    lines.push("| Kind | Symbol | Lines | Exported |");
    lines.push("| --- | --- | --- | --- |");
    for (const item of exp.structure) {
      lines.push(
        `| ${item.kind} | \`${item.qualified_name || item.name}\` | ${item.start_line}–${item.end_line} | ${item.exported ? "yes" : "no"} |`,
      );
    }
    lines.push("");
  }
  const edgeSection = (title: string, edges: CodeExplainEdge[]) => {
    if (edges.length === 0) return;
    lines.push(`## ${title}`);
    lines.push("");
    for (const edge of edges) lines.push(`- \`${edge.path}\` (${edge.relation}, line ${edge.line})`);
    lines.push("");
  };
  edgeSection("Imports", exp.imports);
  edgeSection("Imported by", exp.dependents);
  if (references.length > 0) {
    lines.push(`## References${symbol ? ` for ${symbol.name}` : ""}`);
    lines.push("");
    for (const call of references.slice(0, 40)) {
      lines.push(`- ${call.from_label} → ${call.to_label} · \`${call.from_file_path}\` line ${call.line}`);
    }
    if (references.length > 40) lines.push(`- …${references.length - 40} more edges`);
    lines.push("");
  }
  if (exp.risks.length > 0) {
    lines.push("## Review leads");
    lines.push("");
    for (const risk of exp.risks) lines.push(`- **${risk.severity}** ${risk.label} — ${risk.detail}`);
    lines.push("");
  }
  if (exp.findings.length > 0) {
    lines.push("## Static findings");
    lines.push("");
    for (const finding of exp.findings) {
      lines.push(`- **${finding.severity}** ${finding.title} (lines ${finding.start_line}–${finding.end_line})`);
    }
    lines.push("");
  }
  if (exp.evidence.length > 0) {
    lines.push("## Evidence");
    lines.push("");
    for (const item of exp.evidence) {
      lines.push(`- \`${item.path}\` lines ${item.start_line}–${item.end_line} — ${item.reason}`);
    }
    lines.push("");
  }
  if (exp.limits.length > 0) {
    lines.push("## Limits");
    lines.push("");
    for (const limit of exp.limits) lines.push(`- ${limit}`);
    lines.push("");
  }
  if (narrative?.answer) {
    lines.push(`## Narrative (${narrative.mode})`);
    lines.push("");
    if (narrative.notice) {
      lines.push(`> ${narrative.notice}`);
      lines.push("");
    }
    lines.push(narrative.answer.trim());
    lines.push("");
  }
  return lines.join("\n");
}

/*
 * The API contract is "arrays", but a stored pin or an older server build can
 * still hand back null for a list that happens to be empty. Normalise at the
 * boundary so every render path can map without a guard.
 */
function normaliseExplanation(exp: CodeExplanation): CodeExplanation {
  return {
    ...exp,
    summary: exp.summary ?? [],
    structure: exp.structure ?? [],
    imports: exp.imports ?? [],
    dependents: exp.dependents ?? [],
    references: exp.references ?? [],
    findings: exp.findings ?? [],
    risks: exp.risks ?? [],
    evidence: exp.evidence ?? [],
    limits: exp.limits ?? [],
  };
}

export function CodeExplainer({
  repositoryID,
  repositoryName,
  files,
  initialPath,
  initialSymbol,
}: {
  repositoryID: string;
  repositoryName?: string;
  files: CodeFile[];
  initialPath?: string;
  initialSymbol?: string;
}) {
  const [query, setQuery] = useState("");
  const [path, setPath] = useState(initialPath ?? "");
  const [symbolKey, setSymbolKey] = useState(initialSymbol ?? "");
  const [explanation, setExplanation] = useState<CodeExplanation | null>(null);
  const [content, setContent] = useState("");
  const [language, setLanguage] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState("");
  const [pdfBusy, setPdfBusy] = useState(false);
  const [narrative, setNarrative] = useState<CodeNarrativeResponse | null>(null);
  const [narrativeLoading, setNarrativeLoading] = useState(false);
  const [focus, setFocus] = useState<{ start: number; end: number } | null>(null);
  const [refScope, setRefScope] = useState<"symbol" | "file">("symbol");
  const [pins, setPins] = useState<PinnedExplanation[]>([]);
  const [pinnedView, setPinnedView] = useState<PinnedExplanation | null>(null);
  const [pinBusy, setPinBusy] = useState(false);
  const toast = useToast();
  const contentPath = useRef("");
  const excerptRef = useRef<HTMLDivElement | null>(null);

  const matched = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return files;
    return files.filter((file) => file.path.toLowerCase().includes(needle));
  }, [files, query]);

  const filtered = useMemo(() => matched.slice(0, 300), [matched]);

  const syncURL = useCallback((nextPath: string, nextSymbol: string) => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    params.set("path", nextPath);
    if (nextSymbol) params.set("symbol", nextSymbol);
    else params.delete("symbol");
    params.delete("pin");
    window.history.replaceState(null, "", `${window.location.pathname}?${params.toString()}`);
  }, []);

  const loadContent = useCallback(
    async (target: string) => {
      if (contentPath.current === target) return;
      const result = await apiClient<FileResponse>(
        `/repositories/${repositoryID}/file?path=${encodeURIComponent(target)}`,
      );
      contentPath.current = target;
      setContent(result.file.content ?? "");
      setLanguage(result.file.language);
    },
    [repositoryID],
  );

  const explain = useCallback(
    async (target: string, symbol: string) => {
      setLoading(true);
      setError("");
      setNarrative(null);
      setPinnedView(null);
      try {
        const query = new URLSearchParams({ path: target });
        if (symbol) query.set("symbol", symbol);
        const [result] = await Promise.all([
          apiClient<CodeExplanation>(`/repositories/${repositoryID}/explain?${query.toString()}`),
          loadContent(target),
        ]);
        setExplanation(normaliseExplanation(result));
        const selected = result.symbol;
        if (selected) setFocus({ start: selected.start_line, end: selected.end_line });
        else setFocus({ start: 1, end: Math.min(result.file.line_count || 80, 120) });
      } catch (cause) {
        setExplanation(null);
        setError(cause instanceof Error ? cause.message : "Could not explain this file.");
      } finally {
        setLoading(false);
      }
    },
    [loadContent, repositoryID],
  );

  const loadPins = useCallback(async () => {
    try {
      const result = await apiClient<{ pins: PinnedExplanation[] }>(`/repositories/${repositoryID}/explanations`);
      setPins(result.pins ?? []);
      return result.pins ?? [];
    } catch {
      /* Pins are an aid; a failed list must not block the live explanation. */
      return [];
    }
  }, [repositoryID]);

  const openPinByID = useCallback(
    async (pinID: string) => {
      setLoading(true);
      setError("");
      try {
        const result = await apiClient<{ pin: PinnedExplanation }>(`/repositories/${repositoryID}/explanations/${pinID}`);
        const stored = result.pin;
        if (!stored.payload) throw new Error("This snapshot has no stored payload.");
        const parsed = normaliseExplanation(JSON.parse(stored.payload) as CodeExplanation);
        setExplanation(parsed);
        setPinnedView(stored);
        setNarrative(null);
        setPath(parsed.file.path);
        setSymbolKey(parsed.symbol ? parsed.symbol.qualified_name || parsed.symbol.name : "");
        setFocus(
          parsed.symbol
            ? { start: parsed.symbol.start_line, end: parsed.symbol.end_line }
            : { start: 1, end: Math.min(parsed.file.line_count || 80, 120) },
        );
        const params = new URLSearchParams(window.location.search);
        params.set("pin", stored.id);
        window.history.replaceState(null, "", `${window.location.pathname}?${params.toString()}`);
        /* Keep the excerpt mounted when the pin points at the file already open:
           a needless reset collapses the editor and shifts the reader's scroll. */
        if (contentPath.current !== parsed.file.path) {
          contentPath.current = "";
          setContent("");
          try {
            await loadContent(parsed.file.path);
          } catch {
            /* The file may have been deleted; the snapshot still stands alone. */
          }
        }
      } catch (cause) {
        setExplanation(null);
        setError(cause instanceof Error ? cause.message : "Could not open the pinned explanation.");
      } finally {
        setLoading(false);
      }
    },
    [loadContent, repositoryID],
  );

  async function pinCurrent() {
    if (!explanation || pinBusy) return;
    setPinBusy(true);
    const symbol = explanation.symbol
      ? symbolKey || explanation.symbol.qualified_name || explanation.symbol.name
      : "";
    try {
      const result = await apiPost<{ pin: PinnedExplanation }>(`/repositories/${repositoryID}/explanations`, {
        path: explanation.file.path,
        symbol,
      });
      await loadPins();
      toast.push({
        tone: "success",
        title: "Snapshot pinned",
        description: `${explanation.file.path}${symbol ? ` · ${symbol}` : ""} is stored at sha ${(result.pin.content_sha || "").slice(0, 10)}.`,
      });
    } catch (cause) {
      toast.push({
        tone: "danger",
        title: "Could not pin this explanation",
        description: cause instanceof Error ? cause.message : undefined,
      });
    } finally {
      setPinBusy(false);
    }
  }

  async function unpin(pin: PinnedExplanation) {
    try {
      await apiDelete(`/repositories/${repositoryID}/explanations/${pin.id}`);
      setPins((current) => current.filter((item) => item.id !== pin.id));
      if (pinnedView?.id === pin.id) {
        /* The open record is gone; fall back to the live derivation if it exists. */
        await choosePath(pin.file_path, pin.symbol);
      }
      toast.push({ tone: "success", title: "Pin removed", description: pin.title });
    } catch (cause) {
      toast.push({
        tone: "danger",
        title: "Could not remove the pin",
        description: cause instanceof Error ? cause.message : undefined,
      });
    }
  }

  useEffect(() => {
    void loadPins();
  }, [loadPins]);

  useEffect(() => {
    const pinID = new URLSearchParams(window.location.search).get("pin");
    if (pinID) {
      void openPinByID(pinID);
      return;
    }
    const target =
      initialPath && files.some((file) => file.path === initialPath)
        ? initialPath
        : files.find((file) => !file.is_binary)?.path;
    if (!target) {
      setLoading(false);
      return;
    }
    setPath(target);
    setSymbolKey(initialPath === target ? initialSymbol ?? "" : "");
    void explain(target, initialPath === target ? initialSymbol ?? "" : "");
    // Initial selection only; later changes are user driven.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function choosePath(target: string, symbol = "") {
    setPath(target);
    setSymbolKey(symbol);
    setRefScope("symbol");
    syncURL(target, symbol);
    if (target !== contentPath.current) setContent("");
    await explain(target, symbol);
  }

  async function chooseSymbol(symbol: CodeExplainSymbol) {
    const key = symbol.qualified_name || symbol.name;
    setSymbolKey(key);
    setRefScope("symbol");
    setPinnedView(null);
    setFocus({ start: symbol.start_line, end: symbol.end_line });
    syncURL(path, key);
    setNarrative(null);
    try {
      const query = new URLSearchParams({ path, symbol: key });
      const result = await apiClient<CodeExplanation>(`/repositories/${repositoryID}/explain?${query.toString()}`);
      setExplanation(result);
    } catch (cause) {
      toast.push({
        tone: "danger",
        title: "Could not load symbol detail",
        description: cause instanceof Error ? cause.message : undefined,
      });
    }
  }

  const symbolIndex =
    explanation?.structure.findIndex(
      (item) => item.qualified_name === symbolKey || item.name === symbolKey || item.id === symbolKey,
    ) ?? -1;

  /** Walks the file's symbol list in reading order, wrapping at both ends. */
  function stepSymbol(delta: number) {
    if (!explanation || explanation.structure.length === 0) return;
    const total = explanation.structure.length;
    const next = symbolIndex < 0 ? 0 : (symbolIndex + delta + total) % total;
    const target = explanation.structure[next];
    if (target) void chooseSymbol(target);
  }

  function focusRange(start: number, end: number) {
    setFocus({ start, end });
    const node = excerptRef.current;
    if (!node) return;
    const reduce =
      typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    node.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "center" });
  }

  async function copyValue(value: string, label: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(label);
      window.setTimeout(() => setCopied(""), 1800);
    } catch {
      toast.push({ tone: "danger", title: "Clipboard unavailable", description: "Select the text and copy it manually." });
    }
  }

  function exportName(extension: string) {
    const slug = (value: string) =>
      value
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 64);
    const base = slug(path.split("/").pop() || "file");
    const suffix = symbolKey ? `-${slug(symbolKey.split(".").pop() || symbolKey)}` : "";
    return `leknowde-${base}${suffix}.${extension}`;
  }

  function save(blob: Blob, filename: string) {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  function downloadMarkdown() {
    if (!explanation) return;
    const filename = exportName("md");
    save(new Blob([toMarkdown(explanation, references, narrative)], { type: "text/markdown;charset=utf-8" }), filename);
    toast.push({ tone: "success", title: "Markdown saved", description: filename });
  }

  async function downloadPdf() {
    if (!explanation || pdfBusy) return;
    setPdfBusy(true);
    const filename = exportName("pdf");
    try {
      const bytes = await buildExplanationPdf({ explanation, references, narrative, repositoryName });
      const payload = new Uint8Array(bytes.byteLength);
      payload.set(bytes);
      save(new Blob([payload], { type: "application/pdf" }), filename);
      toast.push({
        tone: "success",
        title: "PDF saved",
        description: `${filename} — generated from the same deterministic payload, no language model.`,
      });
    } catch (cause) {
      toast.push({
        tone: "danger",
        title: "PDF export failed",
        description: cause instanceof Error ? cause.message : "The document could not be rendered.",
      });
    } finally {
      setPdfBusy(false);
    }
  }

  async function generateNarrative() {
    if (!explanation) return;
    setNarrativeLoading(true);
    try {
      const result = await apiClient<CodeNarrativeResponse>(
        `/repositories/${repositoryID}/explain/narrative`,
        {
          method: "POST",
          body: JSON.stringify({ path, symbol: symbolKey || undefined }),
        },
      );
      setNarrative(result);
    } catch (cause) {
      toast.push({
        tone: "danger",
        title: "Narrative unavailable",
        description: cause instanceof Error ? cause.message : "The explainer service did not answer.",
      });
    } finally {
      setNarrativeLoading(false);
    }
  }

  const metrics = explanation?.metrics;
  const currentSymbol = explanation?.symbol
    ? symbolKey || explanation.symbol.qualified_name || explanation.symbol.name
    : "";
  const alreadyPinned = Boolean(
    explanation &&
      pins.some(
        (pin) =>
          pin.file_path === explanation.file.path &&
          pin.symbol === currentSymbol &&
          pin.content_sha === explanation.file.content_sha,
      ),
  );

  /*
   * The API returns every call edge touching the file. When one symbol is
   * selected, narrow to the edges that name it so "who calls this" answers the
   * question the reader actually asked. The toggle restores the file view.
   */
  const references = useMemo(() => {
    if (!explanation) return [];
    const selected = explanation.symbol;
    if (!selected || refScope === "file") return explanation.references;
    const names = new Set([selected.name, selected.qualified_name].filter(Boolean));
    return explanation.references.filter(
      (call) => names.has(call.from_label) || names.has(call.to_label),
    );
  }, [explanation, refScope]);

  return (
    <div className="grid gap-3 lg:grid-cols-[300px_minmax(0,1fr)]">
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
        <div className="max-h-[420px] overflow-y-auto p-1.5 lg:max-h-none lg:min-h-0 lg:flex-1">
          {filtered.length === 0 ? (
            <p className="px-2 py-6 text-center text-[0.875rem] text-faint">No paths match.</p>
          ) : (
            <>
              <ul>
                {filtered.map((file) => (
                  <li key={file.path}>
                    <button
                      type="button"
                      onClick={() => void choosePath(file.path)}
                      aria-current={path === file.path ? "true" : undefined}
                      className={cn(
                        "tap-target flex w-full items-center gap-2 rounded-[6px] px-2 py-1.5 text-left font-mono text-[0.8125rem] transition-colors hover:bg-raised/60",
                        path === file.path ? "bg-raised text-ink" : "text-muted",
                      )}
                    >
                      <FileCode2
                        className={cn("h-3.5 w-3.5 shrink-0", path === file.path ? "text-accent" : "text-faint")}
                        aria-hidden="true"
                      />
                      <span className="truncate">{file.path}</span>
                    </button>
                  </li>
                ))}
              </ul>
              {matched.length > filtered.length ? (
                <p className="px-2 py-2 text-center text-[0.75rem] text-faint">
                  Showing {filtered.length} of {matched.length} files. Narrow the filter to see the
                  rest.
                </p>
              ) : null}
            </>
          )}
        </div>
        {pins.length > 0 ? (
          <div className="shrink-0 border-t border-line">
            <div className="flex items-center justify-between px-2.5 py-1.5">
              <p className="meta-label">Pinned snapshots</p>
              <span className="font-mono text-[0.8125rem] text-faint">{pins.length}</span>
            </div>
            <ul className="max-h-[180px] overflow-y-auto px-1.5 pb-1.5">
              {pins.map((pin) => (
                <li key={pin.id} className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => void openPinByID(pin.id)}
                    aria-current={pinnedView?.id === pin.id ? "true" : undefined}
                    className={cn(
                      "min-w-0 flex-1 rounded-[5px] px-1.5 py-1 text-left transition-colors",
                      pinnedView?.id === pin.id ? "bg-raised" : "hover:bg-raised/60",
                    )}
                    title={pin.title}
                  >
                    <span className="flex items-center gap-1.5">
                      <span className="min-w-0 truncate font-mono text-[0.8125rem] text-muted">{pin.file_path}</span>
                      {pin.stale ? <Badge tone="warning">stale</Badge> : null}
                    </span>
                    <span className="mt-0.5 block truncate font-mono text-[0.8125rem] text-faint">
                      {pin.symbol || "whole file"} · sha {pin.content_sha.slice(0, 7) || "unknown"}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void unpin(pin)}
                    aria-label={`Remove pinned explanation ${pin.title}`}
                    title="Remove pin"
                    className="grid h-6 w-6 shrink-0 place-items-center rounded-[4px] text-faint transition-colors hover:bg-raised hover:text-danger"
                  >
                    <Trash2 className="h-3 w-3" aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-line px-2.5 py-1.5 font-mono text-[0.8125rem] text-faint">
          <span>{files.length} indexed</span>
          <span>read-only</span>
        </div>
      </aside>

      <div className="min-w-0 space-y-3">
        {loading && !explanation ? (
          <Card>
            <div className="flex h-[360px] flex-col items-center justify-center gap-3 text-[0.875rem] text-faint">
              <Loader2 className="h-5 w-5 animate-spin text-accent" aria-hidden="true" />
              Assembling the explanation from indexed facts…
            </div>
          </Card>
        ) : error ? (
          <Card>
            <EmptyState
              icon={<AlertTriangle className="h-5 w-5" aria-hidden="true" />}
              title="Explanation unavailable"
              description={error}
            />
          </Card>
        ) : explanation ? (
          <>
            <div className="overflow-hidden rounded-card border border-line bg-surface shadow-card">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-4 py-4">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <Badge tone="accent">
                      <ScanSearch className="h-3 w-3" aria-hidden="true" />
                      deterministic
                    </Badge>
                    {pinnedView ? <Badge tone="warning">pinned snapshot</Badge> : null}
                    {explanation.file.is_binary ? <Badge tone="warning">binary</Badge> : null}
                    <Badge>{explanation.file.language || "plain text"}</Badge>
                  </div>
                  <h2 className="mt-2 truncate font-mono text-[1rem] text-ink">{explanation.file.path}</h2>
                  <p className="mt-1 font-mono text-[0.8125rem] text-faint">
                    {formatNumber(explanation.file.line_count)} lines · {formatBytes(explanation.file.size)} · sha{" "}
                    {(explanation.file.content_sha || "").slice(0, 10) || "unknown"}
                  </p>
                  {pinnedView ? (
                    <p className="mt-1 text-[0.8125rem] text-faint">
                      Snapshot pinned {new Date(pinnedView.created_at).toLocaleDateString()}
                      {pinnedView.stale
                        ? " · the file has changed since, so the live view may differ from this record."
                        : " · this still matches the indexed file."}
                    </p>
                  ) : null}
                </div>
                <div className="flex flex-wrap items-center justify-end gap-1.5">
                  {explanation.structure.length > 1 ? (
                    <div className="flex items-center gap-0.5 rounded-[6px] border border-line bg-canvas p-0.5">
                      <button
                        type="button"
                        onClick={() => stepSymbol(-1)}
                        aria-label="Previous symbol"
                        title="Previous symbol"
                        className="tap-target grid h-6 w-6 place-items-center rounded-[4px] text-faint transition-colors hover:bg-raised hover:text-ink"
                      >
                        <ChevronUp className="h-3 w-3" aria-hidden="true" />
                      </button>
                      <span className="min-w-[3.5rem] text-center font-mono text-[0.8125rem] text-faint">
                        {symbolIndex >= 0 ? symbolIndex + 1 : "-"} / {explanation.structure.length}
                      </span>
                      <button
                        type="button"
                        onClick={() => stepSymbol(1)}
                        aria-label="Next symbol"
                        title="Next symbol"
                        className="tap-target grid h-6 w-6 place-items-center rounded-[4px] text-faint transition-colors hover:bg-raised hover:text-ink"
                      >
                        <ChevronDown className="h-3 w-3" aria-hidden="true" />
                      </button>
                    </div>
                  ) : null}
                  {pinnedView ? (
                    <button
                      type="button"
                      onClick={() => void choosePath(pinnedView.file_path, pinnedView.symbol)}
                      className="tap-target inline-flex h-8 items-center gap-1.5 rounded-[6px] border border-line bg-canvas px-2.5 text-[0.8125rem] font-medium text-muted transition-colors hover:border-line-strong hover:text-ink"
                    >
                      <FileCode2 className="h-3 w-3" aria-hidden="true" />
                      Live file
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => void pinCurrent()}
                    disabled={pinBusy || alreadyPinned}
                    title={alreadyPinned ? "This exact snapshot is already pinned" : "Store this snapshot so it survives re-indexing"}
                    className="tap-target inline-flex h-8 items-center gap-1.5 rounded-[6px] border border-line bg-canvas px-2.5 text-[0.8125rem] font-medium text-muted transition-colors hover:border-line-strong hover:text-ink disabled:opacity-60"
                  >
                    {pinBusy ? (
                      <Loader2 className="h-3 w-3 animate-spin text-accent" aria-hidden="true" />
                    ) : (
                      <Pin className="h-3 w-3 text-faint" aria-hidden="true" />
                    )}
                    {alreadyPinned ? "Pinned" : "Pin snapshot"}
                  </button>
                  <Link
                    href={`/app/repositories/${repositoryID}/explorer?path=${encodeURIComponent(path)}`}
                    className="tap-target inline-flex h-8 items-center gap-1.5 rounded-[6px] border border-line bg-canvas px-2.5 text-[0.8125rem] font-medium text-muted transition-colors hover:border-line-strong hover:text-ink"
                  >
                    <FileCode2 className="h-3 w-3" aria-hidden="true" />
                    Open in viewer
                  </Link>
                  <Link
                    href={`/app/repositories/${repositoryID}/assistant?q=${encodeURIComponent(
                      `Explain ${path}${symbolKey ? ` and the symbol ${symbolKey}` : ""}: its purpose, control flow, dependencies and what deserves review.`,
                    )}`}
                    className="tap-target inline-flex h-8 items-center gap-1.5 rounded-[6px] border border-line bg-canvas px-2.5 text-[0.8125rem] font-medium text-muted transition-colors hover:border-line-strong hover:text-ink"
                  >
                    <MessageSquare className="h-3 w-3" aria-hidden="true" />
                    Ask assistant
                  </Link>
                  <button
                    type="button"
                    onClick={() => void copyValue(explanation.summary.join("\n"), "Summary")}
                    className="tap-target inline-flex h-8 items-center gap-1.5 rounded-[6px] border border-line bg-canvas px-2.5 text-[0.8125rem] font-medium text-muted transition-colors hover:border-line-strong hover:text-ink"
                  >
                    {copied === "Summary" ? (
                      <Check className="h-3 w-3 text-success" aria-hidden="true" />
                    ) : (
                      <Copy className="h-3 w-3 text-faint" aria-hidden="true" />
                    )}
                    Summary
                  </button>
                  <button
                    type="button"
                    onClick={downloadMarkdown}
                    title="Download the explanation as a Markdown file"
                    className="tap-target inline-flex h-8 items-center gap-1.5 rounded-[6px] border border-line bg-canvas px-2.5 text-[0.8125rem] font-medium text-muted transition-colors hover:border-line-strong hover:text-ink"
                  >
                    <ClipboardList className="h-3 w-3 text-faint" aria-hidden="true" />
                    Markdown
                  </button>
                  <button
                    type="button"
                    onClick={() => void downloadPdf()}
                    disabled={pdfBusy}
                    title="Download the explanation as a PDF"
                    className="tap-target inline-flex h-8 items-center gap-1.5 rounded-[6px] border border-line bg-canvas px-2.5 text-[0.8125rem] font-medium text-muted transition-colors hover:border-line-strong hover:text-ink disabled:opacity-60"
                  >
                    {pdfBusy ? (
                      <Loader2 className="h-3 w-3 animate-spin text-accent" aria-hidden="true" />
                    ) : (
                      <FileDown className="h-3 w-3 text-faint" aria-hidden="true" />
                    )}
                    PDF
                  </button>
                </div>
              </div>
              <div className="border-b border-line bg-shell/40 px-4 py-2.5">
                <p className="flex items-start gap-2 text-[0.8125rem] leading-relaxed text-muted">
                  <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-faint" aria-hidden="true" />
                  {explanation.notice}
                </p>
              </div>
              <MetricBand
                className="rounded-none border-0 shadow-none"
                items={[
                  { label: "Symbols", value: formatNumber(metrics?.symbols ?? 0), hint: `${metrics?.exported_symbols ?? 0} exported` },
                  { label: "Imports", value: formatNumber(metrics?.imports ?? 0), hint: "Resolved file edges" },
                  { label: "Dependents", value: formatNumber(metrics?.dependents ?? 0), hint: "Files importing this" },
                  {
                    label: "Calls",
                    value: `${metrics?.calls_in ?? 0} in · ${metrics?.calls_out ?? 0} out`,
                    hint: "Resolved CALLS edges",
                  },
                ]}
              />
            </div>

            <div className="grid gap-3 xl:grid-cols-[1.25fr_1fr] xl:items-start">
              <div className="min-w-0 space-y-3">
                <Card>
                  <CardHeader
                    title="What this file is"
                    description="Every sentence restates a counted fact from the index."
                    icon={<Sparkles className="h-4 w-4" aria-hidden="true" />}
                    meta={<Badge>facts only</Badge>}
                  />
                  <ul className="space-y-2.5 px-4 py-3">
                    {explanation.summary.map((sentence) => (
                      <li key={sentence} className="flex items-start gap-2.5 text-[0.875rem] leading-relaxed text-muted">
                        <span className="mt-2 h-1 w-1 shrink-0 rounded-full bg-accent/70" aria-hidden="true" />
                        {sentence}
                      </li>
                    ))}
                  </ul>
                </Card>

                <Card>
                  <CardHeader
                    title="Structure"
                    description="Extracted symbols with their exact indexed spans. Select one to focus the excerpt."
                    icon={<ListTree className="h-4 w-4" aria-hidden="true" />}
                    action={<Badge>{explanation.structure.length}</Badge>}
                  />
                  {explanation.structure.length === 0 ? (
                    <p className="px-4 py-6 text-[0.875rem] text-faint">
                      No symbols were extracted. The file may be data, configuration or an unsupported syntax.
                    </p>
                  ) : (
                    <ul className="divide-y divide-line">
                      {explanation.structure.map((symbol) => {
                        const active =
                          symbolKey !== "" &&
                          (symbol.qualified_name === symbolKey || symbol.name === symbolKey || symbol.id === symbolKey);
                        return (
                          <li key={symbol.id || `${symbol.qualified_name}-${symbol.start_line}`}>
                            <button
                              type="button"
                              onClick={() => void chooseSymbol(symbol)}
                              className={cn(
                                "flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors",
                                active ? "bg-accent/[0.07]" : "hover:bg-raised/50",
                              )}
                            >
                              <span className="flex min-w-0 items-center gap-2.5">
                                <Badge tone={symbol.exported ? "accent" : "neutral"}>{symbol.kind}</Badge>
                                <span className="min-w-0">
                                  <span className="block truncate font-mono text-[0.875rem] text-ink">
                                    {symbol.qualified_name || symbol.name}
                                  </span>
                                  {symbol.signature ? (
                                    <span className="mt-0.5 block truncate font-mono text-[0.8125rem] text-faint">
                                      {symbol.signature}
                                    </span>
                                  ) : null}
                                </span>
                              </span>
                              <span className="flex shrink-0 items-center gap-2 font-mono text-[0.8125rem] text-faint">
                                {symbol.start_line}–{symbol.end_line}
                                <ChevronRight className="h-3 w-3" aria-hidden="true" />
                              </span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </Card>
              </div>

              <div className="min-w-0 space-y-3">
                <Card>
                  <CardHeader
                    title="Dependencies"
                    description="Resolved import graph only. External packages are not graph nodes."
                    icon={<Waypoints className="h-4 w-4" aria-hidden="true" />}
                  />
                  <div className="space-y-3 px-4 py-3">
                    <EdgeGroup
                      label="Imports"
                      empty="This file imports no indexed files."
                      edges={explanation.imports}
                      direction="outgoing"
                      onNavigate={(next) => void choosePath(next)}
                    />
                    <EdgeGroup
                      label="Imported by"
                      empty="No indexed file imports this file."
                      edges={explanation.dependents}
                      direction="incoming"
                      onNavigate={(next) => void choosePath(next)}
                    />
                  </div>
                </Card>

                <Card>
                  <CardHeader
                    title="References"
                    description={
                      explanation.symbol && refScope === "symbol"
                        ? `Resolved calls naming ${explanation.symbol.name}.`
                        : "Resolved calls in and out of this file's symbols."
                    }
                    icon={<ArrowUpRight className="h-4 w-4" aria-hidden="true" />}
                    action={
                      explanation.symbol ? (
                        <div className="flex items-center gap-0.5 rounded-[6px] border border-line bg-canvas p-0.5">
                          <button
                            type="button"
                            onClick={() => setRefScope("symbol")}
                            aria-pressed={refScope === "symbol"}
                            className={cn(
                              "tap-target rounded-[4px] px-1.5 py-0.5 font-mono text-[0.8125rem] transition-colors",
                              refScope === "symbol"
                                ? "bg-raised text-accent"
                                : "text-faint hover:text-muted",
                            )}
                          >
                            symbol
                          </button>
                          <button
                            type="button"
                            onClick={() => setRefScope("file")}
                            aria-pressed={refScope === "file"}
                            className={cn(
                              "tap-target rounded-[4px] px-1.5 py-0.5 font-mono text-[0.8125rem] transition-colors",
                              refScope === "file"
                                ? "bg-raised text-accent"
                                : "text-faint hover:text-muted",
                            )}
                          >
                            file
                          </button>
                        </div>
                      ) : (
                        <Badge>{explanation.references.length}</Badge>
                      )
                    }
                  />
                  {references.length === 0 ? (
                    <p className="px-4 py-6 text-[0.875rem] text-faint">
                      {explanation.symbol && refScope === "symbol"
                        ? `No resolved call edge names ${explanation.symbol.name}. Switch to the file scope to see every edge touching this file.`
                        : "No resolved call edges touch this file. Dynamic dispatch and external callers are not represented."}
                    </p>
                  ) : (
                    <ul className="max-h-[280px] divide-y divide-line overflow-y-auto">
                      {references.slice(0, 24).map((call, index) => (
                        <ReferenceRow key={`${call.from_label}-${call.to_label}-${index}`} call={call} />
                      ))}
                    </ul>
                  )}
                  {references.length > 24 ? (
                    <p className="border-t border-line px-4 py-2 font-mono text-[0.8125rem] text-faint">
                      {references.length - 24} more edges not shown
                    </p>
                  ) : null}
                </Card>
              </div>
            </div>

            <div ref={excerptRef} className="scroll-mt-24">
              <Card>
                <CardHeader
                  title="Excerpt"
                  description={
                    focus
                      ? `Lines ${focus.start}–${focus.end}. Open the viewer for the full file.`
                      : "Select a symbol or evidence range to focus the excerpt."
                  }
                  icon={<FileCode2 className="h-4 w-4" aria-hidden="true" />}
                  action={
                    <Link
                      href={`/app/repositories/${repositoryID}/explorer?path=${encodeURIComponent(path)}${
                        focus ? `&line=${focus.start}` : ""
                      }`}
                      className="text-[0.8125rem] font-medium text-accent hover:underline"
                    >
                      Full file
                    </Link>
                  }
                />
                {explanation.file.is_binary ? (
                  <p className="px-4 py-8 text-center text-[0.875rem] text-faint">
                    Binary file. No source text was indexed.
                  </p>
                ) : content ? (
                  <MonacoCode
                    value={content}
                    language={language || explanation.file.language}
                    path={`${repositoryID}/${path}`}
                    height="clamp(340px, 52vh, 620px)"
                    focusLine={focus?.start}
                    focusEndLine={focus?.end}
                  />
                ) : (
                  <div className="flex h-[240px] items-center justify-center text-[0.875rem] text-faint">
                    Source text was not stored for this file.
                  </div>
                )}
              </Card>
            </div>

            <div className="grid gap-3 xl:grid-cols-[1.25fr_1fr] xl:items-start">
              <div className="min-w-0 space-y-3">
                <Card>
                  <CardHeader
                    title="Review leads"
                    description="Heuristics worth a human look, not confirmed defects."
                    icon={<AlertTriangle className="h-4 w-4" aria-hidden="true" />}
                    action={<Badge tone={explanation.risks.length ? "warning" : "success"}>{explanation.risks.length}</Badge>}
                  />
                  {explanation.risks.length === 0 ? (
                    <p className="px-4 py-6 text-[0.875rem] text-faint">No review leads were derived for this file.</p>
                  ) : (
                    <ul className="divide-y divide-line">
                      {explanation.risks.map((risk) => (
                        <li key={`${risk.label}-${risk.severity}`} className="px-4 py-2.5">
                          <div className="flex items-center justify-between gap-2">
                            <p className="text-[0.875rem] font-medium text-ink">{risk.label}</p>
                            <Badge tone={severityTone[risk.severity] ?? "neutral"}>{risk.severity}</Badge>
                          </div>
                          <p className="mt-1 text-[0.8125rem] leading-relaxed text-muted">{risk.detail}</p>
                        </li>
                      ))}
                    </ul>
                  )}
                </Card>

                {explanation.findings.length > 0 ? (
                  <Card>
                    <CardHeader
                      title="Static findings"
                      description="Pattern matches recorded by the analyzer."
                      icon={<AlertTriangle className="h-4 w-4" aria-hidden="true" />}
                      action={<Badge>{explanation.findings.length}</Badge>}
                    />
                    <ul className="divide-y divide-line">
                      {explanation.findings.slice(0, 12).map((finding) => (
                        <li key={finding.id} className="px-4 py-2.5">
                          <div className="flex items-start justify-between gap-2">
                            <button
                              type="button"
                              onClick={() => focusRange(finding.start_line, finding.end_line)}
                              className="min-w-0 text-left text-[0.875rem] font-medium text-ink hover:text-accent"
                            >
                              {finding.title}
                            </button>
                            <Badge tone={severityTone[finding.severity] ?? "neutral"}>{finding.severity}</Badge>
                          </div>
                          <p className="mt-1 text-[0.8125rem] leading-relaxed text-muted">{finding.description}</p>
                          <p className="mt-1 font-mono text-[0.8125rem] text-faint">
                            {finding.kind} · lines {finding.start_line}–{finding.end_line}
                          </p>
                        </li>
                      ))}
                    </ul>
                  </Card>
                ) : null}
              </div>

              <div className="min-w-0 space-y-3">
                <Card>
                  <CardHeader
                    title="Evidence"
                    description="Ranges this explanation is grounded in."
                    icon={<Info className="h-4 w-4" aria-hidden="true" />}
                    action={<Badge>{explanation.evidence.length}</Badge>}
                  />
                  <ul className="divide-y divide-line">
                    {explanation.evidence.map((item) => (
                      <li key={`${item.reason}-${item.start_line}-${item.end_line}`}>
                        <button
                          type="button"
                          onClick={() => focusRange(item.start_line, item.end_line)}
                          className="flex w-full items-center justify-between gap-3 px-4 py-2 text-left transition-colors hover:bg-raised/50"
                        >
                          <span className="min-w-0 truncate font-mono text-[0.8125rem] text-muted">{item.reason}</span>
                          <span className="shrink-0 font-mono text-[0.8125rem] text-faint">
                            {item.start_line}–{item.end_line}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </Card>

                <Card>
                  <CardHeader
                    title="Limits"
                    description="Stated so the explanation is not over-read."
                    icon={<Info className="h-4 w-4" aria-hidden="true" />}
                  />
                  <ul className="space-y-2 px-4 py-3">
                    {explanation.limits.map((limit) => (
                      <li key={limit} className="flex items-start gap-2.5 text-[0.8125rem] leading-relaxed text-muted">
                        <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-faint" aria-hidden="true" />
                        {limit}
                      </li>
                    ))}
                  </ul>
                </Card>
              </div>
            </div>

            <Card>
              <CardHeader
                title="Narrative"
                description="Optional prose on top of the facts above. It never replaces them."
                icon={<Sparkles className="h-4 w-4" aria-hidden="true" />}
                action={
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => void generateNarrative()}
                    loading={narrativeLoading}
                  >
                    <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                    {narrative ? "Regenerate" : "Generate narrative"}
                  </Button>
                }
              />
              {narrative ? (
                <div className="px-4 py-3">
                  <div className="mb-2 flex flex-wrap items-center gap-2">
                    <Badge tone={narrative.mode === "generated" ? "accent" : "warning"}>
                      {narrative.mode === "generated" ? "model-generated" : "deterministic fallback"}
                    </Badge>
                    {narrative.model ? <Badge>{narrative.model}</Badge> : null}
                    {narrative.provider ? <Badge>{narrative.provider}</Badge> : null}
                  </div>
                  {narrative.notice ? (
                    <p className="mb-3 rounded-[7px] border border-line bg-shell px-3 py-2 text-[0.8125rem] leading-relaxed text-muted">
                      {narrative.notice}
                    </p>
                  ) : null}
                  <Markdown content={narrative.answer} />
                  {narrative.uncertainty ? (
                    <p className="mt-3 border-t border-line pt-3 text-[0.8125rem] leading-relaxed text-warning">
                      Stated uncertainty: {narrative.uncertainty}
                    </p>
                  ) : null}
                </div>
              ) : (
                <p className="px-4 py-4 text-[0.875rem] leading-relaxed text-muted">
                  The structured explanation above is complete without a model. Generating a narrative sends only the
                  file evidence ranges to the configured provider, and it is labelled as generated where that happens.
                </p>
              )}
            </Card>
          </>
        ) : null}
      </div>
    </div>
  );
}

function EdgeGroup({
  label,
  edges,
  empty,
  direction,
  onNavigate,
}: {
  label: string;
  edges: CodeExplainEdge[];
  empty: string;
  direction: "incoming" | "outgoing";
  onNavigate: (path: string) => void;
}) {
  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <p className="flex items-center gap-1.5 text-[0.8125rem] font-medium text-faint">
          {direction === "outgoing" ? (
            <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
          ) : (
            <ArrowDownLeft className="h-3 w-3" aria-hidden="true" />
          )}
          {label}
        </p>
        <span className="tabular text-[0.8125rem] text-faint">{edges.length}</span>
      </div>
      {edges.length === 0 ? (
        <p className="text-[0.8125rem] leading-relaxed text-faint">{empty}</p>
      ) : (
        <ul className="space-y-1">
          {edges.slice(0, 10).map((edge, index) => (
            <li key={`${edge.path}-${index}`} className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => onNavigate(edge.path)}
                className="min-w-0 truncate font-mono text-[0.8125rem] text-accent hover:underline"
                title={edge.path}
              >
                {edge.path}
              </button>
              <span className="shrink-0 font-mono text-[0.8125rem] text-faint">
                {edge.relation.toLowerCase()}
                {edge.line ? `:${edge.line}` : ""}
              </span>
            </li>
          ))}
          {edges.length > 10 ? (
            <li className="font-mono text-[0.8125rem] text-faint">+{edges.length - 10} more</li>
          ) : null}
        </ul>
      )}
    </div>
  );
}

function ReferenceRow({ call }: { call: CodeExplainCall }) {
  const outgoing = call.direction === "outgoing";
  const internal = call.direction === "internal";
  return (
    <li className="flex items-start justify-between gap-3 px-4 py-2">
      <div className="min-w-0">
        <p className="flex min-w-0 items-center gap-1.5 font-mono text-[0.8125rem] text-muted">
          <span className="truncate text-ink">{call.from_label || "unknown"}</span>
          <ChevronRight className="h-3 w-3 shrink-0 text-faint" aria-hidden="true" />
          <span className="truncate text-ink">{call.to_label || "unknown"}</span>
        </p>
        <p className="mt-0.5 truncate font-mono text-[0.8125rem] text-faint">
          {call.from_file_path} → {call.to_file_path}
        </p>
      </div>
      <Badge tone={internal ? "neutral" : outgoing ? "accent" : "warning"}>
        {internal ? "internal" : outgoing ? "out" : "in"}
      </Badge>
    </li>
  );
}
