"use client";

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronsUpDown,
  Copy,
  Download,
  FileDown,
  Link2,
  Loader2,
  Search,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/card";
import { Input, Select } from "@/components/ui/field";
import { Timestamp } from "@/components/ui/timestamp";
import { buildAuditPdf } from "@/lib/audit-pdf";
import { apiClient } from "@/lib/client-api";
import { cn, formatDateTime } from "@/lib/format";
import type { AuditChainReport, AuditLog, AuditLogsResponse } from "@/lib/types";

type SortKey = "time" | "action" | "actor" | "target";

interface Filters {
  q: string;
  action: string;
  targetType: string;
  actor: string;
  from: string;
  to: string;
}

const emptyFilters: Filters = { q: "", action: "", targetType: "", actor: "", from: "", to: "" };

/* Above this many loaded rows the table renders only the visible window. */
const VIRTUAL_THRESHOLD = 120;
const ROW_HEIGHT = 60;
const DETAIL_FALLBACK = 300;
const OVERSCAN = 8;

/* A shared `?entry=` link may point past the server-rendered first page, so the
   client walks the cursor for a bounded number of batches before giving up. */
const ENTRY_PAGE_LIMIT = 150;
const ENTRY_MAX_PAGES = 10;

function actionTone(action: string): "accent" | "danger" | "warning" | "success" | "neutral" {
  if (action.startsWith("integration.disconnect") || action.startsWith("user.delete") || action.startsWith("repository.delete")) {
    return "danger";
  }
  if (action.startsWith("integration") || action.startsWith("user.password") || action.startsWith("user.totp") || action.startsWith("auth")) {
    return "warning";
  }
  if (action.startsWith("repository.index") || action.startsWith("document.publish")) return "success";
  if (action.startsWith("workspace")) return "accent";
  return "neutral";
}

function prettyMetadata(raw: string): string {
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && Object.keys(parsed).length === 0) return "—";
    return JSON.stringify(parsed, null, 2);
  } catch {
    return raw || "—";
  }
}

function readSort(): { key: SortKey; dir: "asc" | "desc" } {
  if (typeof window === "undefined") return { key: "time", dir: "desc" };
  const params = new URLSearchParams(window.location.search);
  const key = params.get("sort");
  const dir = params.get("dir");
  const allowed: SortKey[] = ["time", "action", "actor", "target"];
  return {
    key: allowed.includes(key as SortKey) ? (key as SortKey) : "time",
    dir: dir === "asc" ? "asc" : "desc",
  };
}

function toQuery(filters: Filters, extra: Record<string, string> = {}): string {
  const params = new URLSearchParams();
  if (filters.q.trim()) params.set("q", filters.q.trim());
  if (filters.action) params.set("action", filters.action);
  if (filters.targetType) params.set("target_type", filters.targetType);
  if (filters.actor.trim()) params.set("actor", filters.actor.trim());
  if (filters.from) params.set("from", filters.from);
  if (filters.to) params.set("to", filters.to);
  for (const [key, value] of Object.entries(extra)) {
    if (value) params.set(key, value);
  }
  return params.toString();
}

