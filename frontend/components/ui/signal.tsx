import { cn, initials } from "@/lib/format";

export type SignalTone = "danger" | "warning" | "success" | "accent" | "neutral";

const segmentTone: Record<SignalTone, string> = {
  danger: "bg-danger",
  warning: "bg-warning",
  success: "bg-success",
  accent: "bg-accent",
  neutral: "bg-line-strong",
};

export interface SignalSegment {
  label: string;
  value: number;
  tone: SignalTone;
}

/**
 * SignalSpine — a proportional bar built only from counts the API returned.
 * It is not a sparkline and never implies a trend that is not stored.
 */
export function SignalSpine({
  segments,
  className,
  shortLabel,
  legend = false,
}: {
  segments: SignalSegment[];
  className?: string;
  shortLabel: string;
  legend?: boolean;
}) {
  const visible = segments.filter((segment) => segment.value > 0);
  const total = visible.reduce((sum, segment) => sum + segment.value, 0);
  if (total === 0) return null;

  return (
    <div className={cn("min-w-0", className)}>
      <div
        role="img"
        aria-label={`${shortLabel}: ${visible
          .map((segment) => `${segment.value} ${segment.label}`)
          .join(", ")}`}
        className="flex h-1.5 w-full gap-px overflow-hidden rounded-[2px] bg-raised"
      >
        {visible.map((segment) => (
          <span
            key={segment.label}
            title={`${segment.label}: ${segment.value}`}
            className={cn("h-full flex-none", segmentTone[segment.tone])}
            style={{
              width: `${(segment.value / total) * 100}%`,
              minWidth: "3px",
            }}
          />
        ))}
      </div>
      {legend ? (
        <ul className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
          {visible.map((segment) => (
            <li
              key={segment.label}
              className="inline-flex items-center gap-1.5 font-mono text-[0.75rem] text-faint"
            >
              <span
                aria-hidden="true"
                className={cn("h-1.5 w-1.5 rounded-[1px]", segmentTone[segment.tone])}
              />
              <span className="capitalize">{segment.label}</span>
              <span className="tabular text-muted">{segment.value}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/**
 * RepoGlyph — two initials plus a 2px status tick. The tick encodes repository
 * state from the API; it is not decorative colour.
 */
export function RepoGlyph({
  name,
  status,
  className,
  size = 28,
}: {
  name: string;
  status: string;
  className?: string;
  size?: number;
}) {
  const ready = status === "ready";
  const active = ["indexing", "queued", "running", "pending"].includes(status);
  const failed = status === "failed";
  return (
    <span
      title={`${name} · ${status}`}
      style={{ width: size, height: size }}
      className={cn(
        "relative grid shrink-0 place-items-center overflow-hidden rounded-[5px] border border-line bg-shell font-mono text-[0.75rem] font-semibold leading-none",
        ready ? "text-ink" : "text-faint",
        className,
      )}
    >
      {initials(name)}
      <span
        aria-hidden="true"
        className={cn(
          "absolute inset-x-1 bottom-0 h-[2px]",
          ready && "bg-accent",
          active && "bg-warning",
          failed && "bg-danger",
          !ready && !active && !failed && "bg-line-strong",
        )}
      />
    </span>
  );
}
