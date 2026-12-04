"use client";

import { ErrorPanel } from "@/components/ui/error-panel";

export default function AppError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <div className="flex min-h-[70vh] items-center justify-center px-4 py-10">
      <ErrorPanel
        digest={error.digest}
        onRetry={reset}
        homeHref="/app"
        homeLabel="Back to dashboard"
      />
    </div>
  );
}
