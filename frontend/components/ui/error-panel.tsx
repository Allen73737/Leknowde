"use client";

import Link from "next/link";
import { useState } from "react";
import { AlertTriangle, ArrowLeft, Check, Copy, RefreshCw } from "lucide-react";

import { buttonStyles } from "@/components/ui/button";

/**
 * Shared failure surface for error boundaries.
 *
 * It shows the Next.js digest when one exists and nothing else: stack traces
 * and internal messages stay out of the interface. Retrying re-mounts the
 * failed segment; the reference is the only thing worth relaying to support.
 */
export function ErrorPanel({
  title = "This view stopped rendering",
  message = "An unexpected error interrupted the page. Retrying remounts it without reloading your session.",
  digest,
  onRetry,
  homeHref = "/app",
  homeLabel = "Back to dashboard",
}: {
  title?: string;
  message?: string;
  digest?: string;
  onRetry?: () => void;
  homeHref?: string;
  homeLabel?: string;
}) {
  const [copied, setCopied] = useState(false);

  async function copyReference() {
    if (!digest) return;
    try {
      await navigator.clipboard.writeText(digest);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      /* The digest is visible on screen, so copying is only a convenience. */
    }
  }

  return (
    <div className="w-full max-w-md overflow-hidden rounded-card border border-line bg-surface shadow-card">
      <div className="flex items-start gap-3 border-b border-line px-4 py-3.5">
        <span className="mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-[6px] border border-danger/30 bg-danger/10">
          <AlertTriangle className="h-3.5 w-3.5 text-danger" aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <p className="text-[0.75rem] font-medium uppercase tracking-[0.1em] text-faint">Unexpected error</p>
          <h1 className="mt-1 text-[1.0625rem] font-semibold leading-snug text-ink">{title}</h1>
        </div>
      </div>

      <div className="space-y-3 px-4 py-3.5">
        <p className="text-[0.875rem] leading-relaxed text-muted">{message}</p>

        {digest ? (
          <div className="flex items-center justify-between gap-2 rounded-[6px] border border-line bg-canvas px-2.5 py-1.5">
            <span className="min-w-0 truncate font-mono text-[0.75rem] text-faint">
              reference {digest}
            </span>
            <button
              type="button"
              onClick={() => void copyReference()}
              className="tap-target inline-flex h-6 shrink-0 items-center gap-1 rounded-[4px] border border-line bg-surface px-1.5 font-mono text-[0.75rem] text-muted transition-colors hover:border-line-strong hover:text-ink"
            >
              {copied ? (
                <Check className="h-3 w-3 text-success" aria-hidden="true" />
              ) : (
                <Copy className="h-3 w-3" aria-hidden="true" />
              )}
              {copied ? "copied" : "copy"}
            </button>
          </div>
        ) : null}

        <p className="text-[0.75rem] leading-relaxed text-faint">
          If it keeps happening, quote the reference above when reporting it.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2 border-t border-line bg-shell px-4 py-3">
        {onRetry ? (
          <button type="button" onClick={onRetry} className={buttonStyles("primary", "sm")}>
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Try again
          </button>
        ) : null}
        <Link href={homeHref} className={buttonStyles("outline", "sm")}>
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          {homeLabel}
        </Link>
      </div>
    </div>
  );
}