export function AuditTable({
  initial,
  initialTotal,
  initialNext,
  actions,
  targetTypes,
}: {
  initial: AuditLog[];
  initialTotal?: number;
  initialNext?: string;
  actions: string[];
  targetTypes: string[];
}) {
  const [logs, setLogs] = useState<AuditLog[]>(initial);
  const [total, setTotal] = useState(initialTotal ?? initial.length);
  const [next, setNext] = useState(initialNext ?? "");
  const [filters, setFilters] = useState<Filters>(emptyFilters);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");
  const [sort, setSort] = useState<{ key: SortKey; dir: "asc" | "desc" }>(readSort);
  const [openID, setOpenID] = useState<string | null>(null);
  const [chain, setChain] = useState<AuditChainReport | null>(null);
  const [chainBusy, setChainBusy] = useState(false);
  const [pdfBusy, setPdfBusy] = useState(false);
  const [pdfNote, setPdfNote] = useState("");
  const requestID = useRef(0);
  const firstRun = useRef(true);
  const entryFollowed = useRef(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [viewport, setViewport] = useState({ top: 0, height: 640 });
  const [detailHeight, setDetailHeight] = useState(DETAIL_FALLBACK);
  const [entryNote, setEntryNote] = useState("");

  useEffect(() => {
    const node = scrollRef.current;
    if (!node) return;
    const update = () =>
      setViewport((current) =>
        current.top === node.scrollTop && current.height === node.clientHeight
          ? current
          : { top: node.scrollTop, height: node.clientHeight },
      );
    update();
    let frame = 0;
    const onScroll = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        setViewport({ top: node.scrollTop, height: node.clientHeight });
      });
    };
    node.addEventListener("scroll", onScroll, { passive: true });
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => {
      node.removeEventListener("scroll", onScroll);
      if (frame) window.cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [logs.length, loading]);

  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [sort.key, sort.dir]);

  const measureDetail = useCallback((node: HTMLTableRowElement | null) => {
    if (!node) return;
    const height = node.getBoundingClientRect().height;
    if (height > 0) {
      setDetailHeight((current) => (Math.abs(current - height) > 1 ? height : current));
    }
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    params.set("sort", sort.key);
    params.set("dir", sort.dir);
    window.history.replaceState(null, "", `${window.location.pathname}?${params.toString()}`);
  }, [sort]);

  const load = useCallback(
    async (nextFilters: Filters) => {
      const id = ++requestID.current;
      setLoading(true);
      setError("");
      setEntryNote("");
      try {
        const query = toQuery(nextFilters, { limit: "150", facets: "1" });
        const response = await apiClient<AuditLogsResponse>(`/audit-logs?${query}`);
        if (requestID.current !== id) return;
        setLogs(response.logs ?? []);
        setTotal(response.total ?? response.logs?.length ?? 0);
        setNext(response.next ?? "");
      } catch (cause) {
        if (requestID.current === id) {
          setError(cause instanceof Error ? cause.message : "Could not load the audit log.");
        }
      } finally {
        if (requestID.current === id) setLoading(false);
      }
    },
    [],
  );

  /* Debounce free-text filters; selects and dates apply immediately. */
  useEffect(() => {
    if (firstRun.current) {
      firstRun.current = false;
      return;
    }
    const timer = window.setTimeout(() => void load(filters), 260);
    return () => window.clearTimeout(timer);
  }, [filters, load]);

  async function loadMore() {
    if (!next || loadingMore) return;
    setLoadingMore(true);
    setError("");
    setEntryNote("");
    try {
      const query = toQuery(filters, { limit: "150", cursor: next });
      const response = await apiClient<AuditLogsResponse>(`/audit-logs?${query}`);
      setLogs((current) => [...current, ...(response.logs ?? [])]);
      setNext(response.next ?? "");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load more events.");
    } finally {
      setLoadingMore(false);
    }
  }

  /**
   * A shared link can name one entry. When it is older than the first batch,
   * follow the server cursor until it appears, bounded so a long ledger cannot
   * stall the tab. If it is not found, say so instead of showing a blank page.
   */
  const followEntry = useCallback(async (entryID: string) => {
    const id = ++requestID.current;
    const collected: AuditLog[] = [];
    let cursor = "";
    let searched = 0;
    let found = false;
    try {
      for (let page = 0; page < ENTRY_MAX_PAGES; page += 1) {
        const query = toQuery(emptyFilters, {
          limit: String(ENTRY_PAGE_LIMIT),
          ...(cursor ? { cursor } : {}),
        });
        const response = await apiClient<AuditLogsResponse>(`/audit-logs?${query}`);
        if (requestID.current !== id) return;
        const batch = response.logs ?? [];
        searched += batch.length;
        for (const log of batch) {
          collected.push(log);
          if (log.id === entryID) found = true;
        }
        setTotal((current) => Math.max(current, response.total ?? 0));
        cursor = response.next ?? "";
        if (found || !cursor) break;
      }
      if (requestID.current !== id) return;
      if (found) {
        setLogs(collected);
        setNext(cursor);
        setEntryNote("");
      } else {
        setEntryNote(
          `The linked entry is not among the ${searched} most recent events searched. Narrow the filters or load the ledger further.`,
        );
      }
    } catch (cause) {
      if (requestID.current === id) {
        setEntryNote("Could not look up the linked entry.");
        setError(cause instanceof Error ? cause.message : "Could not look up the linked entry.");
      }
    }
  }, []);

  useEffect(() => {
    const entry = new URLSearchParams(window.location.search).get("entry");
    if (!entry || entryFollowed.current) return;
    entryFollowed.current = true;
    setOpenID(entry);
    if (!initial.some((log) => log.id === entry)) void followEntry(entry);
  }, [initial, followEntry]);

  async function verify() {
    setChainBusy(true);
    setError("");
    try {
      const response = await apiClient<{ chain: AuditChainReport }>("/audit-logs/verify");
      setChain(response.chain);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not verify the audit chain.");
    } finally {
      setChainBusy(false);
    }
  }

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      /* clipboard may be unavailable; the value stays selectable */
    }
  }

  /**
   * Exports the whole filter, not just the rows on screen. The loop follows the
   * server cursor and stops at 2,000 rows so a long ledger cannot lock the tab.
   */
  async function exportPdf() {
    if (pdfBusy) return;
    setPdfBusy(true);
    setPdfNote("");
    setError("");
    try {
      const collected: AuditLog[] = [];
      const seen = new Set<string>();
      let cursor = "";
      for (let page = 0; page < 12; page += 1) {
        const query = toQuery(filters, cursor ? { limit: "200", cursor } : { limit: "200" });
        const response = await apiClient<AuditLogsResponse>(`/audit-logs?${query}`);
        for (const log of response.logs ?? []) {
          if (!seen.has(log.id)) {
            seen.add(log.id);
            collected.push(log);
          }
        }
        cursor = response.next ?? "";
        if (!cursor || collected.length >= 2000) break;
      }
      const scope = [
        { label: "Search", value: filters.q.trim() },
        { label: "Action", value: filters.action },
        { label: "Target", value: filters.targetType },
        { label: "Actor", value: filters.actor.trim() },
        { label: "From", value: filters.from },
        { label: "To", value: filters.to },
      ];
      const bytes = await buildAuditPdf({ logs: collected, total, scope, generatedAt: new Date() });
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const blob = new Blob([copy.buffer], { type: "application/pdf" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `leknowde-audit-${new Date().toISOString().slice(0, 10)}.pdf`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 4000);
      setPdfNote(`PDF: ${collected.length} event${collected.length === 1 ? "" : "s"}`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not build the audit PDF.");
    } finally {
      setPdfBusy(false);
    }
  }

  function toggleOpen(id: string) {
    const nextID = openID === id ? null : id;
    setOpenID(nextID);
    const params = new URLSearchParams(window.location.search);
    if (nextID) params.set("entry", nextID);
    else params.delete("entry");
    window.history.replaceState(null, "", `${window.location.pathname}?${params.toString()}`);
  }

  const sorted = useMemo(() => {
    const value = (log: AuditLog): string | number => {
      switch (sort.key) {
        case "action":
          return log.action;
        case "actor":
          return log.actor_email;
        case "target":
          return `${log.target_type}:${log.target_id}`;
        default:
          return new Date(log.created_at).getTime();
      }
    };
    const direction = sort.dir === "asc" ? 1 : -1;
    return [...logs].sort((a, b) => {
      const left = value(a);
      const right = value(b);
      if (typeof left === "number" && typeof right === "number") return (left - right) * direction;
      return String(left).localeCompare(String(right)) * direction;
    });
  }, [logs, sort]);

  /* Windowing keeps the DOM small once the cursor batches exceed a screen or
     two. Collapsed rows have a fixed height; the one open detail row is
     measured so the spacers and the scrollbar stay honest. */
  const virtual = sorted.length > VIRTUAL_THRESHOLD;
  const openIndex = openID ? sorted.findIndex((log) => log.id === openID) : -1;
  const rowHeightAt = (index: number) =>
    ROW_HEIGHT + (index === openIndex ? detailHeight : 0);
  const offsetAt = (index: number) =>
    index * ROW_HEIGHT + (openIndex >= 0 && openIndex < index ? detailHeight : 0);
  const totalHeight = sorted.length * ROW_HEIGHT + (openIndex >= 0 ? detailHeight : 0);

  let start = 0;
  let end = sorted.length;
  if (virtual && sorted.length > 0) {
    const viewTop = Math.max(0, viewport.top - OVERSCAN * ROW_HEIGHT);
    const viewBottom = viewport.top + viewport.height + OVERSCAN * ROW_HEIGHT;
    let cursor = 0;
    while (start < sorted.length && cursor + rowHeightAt(start) <= viewTop) {
      cursor += rowHeightAt(start);
      start += 1;
    }
    if (start >= sorted.length) start = sorted.length - 1;
    end = Math.min(sorted.length, start + 1);
    cursor = offsetAt(start);
    while (end < sorted.length && cursor < viewBottom) {
      cursor += rowHeightAt(end);
      end += 1;
    }
  }
  if (openIndex >= 0) {
    if (openIndex < start) start = Math.max(0, openIndex - OVERSCAN);
    if (openIndex >= end) end = Math.min(sorted.length, openIndex + 1 + OVERSCAN);
  }
  end = Math.max(start, Math.min(sorted.length, end));
  const visible = virtual ? sorted.slice(start, end) : sorted;
  const topSpacer = virtual ? offsetAt(start) : 0;
  const bottomSpacer = virtual ? Math.max(0, totalHeight - offsetAt(end)) : 0;

  useEffect(() => {
    if (!openID || openIndex < 0) return;
    const node = scrollRef.current;
    if (!node) return;
    const top = openIndex * ROW_HEIGHT;
    const bottom = top + ROW_HEIGHT + detailHeight;
    if (top < node.scrollTop || bottom > node.scrollTop + node.clientHeight) {
      node.scrollTop = Math.max(0, top - ROW_HEIGHT * 2);
    }
  }, [openID, openIndex, detailHeight]);

  function applySort(key: SortKey) {
    setSort((current) => ({
      key,
      dir: current.key === key && current.dir === "asc" ? "desc" : "asc",
    }));
  }

  const filtered = Boolean(filters.q || filters.action || filters.targetType || filters.actor || filters.from || filters.to);
  const exportHref = `/api/lk/audit-logs/export?${toQuery(filters)}`;

  function SortHeader({ column, label, className }: { column: SortKey; label: string; className?: string }) {
    const active = sort.key === column;
    const Icon = !active ? ChevronsUpDown : ChevronDown;
    return (
      <th
        scope="col"
        aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}
        className={cn(
          "sticky top-0 z-10 whitespace-nowrap border-b border-line bg-shell px-3 py-2 text-left font-medium",
          className,
        )}
      >
        <button type="button" onClick={() => applySort(column)} className="sort-button" data-sorted={active}>
          {label}
          <Icon
            className={cn("h-3 w-3", active ? "text-accent" : "text-faint", active && sort.dir === "asc" && "rotate-180")}
            aria-hidden="true"
          />
        </button>
      </th>
    );
  }

  return (
    <div className="space-y-3">
      <div className="space-y-2 rounded-card border border-line bg-surface px-3 py-2.5">
        <div className="flex flex-col gap-2 lg:flex-row lg:items-center">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" aria-hidden="true" />
            <Input
              value={filters.q}
              onChange={(event) => setFilters((current) => ({ ...current, q: event.target.value }))}
              placeholder="Search action, target ID, actor, IP or metadata"
              aria-label="Search audit events"
              className="h-9 pl-9 text-[0.875rem]"
            />
          </div>
          <Select
            value={filters.action}
            onChange={(event) => setFilters((current) => ({ ...current, action: event.target.value }))}
            aria-label="Filter by action"
            className="h-9 text-[0.875rem] lg:w-52"
          >
            <option value="">All actions</option>
            {actions.map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </Select>
          <Select
            value={filters.targetType}
            onChange={(event) => setFilters((current) => ({ ...current, targetType: event.target.value }))}
            aria-label="Filter by target type"
            className="h-9 text-[0.875rem] lg:w-44"
          >
            <option value="">All target types</option>
            {targetTypes.map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </Select>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <label className="flex-1 text-[0.8125rem] text-faint">
            Actor
            <Input
              value={filters.actor}
              onChange={(event) => setFilters((current) => ({ ...current, actor: event.target.value }))}
              placeholder="email contains…"
              className="mt-1 h-9 font-mono text-[0.8125rem]"
            />
          </label>
          <label className="text-[0.8125rem] text-faint">
            From
            <Input
              type="date"
              value={filters.from}
              onChange={(event) => setFilters((current) => ({ ...current, from: event.target.value }))}
              className="mt-1 h-9 text-[0.8125rem]"
            />
          </label>
          <label className="text-[0.8125rem] text-faint">
            To
            <Input
              type="date"
              value={filters.to}
              onChange={(event) => setFilters((current) => ({ ...current, to: event.target.value }))}
              className="mt-1 h-9 text-[0.8125rem]"
            />
          </label>
          <div className="flex items-center gap-1.5">
            {filtered ? (
              <Button type="button" size="sm" variant="ghost" onClick={() => setFilters(emptyFilters)}>
                Clear
              </Button>
            ) : null}
            <a
              href={exportHref}
              download="leknowde-audit-log.csv"
              className="inline-flex h-8 items-center gap-1.5 rounded-[6px] border border-line bg-transparent px-2.5 text-[0.8125rem] text-ink transition-colors hover:border-line-strong hover:bg-raised/50"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" /> Export CSV
            </a>
            <Button
              type="button"
              size="sm"
              variant="outline"
              loading={pdfBusy}
              onClick={() => void exportPdf()}
              title="Build a PDF from every event matching the current filter"
            >
              <FileDown className="h-3.5 w-3.5" aria-hidden="true" /> Export PDF
            </Button>
            <Button type="button" size="sm" variant="outline" loading={chainBusy} onClick={() => void verify()}>
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" /> Verify chain
            </Button>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line pt-2 font-mono text-[0.8125rem] text-faint">
          <span className="tabular">
            {logs.length} loaded · {total} matching
          </span>
          {loading ? (
            <span className="flex items-center gap-1.5 text-muted">
              <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" /> querying server
            </span>
          ) : null}
          <span className="text-faint">Newest first · column sort applies to loaded rows only</span>
          {virtual ? (
            <span className="text-faint">
              windowed · {visible.length} of {sorted.length} rows in the DOM
            </span>
          ) : null}
          {pdfNote ? <span className="text-accent">{pdfNote}</span> : null}
          {entryNote ? (
            <span role="status" className="basis-full leading-relaxed text-warning">
              {entryNote}
            </span>
          ) : null}
        </div>
      </div>

      {chain ? (
        <div
          className={cn(
            "flex flex-wrap items-center gap-x-3 gap-y-1 rounded-card border px-3 py-2 text-[0.8125rem]",
            chain.verified
              ? "border-success/40 bg-success/[0.06] text-success"
              : "border-danger/40 bg-danger/[0.06] text-danger",
          )}
          role="status"
        >
          {chain.verified ? (
            <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
          ) : (
            <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
          )}
          <span className="font-medium">
            {chain.verified
              ? `Chain verified across ${chain.checked} hashed entries`
              : `${chain.broken_ids.length} broken link${chain.broken_ids.length === 1 ? "" : "s"} detected`}
          </span>
          <span className="text-faint">
            {chain.legacy} legacy row{chain.legacy === 1 ? "" : "s"} predate hashing and were skipped
          </span>
          {chain.last_at ? <span className="text-faint">last entry {formatDateTime(chain.last_at)}</span> : null}
          {chain.retention_anchor_at ? (
            <span className="text-faint">
              older entries were removed by retention; the retained chain starts at{" "}
              {formatDateTime(chain.retention_anchor_at)}
            </span>
          ) : null}
        </div>
      ) : null}

      {error ? (
        <p role="alert" className="text-[0.8125rem] text-danger">
          {error}
        </p>
      ) : null}

      {logs.length === 0 && !loading ? (
        <div className="rounded-card border border-line bg-surface">
          <EmptyState
            icon={<Search className="h-5 w-5" aria-hidden="true" />}
            title={filtered ? "No events match these filters" : "No audit events recorded"}
            description={
              filtered
                ? "Widen the date range or clear the action and target filters."
                : "Sign-ins, workspace changes, repository actions and integration changes are written here with the acting account."
            }
          />
        </div>
      ) : (
        <div className="overflow-hidden rounded-card border border-line bg-surface">
          <div ref={scrollRef} className="max-h-[70vh] overflow-auto">
            <table className="ledger w-full min-w-[760px]">
              <thead>
                <tr>
                  <th scope="col" className="w-8 px-2 text-center">
                    <span className="sr-only">Expand</span>
                  </th>
                  <SortHeader column="time" label="Time" />
                  <SortHeader column="action" label="Action" />
                  <SortHeader column="actor" label="Actor" />
                  <SortHeader column="target" label="Target" />
                </tr>
              </thead>
              <tbody>
                {virtual && topSpacer > 0 ? (
                  <tr aria-hidden="true">
                    <td colSpan={5} style={{ height: topSpacer, padding: 0, border: 0 }} />
                  </tr>
                ) : null}
                {visible.map((log) => {
                  const metadata = prettyMetadata(log.metadata);
                  const open = openID === log.id;
                  return (
                    <Fragment key={log.id}>
                      <tr
                        className={cn("align-top", virtual && "h-[60px]")}
                        id={`audit-${log.id}`}
                      >
                        <td className="px-2 py-2 text-center">
                          <button
                            type="button"
                            onClick={() => toggleOpen(log.id)}
                            aria-expanded={open}
                            aria-label={open ? "Hide metadata" : `Show metadata for ${log.action}`}
                            className="tap-target row-link inline-flex h-6 w-6 items-center justify-center rounded-[4px] text-faint transition-colors hover:bg-raised hover:text-ink"
                          >
                            {open ? (
                              <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                            ) : (
                              <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                            )}
                          </button>
                        </td>
                        <td className="whitespace-nowrap font-mono text-[0.8125rem] text-muted">
                          <Timestamp iso={log.created_at} mode="absolute" className="block" />
                          <span className="mt-0.5 block text-faint">
                            <Timestamp iso={log.created_at} mode="relative" /> · {log.ip || "no IP"}
                          </span>
                        </td>
                        <td className="whitespace-nowrap">
                          <Badge tone={actionTone(log.action)}>{log.action}</Badge>
                        </td>
                        <td className="max-w-[12rem] truncate text-[0.8125rem] text-ink" title={log.actor_email || "system"}>
                          {log.actor_email || "system"}
                        </td>
                        <td className="max-w-[18rem]">
                          <span className="block truncate text-[0.8125rem] text-muted">{log.target_type || "unknown"}</span>
                          {log.target_id ? (
                            <span className="mt-0.5 flex items-center gap-1">
                              <span className="min-w-0 flex-1 truncate font-mono text-[0.8125rem] text-faint" title={log.target_id}>
                                {log.target_id}
                              </span>
                              <button
                                type="button"
                                onClick={() => void copy(log.target_id)}
                                aria-label={`Copy target id for ${log.action}`}
                                className="shrink-0 rounded-[3px] p-0.5 text-faint transition-colors hover:bg-raised hover:text-ink"
                              >
                                <Copy className="h-3 w-3" aria-hidden="true" />
                              </button>
                            </span>
                          ) : null}
                        </td>
                      </tr>
                      {open ? (
                        <tr ref={measureDetail} className="bg-canvas/60">
                          <td colSpan={5} className="px-4 py-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <p className="meta-label">Recorded metadata</p>
                              <div className="flex flex-wrap items-center gap-2 font-mono text-[0.8125rem] text-faint">
                                <button
                                  type="button"
                                  onClick={() => void copy(JSON.stringify(log, null, 2))}
                                  className="tap-target inline-flex h-6 items-center gap-1 rounded-[4px] border border-line bg-surface px-1.5 transition-colors hover:border-line-strong hover:text-ink"
                                >
                                  <Copy className="h-3 w-3" aria-hidden="true" /> copy JSON
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void copy(`${window.location.origin}${window.location.pathname}?entry=${log.id}`)}
                                  className="tap-target inline-flex h-6 items-center gap-1 rounded-[4px] border border-line bg-surface px-1.5 transition-colors hover:border-line-strong hover:text-ink"
                                  title="Copy a link that opens this entry"
                                >
                                  <Link2 className="h-3 w-3" aria-hidden="true" /> copy link
                                </button>
                                <span>{log.id}</span>
                                <button
                                  type="button"
                                  onClick={() => void copy(log.id)}
                                  aria-label="Copy event id"
                                  className="rounded-[3px] p-0.5 transition-colors hover:bg-raised hover:text-ink"
                                >
                                  <Copy className="h-3 w-3" aria-hidden="true" />
                                </button>
                              </div>
                            </div>
                            <dl className="mt-1.5 grid grid-cols-2 gap-x-6 gap-y-1 text-[0.8125rem] sm:grid-cols-4">
                              <div className="min-w-0">
                                <dt className="meta-label">Actor</dt>
                                <dd className="truncate text-ink" title={log.actor_email || "system"}>
                                  {log.actor_email || "system"}
                                </dd>
                              </div>
                              <div className="min-w-0">
                                <dt className="meta-label">Client IP</dt>
                                <dd className="font-mono text-[0.8125rem] text-muted">{log.ip || "not recorded"}</dd>
                              </div>
                              <div className="min-w-0">
                                <dt className="meta-label">Target</dt>
                                <dd className="truncate font-mono text-[0.8125rem] text-muted" title={log.target_id}>
                                  {log.target_type || "unknown"}
                                  {log.target_id ? `: ${log.target_id}` : ""}
                                </dd>
                              </div>
                              <div className="min-w-0">
                                <dt className="meta-label">Recorded</dt>
                                <dd className="font-mono text-[0.8125rem] text-muted">{formatDateTime(log.created_at)}</dd>
                              </div>
                            </dl>
                            {metadata === "—" ? (
                              <p className="mt-1.5 text-[0.8125rem] text-faint">No metadata was attached to this event.</p>
                            ) : (
                              <pre className="mt-1.5 max-h-56 max-w-3xl overflow-auto rounded-[6px] border border-line bg-surface p-2.5 font-mono text-[0.8125rem] leading-relaxed text-muted">
                                {metadata}
                              </pre>
                            )}
                            <div className="mt-2 flex flex-wrap items-center gap-2">
                              <span className="meta-label">Chain hash</span>
                              <span className="min-w-0 break-all font-mono text-[0.8125rem] text-faint">
                                {log.entry_hash || "legacy row — written before hash chaining"}
                              </span>
                            </div>
                          </td>
                        </tr>
                      ) : null}
                    </Fragment>
                  );
                })}
                {virtual && bottomSpacer > 0 ? (
                  <tr aria-hidden="true">
                    <td colSpan={5} style={{ height: bottomSpacer, padding: 0, border: 0 }} />
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
          {next ? (
            <div className="flex items-center justify-center border-t border-line px-4 py-2.5">
              <Button type="button" size="sm" variant="outline" loading={loadingMore} onClick={() => void loadMore()}>
                Load older events
              </Button>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
