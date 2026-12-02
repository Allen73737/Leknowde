import { formatDateTime, relativeTime } from "@/lib/format";

type Mode = "relative" | "absolute" | "both";

/**
 * Timestamp is the single convention for showing times in the app:
 *
 * - list rows show a relative time (`3h ago`) and expose the exact local time
 *   on hover and to screen readers through `<time dateTime>`;
 * - detail surfaces show the absolute time;
 * - `both` shows the absolute time with the relative time beside it.
 *
 * Rendering through `<time>` keeps the machine-readable ISO value in the DOM so
 * copy/paste and assistive technology never depend on the display format.
 */
export function Timestamp({
  iso,
  mode = "relative",
  className,
}: {
  iso: string | null | undefined;
  mode?: Mode;
  className?: string;
}) {
  if (!iso) return <span className={className}>—</span>;
  const absolute = formatDateTime(iso);
  const label = mode === "absolute" ? absolute : mode === "both" ? absolute : relativeTime(iso);

  return (
    <time dateTime={iso} title={absolute} className={className} suppressHydrationWarning>
      {label}
      {mode === "both" ? <span className="ml-1.5 text-faint">{relativeTime(iso)}</span> : null}
    </time>
  );
}
