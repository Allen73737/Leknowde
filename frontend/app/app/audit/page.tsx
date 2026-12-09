import { Activity, Info, ShieldCheck, Users } from "lucide-react";

import { ApiErrorNote } from "@/components/app/error-note";
import { AuditTable } from "@/components/app/audit-table";
import { Card, CardHeader, MetricBand, SectionHeading } from "@/components/ui/card";
import { safeGet } from "@/lib/server-api";
import type { AuditLogsResponse } from "@/lib/types";

export const metadata = { title: "Audit log" };

export default async function AuditPage() {
  const result = await safeGet<AuditLogsResponse>("/audit-logs?limit=150&facets=1");

  if (!result.data) {
    return (
      <div className="space-y-3">
        <SectionHeading title="Audit log" />
        <ApiErrorNote error={result.error} retryHref="/app/audit" />
      </div>
    );
  }

  const logs = result.data.logs ?? [];
  const total = result.data.total ?? logs.length;
  const actions = result.data.actions ?? [];
  const targetTypes = result.data.target_types ?? [];
  const actors = new Set(logs.map((log) => log.actor_email).filter(Boolean));
  const integrationEvents = logs.filter((log) => log.action.startsWith("integration.")).length;
  const workspaceEvents = logs.filter((log) => log.action.startsWith("workspace.")).length;
  const hashed = logs.filter((log) => Boolean(log.entry_hash)).length;

  return (
    <div className="space-y-3">
      <SectionHeading
        eyebrow="Governance"
        title="Audit log"
        description="Server-recorded actions for this organization. Each row names the actor, the target, the client IP and the request time, and is linked to the previous entry with a SHA-256 hash chain."
        meta={[
          { label: "Events", value: String(total).padStart(3, "0") },
          { label: "Actors", value: String(actors.size).padStart(2, "0") },
          { label: "Integration events", value: String(integrationEvents).padStart(2, "0") },
        ]}
        action={<ShieldCheck className="h-4 w-4 text-faint" aria-hidden="true" />}
      />

      <MetricBand
        items={[
          { label: "Events", value: total, hint: "All matching rows" },
          { label: "Actors", value: actors.size, hint: "Distinct emails in this page" },
          { label: "Integration changes", value: integrationEvents, hint: "In this page" },
          { label: "Hashed rows", value: hashed, hint: `${logs.length - hashed} legacy in this page` },
        ]}
      />

      <div className="space-y-3">
        <div className="min-w-0">
          <AuditTable
            initial={logs}
            initialTotal={total}
            initialNext={result.data.next ?? ""}
            actions={actions}
            targetTypes={targetTypes}
          />
        </div>

        <div className="grid gap-3 md:grid-cols-2">
          <Card>
            <CardHeader
              title="Integrity and export"
              description="Every new entry stores prev_hash and entry_hash."
              icon={<Activity className="h-4 w-4" aria-hidden="true" />}
            />
            <ul className="space-y-1.5 px-4 py-3 text-[0.8125rem] leading-relaxed text-muted">
              <li>The digest covers the previous hash plus every field on the row.</li>
              <li>“Verify chain” recomputes the whole ledger and reports broken links.</li>
              <li>Export writes the current filter to CSV or PDF, up to 2,000 rows; the PDF is a readable snapshot, not a signed file.</li>
              <li>Rows written before this build have no hash and are counted as legacy, not tampered.</li>
            </ul>
            <div className="border-t border-line px-4 py-2.5">
              <p className="flex items-start gap-2 text-[0.75rem] leading-relaxed text-faint">
                <Info className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
                The chain detects edits made through the database, but it is not a signed ledger and does not stop
                someone with full write access from rewriting the chain itself.
              </p>
            </div>
          </Card>

          <Card>
            <CardHeader
              title="Retention and access"
              description="No retention job is configured in this build."
              icon={<Users className="h-4 w-4" aria-hidden="true" />}
            />
            <div className="px-4 py-3 text-[0.8125rem] leading-relaxed text-muted">
              <p>
                Any authenticated member of the organization can read these events. Rows persist until the database is
                cleaned; there is no automatic expiry and no external SIEM forwarding.
              </p>
              <p className="mt-2 text-[0.75rem] text-faint">
                Account deletion is a soft delete: the user row is anonymized and credentials are revoked, so earlier
                audit rows remain and join to an anonymous address rather than a live account.
              </p>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
