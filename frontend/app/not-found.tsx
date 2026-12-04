import Link from "next/link";

import { buttonStyles } from "@/components/ui/button";

export const metadata = { title: "Page not found" };

export default function RootNotFound() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-canvas px-4 py-10">
      <div className="w-full max-w-md overflow-hidden rounded-card border border-line bg-surface shadow-card">
        <div className="border-b border-line px-4 py-3.5">
          <p className="font-mono text-[0.75rem] font-medium uppercase tracking-[0.1em] text-accent">
            404
          </p>
          <h1 className="mt-1 text-[1.0625rem] font-semibold leading-snug text-ink">
            This page does not exist
          </h1>
        </div>
        <div className="px-4 py-3.5">
          <p className="text-[0.875rem] leading-relaxed text-muted">
            The address may be mistyped, or the page may have moved. Nothing was deleted by this
            visit.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 border-t border-line bg-shell px-4 py-3">
          <Link href="/app" className={buttonStyles("primary", "sm")}>
            Open the workspace
          </Link>
          <Link href="/" className={buttonStyles("outline", "sm")}>
            Return home
          </Link>
        </div>
      </div>
    </div>
  );
}
