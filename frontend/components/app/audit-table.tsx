"use client";

import { Fragment, useEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronRight, ChevronsUpDown, Search } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/card";
import { Input, Select } from "@/components/ui/field";
import { cn, formatDateTime } from "@/lib/format";
import type { AuditLog } from "@/lib/types";

type SortKey = "time" | "action" | "actor" | "target";

function actionTone(action: string): "accent" | "danger" | "warning" | "success" | "neutral" {
  if (action.startsWith("integration.disconnect") || action.startsWith("user.delete") || action.startsWith("repository.delete")) {
    return "danger";
  }
  if (action.startsWith("integration") || action.startsWith("user.password") || action.startsWith("auth")) {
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

export function AuditTable({ logs }: { logs: AuditLog[] }) {
  const [query, setQuery] = useState("");
  const [target, setTarget] = useState("all");
  const [sort, setSort] = useState<{ key: SortKey; dir: "asc" | "desc" }>(readSort);
  const [openID, setOpenID] = useState<string | null>(null);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    params.set("sort", sort.key);
    params.set("dir", sort.dir);
    window.history.replaceState(null, "", `${window.location.pathname}?${params.toString()}`);
  }, [sort]);

  const targets = useMemo(() => {
    const unique = [...new Set(logs.map((log) => log.target_type).filter(Boolean))];
    return unique.sort();
  }, [logs]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return logs.filter((log) => {
      if (target !== "all" && log.target_type !== target) return false;
      if (!needle) return true;
      return (
        log.action.toLowerCase().includes(needle) ||
        log.actor_email.toLowerCase().includes(needle) ||
        log.target_id.toLowerCase().includes(needle) ||
        log.ip.toLowerCase().includes(needle)
      );
    });
  }, [logs, query, target]);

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
    return [...filtered].sort((a, b) => {
      const left = value(a);
      const right = value(b);
      if (typeof left === "number" && typeof right === "number") return (left - right) * direction;
      return String(left).localeCompare(String(right)) * direction;
    });
  }, [filtered, sort]);

  function applySort(key: SortKey) {
    setSort((current) => ({
      key,
      dir: current.key === key && current.dir === "asc" ? "desc" : "asc",
    }));
  }

  function SortHeader({
    column,
    label,
    className,
  }: {
    column: SortKey;
    label: string;
    className?: string;
  }) {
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
        <button
          type="button"
          onClick={() => applySort(column)}
          className="sort-button"
          data-sorted={active}
        >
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
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" aria-hidden="true" />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Filter by action, actor, target ID or IP"
            aria-label="Filter audit events"
            className="h-10 pl-9 text-[0.875rem]"
          />
        </div>
        <Select
          value={target}
          onChange={(event) => setTarget(event.target.value)}
          aria-label="Filter by target type"
          className="h-10 text-[0.875rem] sm:w-52"
        >
          <option value="all">All target types</option>
          {targets.map((value) => (
            <option key={value} value={value}>
              {value}
            </option>
          ))}
        </Select>
        <span className="shrink-0 tabular font-mono text-[0.75rem] text-faint">
          {sorted.length}/{logs.length}
        </span>
      </div>

      {logs.length === 0 ? (
        <div className="rounded-card border border-line bg-surface">
          <EmptyState
            icon={<Search className="h-5 w-5" aria-hidden="true" />}
            title="No audit events recorded"
            description="Sign-ins, workspace changes, repository actions and integration changes are written here with the acting account."
          />
        </div>
      ) : (
        <div className="overflow-hidden rounded-card border border-line bg-surface">
          <div className="max-h-[70vh] overflow-auto">
            <table className="ledger min-w-[760px]">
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
                {sorted.map((log) => {
                  const metadata = prettyMetadata(log.metadata);
                  const open = openID === log.id;
                  return (
                    <Fragment key={log.id}>
                      <tr className="align-top">
                        <td className="px-2 py-2 text-center">
                          <button
                            type="button"
                            onClick={() => setOpenID(open ? null : log.id)}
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
                        <td className="whitespace-nowrap font-mono text-[0.75rem] text-muted">
                          <span className="block">{formatDateTime(log.created_at)}</span>
                          <span className="mt-0.5 block text-faint" title="Client IP">
                            {log.ip || "—"}
                          </span>
                        </td>
                        <td className="whitespace-nowrap">
                          <Badge tone={actionTone(log.action)}>{log.action}</Badge>
                        </td>
                        <td className="max-w-[9rem] truncate text-[0.8125rem] text-ink" title={log.actor_email || "system"}>
                          {log.actor_email || "system"}
                        </td>
                        <td className="max-w-[10rem]">
                          <span className="block truncate text-[0.75rem] text-muted">
                            {log.target_type || "unknown"}
                          </span>
                          {log.target_id ? (
                            <span
                              className="mt-0.5 block truncate font-mono text-[0.75rem] text-faint"
                              title={log.target_id}
                            >
                              {log.target_id}
                            </span>
                          ) : null}
                        </td>
                      </tr>
                      {open ? (
                        <tr className="bg-canvas/60">
                          <td colSpan={5} className="px-4 py-3">
                            <div className="flex items-center justify-between gap-3">
                              <p className="meta-label">Recorded metadata</p>
                              <span className="font-mono text-[0.75rem] text-faint">{log.id}</span>
                            </div>
                            {metadata === "—" ? (
                              <p className="mt-1.5 text-[0.8125rem] text-faint">
                                No metadata was attached to this event.
                              </p>
                            ) : (
                              <pre className="mt-1.5 max-h-56 max-w-3xl overflow-auto rounded-[6px] border border-line bg-surface p-2.5 font-mono text-[0.75rem] leading-relaxed text-muted">
                                {metadata}
                              </pre>
                            )}
                          </td>
                        </tr>
                      ) : null}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
          {sorted.length === 0 ? (
            <p className="px-5 py-12 text-center text-[0.875rem] text-faint">
              No events match this filter.
            </p>
          ) : null}
        </div>
      )}
    </div>
  );
}
