"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronUp, ChevronsUpDown, ScanSearch, Search } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Input, Select } from "@/components/ui/field";
import { cn, formatNumber } from "@/lib/format";
import type { Symbol } from "@/lib/types";

type SortKey = "kind" | "name" | "file" | "lines";

function readSort(): { key: SortKey; dir: "asc" | "desc" } {
  if (typeof window === "undefined") return { key: "name", dir: "asc" };
  const params = new URLSearchParams(window.location.search);
  const key = params.get("sort");
  const dir = params.get("dir");
  const allowed: SortKey[] = ["kind", "name", "file", "lines"];
  return {
    key: allowed.includes(key as SortKey) ? (key as SortKey) : "name",
    dir: dir === "desc" ? "desc" : "asc",
  };
}

export function SymbolTable({
  repositoryID,
  symbols,
  total,
}: {
  repositoryID: string;
  symbols: Symbol[];
  total: number;
}) {
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState("all");
  const [onlyExported, setOnlyExported] = useState(false);
  const [sort, setSort] = useState<{ key: SortKey; dir: "asc" | "desc" }>(readSort);
  const [visible, setVisible] = useState(200);

  /* A new filter starts from the top of its own result set. */
  useEffect(() => {
    setVisible(200);
  }, [query, kind, onlyExported]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    params.set("sort", sort.key);
    params.set("dir", sort.dir);
    window.history.replaceState(null, "", `${window.location.pathname}?${params.toString()}`);
  }, [sort]);

  const kinds = useMemo(() => {
    const counts = new Map<string, number>();
    for (const symbol of symbols) counts.set(symbol.kind, (counts.get(symbol.kind) ?? 0) + 1);
    return [...counts.entries()].sort((a, b) => b[1] - a[1]);
  }, [symbols]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return symbols.filter((symbol) => {
      if (kind !== "all" && symbol.kind !== kind) return false;
      if (onlyExported && !symbol.exported) return false;
      if (!needle) return true;
      return (
        symbol.name.toLowerCase().includes(needle) ||
        symbol.qualified_name.toLowerCase().includes(needle) ||
        symbol.file_path.toLowerCase().includes(needle) ||
        symbol.signature.toLowerCase().includes(needle)
      );
    });
  }, [symbols, query, kind, onlyExported]);

  const sorted = useMemo(() => {
    const value = (symbol: Symbol): string | number => {
      switch (sort.key) {
        case "kind":
          return symbol.kind;
        case "file":
          return symbol.file_path;
        case "lines":
          return symbol.start_line;
        default:
          return symbol.qualified_name || symbol.name;
      }
    };
    const direction = sort.dir === "asc" ? 1 : -1;
    return [...filtered].sort((a, b) => {
      const left = value(a);
      const right = value(b);
      if (typeof left === "number" && typeof right === "number") {
        return (left - right) * direction;
      }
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
    align = "left",
  }: {
    column: SortKey;
    label: string;
    align?: "left" | "right";
  }) {
    const active = sort.key === column;
    const Icon = !active ? ChevronsUpDown : sort.dir === "asc" ? ChevronUp : ChevronDown;
    return (
      <th
        scope="col"
        aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}
        className={cn(
          "sticky top-0 z-10 whitespace-nowrap border-b border-line bg-shell px-3 py-2 text-left font-medium",
          align === "right" && "text-right",
        )}
      >
        <button
          type="button"
          onClick={() => applySort(column)}
          className={cn("sort-button", align === "right" && "justify-end")}
          data-sorted={active}
        >
          {label}
          <Icon className={cn("h-3 w-3", active ? "text-accent" : "text-faint")} aria-hidden="true" />
        </button>
      </th>
    );
  }

  return (
    <div className="overflow-hidden rounded-card border border-line bg-surface">
      <div className="flex flex-col gap-2 border-b border-line p-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          <label className="relative">
            <span className="sr-only">Search symbols</span>
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-faint" />
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Name, signature or path"
              className="h-9 w-64 pl-8 text-[0.8125rem]"
            />
          </label>
          <Select
            aria-label="Symbol kind"
            value={kind}
            onChange={(event) => setKind(event.target.value)}
            className="h-9 w-auto text-[0.8125rem]"
          >
            <option value="all">All kinds ({symbols.length})</option>
            {kinds.map(([value, count]) => (
              <option key={value} value={value}>
                {value} ({count})
              </option>
            ))}
          </Select>
          <label className="tap-target flex cursor-pointer items-center gap-1.5 text-[0.8125rem] text-muted">
            <input
              type="checkbox"
              checked={onlyExported}
              onChange={(event) => setOnlyExported(event.target.checked)}
              className="h-3.5 w-3.5 accent-[var(--accent)]"
            />
            Exported only
          </label>
        </div>
        <p className="font-mono text-[0.8125rem] text-faint">
          {formatNumber(sorted.length)} match · {formatNumber(total)} indexed
          {total > symbols.length ? ` (first ${formatNumber(symbols.length)} loaded)` : ""}
        </p>
      </div>

      {sorted.length === 0 ? (
        <p className="px-4 py-10 text-center text-[0.8125rem] text-faint">No symbols match this filter.</p>
      ) : (
        <div className="max-h-[680px] overflow-auto">
          <table className="w-full border-collapse text-left text-[0.8125rem]">
            <thead>
              <tr className="text-[0.8125rem] uppercase tracking-[0.1em] text-faint">
                <SortHeader column="kind" label="Kind" />
                <SortHeader column="name" label="Name" />
                <SortHeader column="file" label="File" />
                <SortHeader column="lines" label="Lines" align="right" />
                <th
                  scope="col"
                  className="sticky top-0 z-10 whitespace-nowrap border-b border-line bg-shell px-3 py-2 text-left font-medium"
                >
                  Flags
                </th>
                <th
                  scope="col"
                  className="sticky top-0 z-10 whitespace-nowrap border-b border-line bg-shell px-3 py-2 text-right font-medium"
                >
                  <span className="sr-only">Explain</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {sorted.slice(0, visible).map((symbol) => (
                <tr key={symbol.id} className="border-b border-line/70 last:border-0 hover:bg-raised/40">
                  <td className="whitespace-nowrap px-3 py-2 align-top">
                    <Badge>{symbol.kind}</Badge>
                  </td>
                  <td className="max-w-sm px-3 py-2 align-top">
                    <p className="truncate font-mono text-[0.8125rem] text-ink">
                      {symbol.qualified_name || symbol.name}
                    </p>
                    {symbol.signature ? (
                      <p className="mt-0.5 truncate font-mono text-[0.8125rem] text-faint">{symbol.signature}</p>
                    ) : null}
                    {symbol.doc_comment ? (
                      <p className="mt-1 line-clamp-2 text-[0.8125rem] leading-relaxed text-muted">
                        {symbol.doc_comment}
                      </p>
                    ) : null}
                  </td>
                  <td className="max-w-xs px-3 py-2 align-top">
                    <Link
                      href={`/app/repositories/${repositoryID}/explorer?path=${encodeURIComponent(symbol.file_path)}&line=${symbol.start_line}`}
                      className="row-link block truncate font-mono text-[0.8125rem] text-accent hover:underline"
                    >
                      {symbol.file_path}
                    </Link>
                  </td>
                  <td className="tabular whitespace-nowrap px-3 py-2 text-right align-top font-mono text-[0.8125rem] text-faint">
                    {symbol.start_line}–{symbol.end_line}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 align-top">
                    {symbol.exported ? (
                      <Badge tone="accent">exported</Badge>
                    ) : (
                      <span className="text-[0.8125rem] text-faint">internal</span>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-right align-top">
                    <Link
                      href={`/app/repositories/${repositoryID}/explain?path=${encodeURIComponent(symbol.file_path)}&symbol=${encodeURIComponent(symbol.qualified_name || symbol.name)}`}
                      title={`Explain ${symbol.name}`}
                      className="tap-target inline-flex h-6 items-center gap-1 rounded-[4px] border border-line bg-canvas px-1.5 font-mono text-[0.8125rem] text-faint transition-colors hover:border-line-strong hover:text-accent"
                    >
                      <ScanSearch className="h-3 w-3" aria-hidden="true" />
                      explain
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {sorted.length > visible ? (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-3 py-2.5">
              <p className="text-[0.8125rem] text-faint">
                Showing {formatNumber(visible)} of {formatNumber(sorted.length)} matching symbols.
                {total > symbols.length
                  ? ` The server returned the first ${formatNumber(symbols.length)} of ${formatNumber(total)}; search in the code viewer for the rest.`
                  : ""}
              </p>
              <button
                type="button"
                onClick={() => setVisible((current) => current + 200)}
                className="tap-target inline-flex h-7 items-center rounded-[5px] border border-line bg-canvas px-2.5 text-[0.8125rem] font-medium text-ink transition-colors hover:border-line-strong"
              >
                Show 200 more
              </button>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
