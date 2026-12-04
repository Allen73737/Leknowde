import { ApiErrorNote, NotIndexedNotice } from "@/components/app/error-note";
import { CodeExplainer } from "@/components/repo/code-explainer";
import { SectionHeading } from "@/components/ui/card";
import { getRepositoryBundle } from "@/lib/app-data";
import { safeGet } from "@/lib/server-api";
import type { TreeResponse } from "@/lib/types";

export const metadata = { title: "Code explainer" };

export default async function ExplainPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ path?: string; symbol?: string }>;
}) {
  const { id } = await params;
  const { path, symbol } = await searchParams;
  const bundle = await getRepositoryBundle(id);

  if (!bundle.data) {
    return <ApiErrorNote error={bundle.error} retryHref={`/app/repositories/${id}/explain`} />;
  }
  if (bundle.data.repository.status !== "ready") {
    return <NotIndexedNotice repositoryID={id} status={bundle.data.repository.status} />;
  }

  const tree = await safeGet<TreeResponse>(`/repositories/${id}/tree`);
  if (!tree.data) {
    return (
      <ApiErrorNote
        error={tree.error}
        retryHref={`/app/repositories/${id}/explain`}
        title="File list unavailable"
      />
    );
  }

  return (
    <div className="space-y-3">
      <SectionHeading
        eyebrow="Understand"
        title="Code explainer"
        description="A structured reading of one indexed file: what it contains, what it connects to and what deserves review. Every line is derived from stored facts, not generated prose."
      />
      <CodeExplainer
        repositoryID={id}
        repositoryName={bundle.data.repository.full_name}
        files={tree.data.files}
        initialPath={path}
        initialSymbol={symbol}
      />
    </div>
  );
}
