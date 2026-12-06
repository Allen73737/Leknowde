import { ShieldCheck } from "lucide-react";

import { ApiErrorNote, NotIndexedNotice } from "@/components/app/error-note";
import { GuardrailConsole } from "@/components/repo/guardrail-console";
import { Badge } from "@/components/ui/badge";
import { SectionHeading } from "@/components/ui/card";
import { getRepositoryBundle } from "@/lib/app-data";
import { safeGet } from "@/lib/server-api";
import type { PoliciesResponse } from "@/lib/types";

export const metadata = { title: "Guardrails" };

export default async function GuardrailsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const bundle = await getRepositoryBundle(id);

  if (!bundle.data) {
    return <ApiErrorNote error={bundle.error} retryHref={`/app/repositories/${id}/guardrails`} />;
  }
  if (bundle.data.repository.status !== "ready") {
    return <NotIndexedNotice repositoryID={id} status={bundle.data.repository.status} />;
  }

  const result = await safeGet<PoliciesResponse>(`/repositories/${id}/policies`);
  if (!result.data) {
    return (
      <ApiErrorNote
        error={result.error}
        retryHref={`/app/repositories/${id}/guardrails`}
        title="Guardrails unavailable"
      />
    );
  }

  return (
    <div className="space-y-3">
      <SectionHeading
        eyebrow="Govern"
        title="Guardrails"
        description="Policy-as-code for the indexed snapshot: health floor, cycle budget, finding budgets, ownership floor, documentation currency and forbidden dependency directions. Every verdict is deterministic and stored with the commit it evaluated."
        action={
          <Badge tone="accent">
            <ShieldCheck className="h-3 w-3" aria-hidden="true" /> deterministic
          </Badge>
        }
      />
      <GuardrailConsole
        repositoryID={id}
        repositoryName={bundle.data.repository.full_name}
        branch={result.data.branch}
        initialPolicies={result.data.policies ?? []}
      />
    </div>
  );
}
