import { cn } from "@/lib/format";

export interface HealthTrendPoint {
  at: string;
  score: number;
  grade: string;
  commit_sha: string;
  label: string;
}

/**
 * HealthTrend draws one point per scored snapshot on a fixed 0–100 axis. The
 * axis is not rescaled to the data, so a small movement stays visually small:
 * the chart reports the real score rather than an exaggerated shape. Snapshots
 * written before scoring existed are omitted by the API, never plotted as zero.
 */
export function HealthTrend({ points, className }: { points: HealthTrendPoint[]; className?: string }) {
  if (points.length === 0) {
    return (
      <p className={cn("px-4 py-3 text-[0.875rem] leading-relaxed text-faint", className)}>
        No scored snapshots yet. A trend point is written each time a snapshot captures a health score, so this chart
        stays empty until the repository is indexed at least once with scoring enabled.
      </p>
    );
  }

  const width = 680;
  const height = 168;
  const padL = 34;
  const padR = 12;
  const padT = 14;
  const padB = 26;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;

  const x = (index: number) =>
    padL + (points.length === 1 ? innerW / 2 : (index / (points.length - 1)) * innerW);
  const y = (score: number) => padT + (1 - Math.max(0, Math.min(100, score)) / 100) * innerH;

  const line = points.map((point, index) => `${index === 0 ? "M" : "L"}${x(index).toFixed(1)},${y(point.score).toFixed(1)}`).join(" ");
  const area = `${line} L${x(points.length - 1).toFixed(1)},${padT + innerH} L${x(0).toFixed(1)},${padT + innerH} Z`;

  const latest = points[points.length - 1]!;
  const previous = points.length > 1 ? points[points.length - 2]! : null;
  const delta = previous ? latest.score - previous.score : 0;

  const gridlines = [100, 75, 50, 25, 0];
  const dateLabel = (iso: string) => {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "—";
    return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  };

  return (
    <div className={cn("px-4 py-3", className)}>
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <p className="font-mono text-[0.75rem] text-faint">
          {points.length} scored snapshot{points.length === 1 ? "" : "s"} · fixed 0–100 axis
        </p>
        <p className="font-mono text-[0.75rem] text-faint">
          latest{" "}
          <span className="text-ink">{latest.score}</span>
          <span className="text-faint">/100 · {latest.grade}</span>
          {previous ? (
            <span className={delta > 0 ? "text-success" : delta < 0 ? "text-danger" : "text-faint"}>
              {" "}
              ({delta > 0 ? "+" : ""}
              {delta})
            </span>
          ) : null}
        </p>
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={`Health score trend across ${points.length} snapshots, from ${points[0]!.score} to ${latest.score}.`}
        className="h-auto w-full"
      >
        {gridlines.map((value) => (
          <g key={value}>
            <line
              x1={padL}
              x2={width - padR}
              y1={y(value)}
              y2={y(value)}
              stroke="var(--line)"
              strokeWidth={value === 50 || value === 75 ? 1 : 0.75}
              strokeDasharray={value === 50 || value === 75 ? undefined : "3 4"}
            />
            <text
              x={padL - 6}
              y={y(value) + 4}
              textAnchor="end"
              fontSize={12}
              fill="var(--faint)"
              className="tabular"
            >
              {value}
            </text>
          </g>
        ))}

        <path d={area} fill="var(--accent)" fillOpacity={0.08} />
        <path d={line} fill="none" stroke="var(--accent)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />

        {points.map((point, index) => {
          const isLatest = index === points.length - 1;
          return (
            <g key={`${point.commit_sha}-${index}`}>
              <circle
                cx={x(index)}
                cy={y(point.score)}
                r={isLatest ? 3.5 : 2.5}
                fill={isLatest ? "var(--accent)" : "var(--surface)"}
                stroke="var(--accent)"
                strokeWidth={1.5}
              >
                <title>
                  {`${point.score}/100 · ${point.grade} · ${dateLabel(point.at)} · ${point.commit_sha.slice(0, 7) || "no commit"}`}
                </title>
              </circle>
            </g>
          );
        })}

        <text x={padL} y={height - 6} fontSize={12} fill="var(--faint)">
          {dateLabel(points[0]!.at)}
        </text>
        {points.length > 1 ? (
          <text x={width - padR} y={height - 6} textAnchor="end" fontSize={12} fill="var(--faint)">
            {dateLabel(latest.at)}
          </text>
        ) : null}
      </svg>
    </div>
  );
}
