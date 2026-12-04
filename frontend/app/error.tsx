"use client";

import { ErrorPanel } from "@/components/ui/error-panel";

/**
 * Boundary for the whole application tree. Errors thrown inside the workspace
 * shell are caught by app/app/error.tsx first; this one catches everything
 * outside it, so the reader still gets a usable screen instead of a blank one.
 */
export default function RootError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-canvas px-4 py-10">
      <ErrorPanel
        digest={error.digest}
        onRetry={reset}
        homeHref="/"
        homeLabel="Return home"
      />
    </div>
  );
}
