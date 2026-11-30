"use client";

import { SignalSpine, type SignalTone } from "@/components/ui/signal";
import { formatNumber } from "@/lib/format";

const tones: Record<string, SignalTone> = {
  critical: "danger",
  high: "warning",
  medium: "accent",
  low: "neutral",
  info: "neutral",
};

const swatches: Record<string, string> = {
  critical: "bg-danger",
  high: "bg-warning",
  medium: "bg-accent",
  low: "bg-line-strong",
  info: "bg-line",
};

const order = ["critical", "high", "medium", "low", "info"];

/**
 * Severity composition as one proportional bar plus a count ledger. Two bars on
 * a chart axis waste vertical space and read as a dashboard cliché; a stacked
 * bar keeps the comparison exact and matches the ledger language used elsewhere.
 */
export function SeverityChart({ data }: { data: { severity: string; count: number }[] }) {
  const rows = order
    .map((severity) => ({
      severity,
      count: data.find((row) => row.severity === severity)?.count ?? 0,
    }))
    .filter((row) => row.count > 0);
  const total = rows.reduce((sum, row) => sum + row.count, 0);

  if (rows.length === 0) {
    return <p className="px-4 py-8 text-center text-[0.875rem] text-faint">No findings by severity.</p>;
  }

  return (
    <div className="px-4 py-4">
      <div className="flex items-baseline justify-between gap-3">
        <p className="text-[0.8125rem] text-muted">
          {formatNumber(total)} {total === 1 ? "finding" : "findings"} across{" "}
          {rows.length === 1 ? "one severity" : `${rows.length} severities`}
        </p>
        <span className="font-mono text-[0.75rem] text-faint">100%</span>
      </div>

      <SignalSpine
        className="mt-2.5"
        shortLabel="Finding severity composition"
        segments={rows.map((row) => ({
          label: row.severity,
          value: row.count,
          tone: tones[row.severity] ?? "neutral",
        }))}
      />

      <ul className="mt-3 divide-y divide-line/70 border-y border-line/70">
        {rows.map((row) => {
          const share = Math.round((row.count / total) * 100);
          return (
            <li key={row.severity} className="grid grid-cols-[auto_minmax(0,1fr)_auto_3rem] items-center gap-2.5 py-2">
              <span aria-hidden="true" className={`h-2 w-2 rounded-[1px] ${swatches[row.severity] ?? "bg-line"}`} />
              <span className="truncate text-[0.8125rem] capitalize text-ink">{row.severity}</span>
              <span className="tabular font-mono text-[0.75rem] text-muted">{formatNumber(row.count)}</span>
              <span className="tabular text-right font-mono text-[0.75rem] text-faint">{share}%</span>
            </li>
          );
        })}
      </ul>

      {rows.length === 1 ? (
        <p className="mt-2.5 text-[0.75rem] leading-relaxed text-faint">
          Every recorded finding carries the same severity, so there is no distribution to compare.
        </p>
      ) : null}
    </div>
  );
}
