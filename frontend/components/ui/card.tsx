import type { ReactNode } from "react";

import { AnimatedNumber } from "@/components/ui/animated-number";
import { cn } from "@/lib/format";

/** Strings are counted up client-side; any other node renders untouched. */
function Figure({ value }: { value: ReactNode }) {
  return typeof value === "string" || typeof value === "number" ? (
    <AnimatedNumber value={String(value)} />
  ) : (
    <>{value}</>
  );
}

export function Card({
  children,
  className,
  as: Tag = "div",
  interactive = false,
}: {
  children: ReactNode;
  className?: string;
  as?: "div" | "section" | "article" | "li";
  interactive?: boolean;
}) {
  return (
    <Tag
      className={cn(
        "min-w-0 rounded-card border border-line bg-surface shadow-card",
        interactive && "card-hover",
        className,
      )}
    >
      {children}
    </Tag>
  );
}

export function CardHeader({
  title,
  description,
  action,
  className,
  icon,
  meta,
}: {
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  className?: string;
  icon?: ReactNode;
  meta?: ReactNode;
}) {
  return (
    <div
      className={cn(
        "flex items-start justify-between gap-x-4 gap-y-1 border-b border-line px-4 py-3",
        className,
      )}
    >
      <div className="flex min-w-0 items-start gap-2.5">
        {icon ? (
          <div className="mt-px flex h-6 w-6 shrink-0 items-center justify-center rounded-[5px] border border-line bg-shell text-accent/80 shadow-[inset_0_1px_0_rgb(255_255_255/0.04)]">
            {icon}
          </div>
        ) : null}
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <h2 className="truncate text-[0.9375rem] font-semibold tracking-[-0.012em] text-ink">
              {title}
            </h2>
            {meta ? <div className="shrink-0">{meta}</div> : null}
          </div>
          {description ? (
            <p className="mt-1 max-w-2xl text-pretty text-[0.8125rem] leading-relaxed text-muted">
              {description}
            </p>
          ) : null}
        </div>
      </div>
      {action ? <div className="ml-auto shrink-0 pt-0.5">{action}</div> : null}
    </div>
  );
}

export function CardBody({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return <div className={cn("px-4 py-3.5", className)}>{children}</div>;
}

export function CardFooter({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("border-t border-line px-4 py-2.5", className)}>{children}</div>
  );
}

export function SectionHeading({
  eyebrow,
  title,
  description,
  action,
  meta,
  className,
}: {
  eyebrow?: string;
  title: ReactNode;
  description?: string;
  action?: ReactNode;
  meta?: { label: string; value: ReactNode }[];
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-col gap-3 border-b border-line pb-3.5 sm:flex-row sm:items-end sm:justify-between",
        className,
      )}
    >
      <div className="min-w-0">
        {eyebrow ? (
          <p className="meta-label mb-2.5 flex items-center gap-2">
            <span aria-hidden="true" className="relative flex h-1.5 w-1.5">
              <span className="live-dot h-1.5 w-1.5 bg-accent" />
            </span>
            <span aria-hidden="true" className="h-px w-5 bg-accent/50" />
            {eyebrow}
          </p>
        ) : null}
        <h1 className="font-display text-[1.75rem] font-semibold leading-[1.14] tracking-[-0.02em] text-ink text-balance sm:text-[2.25rem]">
          {title}
        </h1>
        {description ? (
          <p className="mt-2 max-w-3xl text-pretty text-[0.9375rem] leading-relaxed text-muted">{description}</p>
        ) : null}
        {meta && meta.length > 0 ? (
          <dl className="mt-3.5 flex flex-wrap items-center gap-1.5">
            {meta.map((item) => (
              <div
                key={item.label}
                className="flex min-w-0 items-baseline gap-1.5 rounded-[5px] border border-line/70 bg-shell/60 px-2 py-1"
              >
                <dt className="meta-label">{item.label}</dt>
                <dd className="tabular truncate font-mono text-[0.8125rem] text-ink">{item.value}</dd>
              </div>
            ))}
          </dl>
        ) : null}
      </div>
      {action ? <div className="shrink-0 pb-0.5">{action}</div> : null}
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  description,
  action,
  className,
}: {
  icon?: ReactNode;
  title: string;
  description?: string;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "relative isolate flex animate-fade-in flex-col items-center justify-center px-6 py-14 text-center",
        className,
      )}
    >
      {icon ? (
        <div className="relative mb-5 flex h-11 w-11 items-center justify-center rounded-[9px] border border-line bg-shell text-accent shadow-card">
          {icon}
          <span aria-hidden="true" className="absolute -inset-[5px] rounded-[12px] border border-line/50" />
          <span aria-hidden="true" className="absolute -inset-[11px] rounded-[16px] border border-dashed border-line/30" />
        </div>
      ) : null}
      <h3 className="font-display text-[1rem] font-semibold tracking-[-0.01em] text-ink">{title}</h3>
      {description ? (
        <p className="mt-1.5 max-w-md text-[0.9375rem] leading-relaxed text-muted">{description}</p>
      ) : null}
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  );
}

