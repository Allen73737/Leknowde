"use client";

import Link from "next/link";
import { useState } from "react";
import {
  AlertTriangle,
  Download,
  FileCode2,
  FileDown,
  PackageCheck,
  RefreshCw,
  ShieldAlert,
  Upload,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { Field, Textarea } from "@/components/ui/field";
import { useToast } from "@/components/ui/toast";
import { apiClient, apiPost } from "@/lib/client-api";
import { formatDateTime, formatNumber } from "@/lib/format";
import { buildSupplyChainPdf } from "@/lib/supplychain-pdf";
import type {
  AdvisoriesResponse,
  LicensesResponse,
  OSVAdvisory,
  RiskResponse,
} from "@/lib/types";

function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

function severityBadgeTone(severity: string): "success" | "accent" | "warning" | "danger" | "neutral" {
  switch (severity.toLowerCase()) {
    case "critical":
    case "high":
      return "danger";
    case "medium":
      return "warning";
    case "low":
      return "neutral";
    default:
      return "neutral";
  }
}

const ADVISORY_PLACEHOLDER = JSON.stringify(
  [
    {
      advisory_id: "LOCAL-EXAMPLE-1",
      ecosystem: "npm",
      package_name: "example-package",
      summary: "Replace this placeholder with a reviewed advisory record",
      severity: "high",
      affected_versions: "<1.0.0",
      fixed_version: "1.0.0",
    },
  ],
  null,
  2,
);

export function SupplyChainConsole({
  repositoryID,
  repositoryName,
  branch,
  pathScope,
  workspaceID,
  initialLicenses,
  initialRisk,
  initialAdvisories,
}: {
  repositoryID: string;
  repositoryName: string;
  branch: string;
  pathScope: string;
  workspaceID: string;
  initialLicenses: LicensesResponse | null;
  initialRisk: RiskResponse | null;
  initialAdvisories: AdvisoriesResponse | null;
}) {
  const toast = useToast();
  const [licenses, setLicenses] = useState<LicensesResponse | null>(initialLicenses);
  const [risk, setRisk] = useState<RiskResponse | null>(initialRisk);
  const [advisories, setAdvisories] = useState<OSVAdvisory[]>(initialAdvisories?.advisories ?? []);
  const [scanBusy, setScanBusy] = useState(false);
  const [pdfBusy, setPdfBusy] = useState(false);
  const [importBusy, setImportBusy] = useState(false);
  const [importText, setImportText] = useState("");
  const [importError, setImportError] = useState("");
  const [importStatus, setImportStatus] = useState("");
  const [error, setError] = useState("");

  async function refreshAll() {
    setScanBusy(true);
    setError("");
    try {
      const [nextRisk, nextLicenses, nextAdvisories] = await Promise.all([
        apiClient<RiskResponse>(`/repositories/${repositoryID}/risk?branch=${encodeURIComponent(branch)}`),
        apiClient<LicensesResponse>(`/repositories/${repositoryID}/licenses?branch=${encodeURIComponent(branch)}`),
        workspaceID
          ? apiClient<AdvisoriesResponse>(`/workspaces/${workspaceID}/advisories`)
          : Promise.resolve(null),
      ]);
      setRisk(nextRisk);
      setLicenses(nextLicenses);
      if (nextAdvisories) setAdvisories(nextAdvisories.advisories ?? []);
      toast.push({
        tone: "neutral",
        title: "Scan refreshed",
        description: "Deterministic scan re-run against the indexed snapshot.",
      });
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "Could not refresh the scan.";
      setError(message);
      toast.push({ tone: "danger", title: "Scan failed", description: message });
    } finally {
      setScanBusy(false);
    }
  }

  async function importAdvisories() {
    setImportError("");
    setImportStatus("");
    let parsed: unknown;
    try {
      parsed = JSON.parse(importText);
    } catch {
      setImportError("The import payload must be valid JSON.");
      return;
    }
    let records: unknown[];
    if (Array.isArray(parsed)) {
      records = parsed;
    } else if (parsed && typeof parsed === "object" && Array.isArray((parsed as { advisories?: unknown }).advisories)) {
      records = (parsed as { advisories: unknown[] }).advisories;
    } else {
      setImportError('Send a JSON array of advisory records, or an object with an "advisories" array.');
      return;
    }
    if (records.length === 0) {
      setImportError("At least one advisory record is required.");
      return;
    }
    if (records.length > 500) {
      setImportError("At most 500 advisory records can be imported in one request.");
      return;
    }
    setImportBusy(true);
    try {
      const result = await apiPost<{ imported: number; note: string }>(
        `/workspaces/${workspaceID}/advisories/import`,
        { advisories: records },
      );
      setImportStatus(`Imported ${result.imported} record${result.imported === 1 ? "" : "s"}. ${result.note}`);
      setImportText("");
      toast.push({
        tone: "success",
        title: "Advisories imported",
        description: `${result.imported} record${result.imported === 1 ? "" : "s"} stored with their import timestamp.`,
      });
      const [nextAdvisories, nextRisk] = await Promise.all([
        apiClient<AdvisoriesResponse>(`/workspaces/${workspaceID}/advisories`),
        apiClient<RiskResponse>(`/repositories/${repositoryID}/risk?branch=${encodeURIComponent(branch)}`),
      ]);
      setAdvisories(nextAdvisories.advisories ?? []);
      setRisk(nextRisk);
    } catch (cause) {
      setImportError(cause instanceof Error ? cause.message : "Could not import the advisory records.");
    } finally {
      setImportBusy(false);
    }
  }

  async function downloadPdf() {
    if (!licenses || !risk || pdfBusy) return;
    setPdfBusy(true);
    try {
      const bytes = await buildSupplyChainPdf({
        repositoryName,
        branch,
        pathScope,
        licenses,
        risk,
      });
      const payload = new Uint8Array(bytes.byteLength);
      payload.set(bytes);
      const filename = `leknowde-supply-chain-${new Date().toISOString().slice(0, 10)}.pdf`;
      saveBlob(new Blob([payload], { type: "application/pdf" }), filename);
      toast.push({
        tone: "success",
        title: "PDF saved",
        description: `${filename} - readable export of the same deterministic payload, not signed.`,
      });
    } catch (cause) {
      toast.push({
        tone: "danger",
        title: "PDF export failed",
        description: cause instanceof Error ? cause.message : "The document could not be rendered.",
      });
    } finally {
      setPdfBusy(false);
    }
  }

  const sbomQuery = `branch=${encodeURIComponent(branch)}`;
  const sbomJSONHref = `/api/lk/repositories/${repositoryID}/sbom?format=json&${sbomQuery}`;
  const sbomXMLHref = `/api/lk/repositories/${repositoryID}/sbom?format=xml&${sbomQuery}`;
  const advisoryExportHref = workspaceID
    ? `/api/lk/workspaces/${workspaceID}/advisories/export`
    : "";

  return (
    <div className="space-y-2.5">
      <Card className="overflow-hidden">
        <CardHeader
          title="SBOM and licence inventory"
          description="CycloneDX 1.5 built deterministically from indexed lockfiles and manifests. Licences come only from declarations present in those files; missing metadata is reported as UNKNOWN, never guessed."
          icon={<FileCode2 className="h-4 w-4" aria-hidden="true" />}
          action={
            <div className="flex flex-wrap items-center justify-end gap-1.5">
              {pathScope ? <Badge tone="accent">scope: {pathScope}</Badge> : <Badge>repository root</Badge>}
              <Badge>{branch}</Badge>
            </div>
          }
        />
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3">
          <a
            href={sbomJSONHref}
            className="press inline-flex h-8 items-center gap-1.5 rounded-[6px] border border-line bg-raised px-2.5 text-[0.8125rem] font-medium text-ink transition-colors duration-150 hover:border-line-strong"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" /> SBOM JSON
          </a>
          <a
            href={sbomXMLHref}
            className="press inline-flex h-8 items-center gap-1.5 rounded-[6px] border border-line bg-raised px-2.5 text-[0.8125rem] font-medium text-ink transition-colors duration-150 hover:border-line-strong"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" /> SBOM XML
          </a>
          <Button type="button" size="sm" variant="secondary" loading={pdfBusy} onClick={() => void downloadPdf()}>
            <FileDown className="h-3.5 w-3.5" aria-hidden="true" /> Export PDF
          </Button>
          <Button type="button" size="sm" variant="outline" loading={scanBusy} onClick={() => void refreshAll()}>
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> Re-scan
          </Button>
          <span className="text-[0.75rem] text-faint">
            SBOM exports a download attachment; the API returns 404 when no supported manifest is indexed.
          </span>
        </div>
        {licenses ? (
          <div className="space-y-2.5 px-4 py-3">
            <div className="flex flex-wrap gap-x-5 gap-y-1.5 text-[0.8125rem] text-muted">
              <span>
                <strong className="tabular font-semibold text-ink">{formatNumber(licenses.dependency_count)}</strong>{" "}
                dependencies
              </span>
              <span>
                <strong className="tabular font-semibold text-ink">{licenses.manifest_files.length}</strong> manifest
                {licenses.manifest_files.length === 1 ? "" : "s"}
              </span>
              <span>
                <strong className="tabular font-semibold text-ink">{formatNumber(licenses.unknown_license)}</strong> with
                UNKNOWN licence
              </span>
            </div>
            {licenses.manifest_files.length > 0 ? (
              <p className="flex flex-wrap gap-1.5">
                {licenses.manifest_files.map((file) => (
                  <span
                    key={file}
                    className="rounded border border-line bg-canvas px-1.5 py-0.5 font-mono text-[0.75rem] text-muted"
                  >
                    {file}
                  </span>
                ))}
              </p>
            ) : (
              <p className="text-[0.8125rem] leading-relaxed text-muted">
                No supported lockfile or manifest was found in this snapshot. Supported files: package-lock.json,
                npm-shrinkwrap.json, yarn.lock, pnpm-lock.yaml, requirements*.txt, go.mod, Cargo.lock, Gemfile.lock.
              </p>
            )}
            <p className="text-[0.75rem] leading-relaxed text-faint">{licenses.notice}</p>
            {licenses.limitations.length > 0 ? (
              <details className="text-[0.75rem] leading-relaxed text-faint">
                <summary className="cursor-pointer font-medium text-muted">Parser limitations</summary>
                <ul className="mt-1 list-disc space-y-0.5 pl-4">
                  {licenses.limitations.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </details>
            ) : null}
          </div>
        ) : (
          <p className="px-4 py-5 text-[0.875rem] text-faint">Licence inventory is unavailable for this snapshot.</p>
        )}
      </Card>

      <div className="grid gap-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,0.85fr)]">
        <Card className="overflow-hidden">
          <CardHeader
            title="Licence counts"
            description="Grouped from manifest declarations. Policy rules are evaluated separately by guardrails."
            icon={<PackageCheck className="h-4 w-4" aria-hidden="true" />}
            action={<Badge>{licenses?.licenses.length ?? 0} distinct</Badge>}
          />
          {!licenses || licenses.licenses.length === 0 ? (
            <p className="px-5 py-8 text-center text-[0.875rem] text-faint">
              No licence declarations were found in the indexed manifests.
            </p>
          ) : (
            <div className="max-h-[300px] overflow-auto">
              <table className="data-table w-full text-left">
                <caption className="sr-only">Licence names and the number of dependencies declaring each</caption>
                <thead>
                  <tr>
                    <th scope="col" className="px-5">Licence</th>
                    <th scope="col" className="px-5 text-right">Packages</th>
                  </tr>
                </thead>
                <tbody>
                  {licenses.licenses.map((entry) => (
                    <tr key={entry.license}>
                      <td className="px-5 font-mono text-[0.75rem] text-ink">
                        {entry.license === "UNKNOWN" ? (
                          <span className="text-warning">UNKNOWN</span>
                        ) : (
                          entry.license
                        )}
                      </td>
                      <td className="tabular px-5 text-right font-mono text-[0.75rem] text-muted">
                        {formatNumber(entry.count)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        <Card className="overflow-hidden">
          <CardHeader
            title="Pattern-based risk scan"
            description="Fixed regular expressions, entropy checks, dangerous-construct rules and exact matching against operator-imported advisory records. Not full SAST; no code is executed and no live vulnerability database is queried."
            icon={<ShieldAlert className="h-4 w-4" aria-hidden="true" />}
            action={
              risk ? (
                <Badge tone={risk.counts.total > 0 ? "warning" : "success"}>
                  {risk.counts.total} finding{risk.counts.total === 1 ? "" : "s"}
                </Badge>
              ) : null
            }
          />
          {error ? (
            <p role="alert" className="border-b border-line bg-danger/5 px-4 py-2 text-[0.8125rem] text-danger">
              {error}
            </p>
          ) : null}
          {risk ? (
            <>
              <div className="flex flex-wrap gap-x-4 gap-y-1 border-b border-line px-4 py-2.5 text-[0.75rem] text-muted">
                <span className="font-medium text-ink">pattern-based scan</span>
                <span>{formatNumber(risk.files_scanned)} files scanned</span>
                <span>critical {risk.counts.severity.critical ?? 0}</span>
                <span>high {risk.counts.severity.high ?? 0}</span>
                <span>medium {risk.counts.severity.medium ?? 0}</span>
                <span>low {risk.counts.severity.low ?? 0}</span>
                <span>
                  {risk.advisory_matches} matched {risk.advisory_matches === 1 ? "record" : "records"} from{" "}
                  {risk.advisories_imported} imported
                </span>
              </div>
              {risk.findings.length === 0 ? (
                <p className="px-5 py-8 text-center text-[0.875rem] leading-relaxed text-muted">
                  No pattern or imported-advisory findings were produced. This is not proof that the snapshot is free
                  of vulnerabilities.
                </p>
              ) : (
                <ul className="max-h-[420px] divide-y divide-line overflow-y-auto">
                  {risk.findings.map((finding) => (
                    <li key={finding.id} className="px-4 py-2.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge tone={severityBadgeTone(finding.severity)}>{finding.severity}</Badge>
                        <Badge>{finding.kind}</Badge>
                        {finding.file_path ? (
                          <Link
                            href={`/app/repositories/${repositoryID}/explorer?path=${encodeURIComponent(
                              finding.file_path,
                            )}&line=${finding.start_line}`}
                            className="min-w-0 truncate font-mono text-[0.75rem] text-accent transition-colors hover:text-ink"
                          >
                            {finding.file_path}
                            {finding.start_line ? `:${finding.start_line}` : ""}
                          </Link>
                        ) : (
                          <span className="text-[0.75rem] text-faint">repository-wide</span>
                        )}
                      </div>
                      <p className="mt-1 text-[0.8125rem] font-medium leading-snug text-ink">{finding.title}</p>
                      <p className="mt-0.5 text-[0.75rem] leading-relaxed text-muted">{finding.description}</p>
                    </li>
                  ))}
                </ul>
              )}
              <details className="border-t border-line px-4 py-2.5 text-[0.75rem] leading-relaxed text-faint">
                <summary className="cursor-pointer font-medium text-muted">
                  Method and limitations · generated {formatDateTime(risk.generated_at)}
                </summary>
                <p className="mt-1.5">{risk.notice}</p>
                <ul className="mt-1.5 list-disc space-y-0.5 pl-4">
                  {risk.limitations.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </details>
            </>
          ) : (
            <p className="px-5 py-8 text-center text-[0.875rem] text-faint">
              The pattern-based scan is unavailable for this snapshot.
            </p>
          )}
        </Card>
      </div>

      <Card className="overflow-hidden">
        <CardHeader
          title="Imported advisory records"
          description="Organization-scoped records imported by workspace owners or admins. Each record keeps its import timestamp; this is never presented as a live vulnerability feed."
          icon={<AlertTriangle className="h-4 w-4" aria-hidden="true" />}
          action={<Badge tone={advisories.length > 0 ? "warning" : "neutral"}>{advisories.length} records</Badge>}
        />
        {advisories.length === 0 ? (
          <p className="px-5 py-6 text-center text-[0.875rem] text-faint">
            No advisory records have been imported for this organization.
          </p>
        ) : (
          <div className="max-h-[300px] overflow-auto">
            <table className="data-table w-full text-left">
              <caption className="sr-only">Operator-imported advisory records with import provenance</caption>
              <thead>
                <tr>
                  <th scope="col" className="px-4">Advisory</th>
                  <th scope="col" className="px-1">Ecosystem</th>
                  <th scope="col" className="px-1">Package</th>
                  <th scope="col" className="px-1">Affected</th>
                  <th scope="col" className="px-1">Severity</th>
                  <th scope="col" className="px-4">Imported</th>
                </tr>
              </thead>
              <tbody>
                {advisories.map((advisory) => (
                  <tr key={advisory.id ?? advisory.advisory_id}>
                    <td className="px-4 font-mono text-[0.75rem] text-ink">{advisory.advisory_id}</td>
                    <td className="px-1 text-[0.75rem] text-muted">{advisory.ecosystem}</td>
                    <td className="px-1 font-mono text-[0.75rem] text-ink">{advisory.package_name}</td>
                    <td className="px-1 font-mono text-[0.75rem] text-muted">{advisory.affected_versions}</td>
                    <td className="px-1">
                      <Badge tone={severityBadgeTone(advisory.severity ?? "medium")}>{advisory.severity}</Badge>
                    </td>
                    <td className="px-4 font-mono text-[0.75rem] text-faint">
                      {formatDateTime(advisory.imported_at)}
                      {advisory.source ? ` · ${advisory.source}` : ""}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <details className="border-t border-line px-4 py-3">
          <summary className="flex cursor-pointer list-none items-center gap-2 text-[0.875rem] font-medium text-muted transition-colors hover:text-ink">
            <Upload className="h-3.5 w-3.5" aria-hidden="true" /> Import advisory records (JSON)
          </summary>
          <div className="mt-3 space-y-2.5">
            <p className="max-w-3xl text-[0.8125rem] leading-relaxed text-muted">
              Paste a JSON array (or an object with an &ldquo;advisories&rdquo; array) of up to 500 records. Each
              record needs ecosystem (npm, PyPI, Go, crates.io or RubyGems), package_name and affected_versions, and may
              include package_name, summary, severity, fixed_version and advisory_id. Only workspace owners and admins
              can import.
            </p>
            <Field label="Advisory JSON" htmlFor="advisory-import">
              <Textarea
                id="advisory-import"
                value={importText}
                onChange={(event) => setImportText(event.target.value)}
                placeholder={ADVISORY_PLACEHOLDER}
                className="min-h-[132px] font-mono text-[0.75rem]"
              />
            </Field>
            {importError ? (
              <p role="alert" className="text-[0.8125rem] leading-relaxed text-danger">
                {importError}
              </p>
            ) : null}
            {importStatus ? (
              <p role="status" className="text-[0.8125rem] leading-relaxed text-success">
                {importStatus}
              </p>
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                loading={importBusy}
                disabled={!importText.trim() || !workspaceID}
                onClick={() => void importAdvisories()}
              >
                <Upload className="h-3.5 w-3.5" aria-hidden="true" /> Import advisories
              </Button>
              {advisoryExportHref ? (
                <a
                  href={advisoryExportHref}
                  className="press inline-flex h-8 items-center gap-1.5 rounded-[6px] border border-line bg-raised px-2.5 text-[0.8125rem] font-medium text-ink transition-colors duration-150 hover:border-line-strong"
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" /> Export records JSON
                </a>
              ) : null}
            </div>
          </div>
        </details>
      </Card>
    </div>
  );
}
