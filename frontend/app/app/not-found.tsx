import Link from "next/link";

import { buttonStyles } from "@/components/ui/button";

export const metadata = { title: "Page not found" };

/** 404 inside the workspace, rendered with the shell still around it. */
export default function AppNotFound() {
  return (
    <div className="flex min-h-[60vh] items-center justify-center px-4 py-10">
      <div className="w-full max-w-md overflow-hidden rounded-card border border-line bg-surface shadow-card">
        <div className="border-b border-line px-4 py-3.5">
          <p className="font-mono text-[0.75rem] font-medium uppercase tracking-[0.1em] text-accent">
            404
          </p>
          <h1 className="mt-1 text-[1.0625rem] font-semibold leading-snug text-ink">
            That route is not part of this workspace
          </h1>
        </div>
        <div className="px-4 py-3.5">
          <p className="text-[0.875rem] leading-relaxed text-muted">
            Use the sidebar or the command palette to reach a repository surface. Press{" "}
            <kbd className="kbd">⌘K</kbd> from anywhere in the app.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 border-t border-line bg-shell px-4 py-3">
          <Link href="/app" className={buttonStyles("primary", "sm")}>
            Back to dashboard
          </Link>
          <Link href="/app/repositories" className={buttonStyles("outline", "sm")}>
            All repositories
          </Link>
        </div>
      </div>
    </div>
  );
}