export function Stat({
  label,
  value,
  hint,
  tone,
  className,
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  tone?: "default" | "danger" | "warning" | "success";
  className?: string;
}) {
  const toneClass =
    tone === "danger"
      ? "text-danger"
      : tone === "warning"
        ? "text-warning"
        : tone === "success"
          ? "text-success"
          : "text-ink";
  return (
    <div
      className={cn(
        "min-w-0 rounded-card border border-line bg-surface px-4 py-4 shadow-card hover:border-line-strong",
        className,
      )}
    >
      <span aria-hidden="true" className="tick mb-2.5" />
      <p className="meta-label">{label}</p>
      <p
        className={cn(
          "tabular mt-1.5 font-display text-[1.75rem] font-semibold leading-none tracking-[-0.035em]",
          toneClass,
        )}
      >
        <Figure value={value} />
      </p>
      {hint ? <p className="mt-2 text-[0.75rem] leading-snug text-muted">{hint}</p> : null}
    </div>
  );
}

export function MetricBand({
  items,
  className,
}: {
  items: {
    label: string;
    value: ReactNode;
    hint?: ReactNode;
    tone?: "default" | "danger" | "warning" | "success";
  }[];
  className?: string;
}) {
  return (
    <div
      className={cn(
        "stagger grid grid-cols-2 gap-px overflow-hidden rounded-card border border-line bg-line shadow-card lg:grid-cols-4",
        className,
      )}
    >
      {items.map((item, index) => {
        const toneClass =
          item.tone === "danger"
            ? "text-danger"
            : item.tone === "warning"
              ? "text-warning"
              : item.tone === "success"
                ? "text-success"
                : "text-ink";
        return (
          <div key={item.label} className="group/metric min-w-0 bg-surface px-4 py-4">
            <span
              aria-hidden="true"
              className={cn(
                "absolute inset-x-0 top-0 h-px origin-left transition-transform duration-500 ease-smooth",
                index === 0
                  ? "bg-accent/55"
                  : "scale-x-0 bg-accent/40 group-hover/metric:scale-x-100",
              )}
            />
            <span aria-hidden="true" className="tick mb-2.5" />
            <p className="meta-label">{item.label}</p>
            <p
              className={cn(
                "tabular mt-1.5 font-display text-[1.75rem] font-semibold leading-none tracking-[-0.035em]",
                toneClass,
              )}
            >
              <Figure value={item.value} />
            </p>
            {item.hint ? (
              <p className="mt-2 text-[0.75rem] leading-snug text-muted">{item.hint}</p>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

export function InlineNotice({
  tone = "neutral",
  title,
  children,
  className,
}: {
  tone?: "neutral" | "warning" | "danger" | "success";
  title?: string;
  children: ReactNode;
  className?: string;
}) {
  const toneClass = {
    neutral: "border-line bg-shell text-muted",
    warning: "border-warning/40 bg-warning/5 text-warning",
    danger: "border-danger/40 bg-danger/5 text-danger",
    success: "border-success/40 bg-success/5 text-success",
  }[tone];
  return (
    <div
      role={tone === "danger" ? "alert" : "status"}
      aria-live={tone === "danger" ? "assertive" : "polite"}
      className={cn(
        "rounded-[7px] border px-3.5 py-3 text-[0.8125rem] leading-relaxed",
        toneClass,
        className,
      )}
    >
      {title ? <p className="mb-1 font-semibold text-ink">{title}</p> : null}
      {children}
    </div>
  );
}
