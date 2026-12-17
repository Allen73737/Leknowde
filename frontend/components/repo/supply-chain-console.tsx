"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Download,
  FileCode2,
  FileDown,
  FileJson,
  History,
  PackageCheck,
  RefreshCw,
  ShieldAlert,
  Trash2,
  Upload,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { Field, Textarea } from "@/components/ui/field";
import { useToast } from "@/components/ui/toast";
import { apiClient, apiDelete, apiPost, apiPut } from "@/lib/client-api";
import { formatDateTime, formatNumber } from "@/lib/format";
import { buildSupplyChainPdf } from "@/lib/supplychain-pdf";
import type {
  AdvisoriesResponse,
  AdvisoryFormatResponse,
  AdvisoryHistoryResponse,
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

function manifestStatusTone(status: string): "success" | "warning" | "danger" | "neutral" {
  if (status === "parsed") return "success";
  if (status === "parse_error") return "danger";
  if (status === "parsed_no_dependencies") return "warning";
  return "neutral";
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
  const [history, setHistory] = useState<AdvisoryHistoryResponse | null>(null);
  const [formatInfo, setFormatInfo] = useState<AdvisoryFormatResponse | null>(null);
  const [scanBusy, setScanBusy] = useState(false);
  const [pdfBusy, setPdfBusy] = useState(false);
  const [importBusy, setImportBusy] = useState(false);
  const [importText, setImportText] = useState("");
  const [importError, setImportError] = useState("");
  const [importStatus, setImportStatus] = useState("");
  const [replaceMode, setReplaceMode] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState("");
  const [historyBusy, setHistoryBusy] = useState(false);
  const [formatBusy, setFormatBusy] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const [error, setError] = useState("");

  const loadHistory = useCallback(async () => {
    if (!workspaceID) return;
    setHistoryBusy(true);
    setHistoryError("");
    try {
      const result = await apiClient<AdvisoryHistoryResponse>(`/workspaces/${workspaceID}/advisories/history`);
      setHistory(result);
    } catch (cause) {
      setHistoryError(cause instanceof Error ? cause.message : "Could not load advisory history.");
    } finally {
      setHistoryBusy(false);
    }
  }, [workspaceID]);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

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
      void loadHistory();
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
    if (!replaceMode && records.length === 0) {
      setImportError("At least one advisory record is required.");
      return;
    }
    if (records.length > 500) {
      setImportError("At most 500 advisory records can be sent in one request.");
      return;
    }
    setImportBusy(true);
    try {
      let statusMessage: string;
      if (replaceMode) {
        const result = await apiPut<{ replaced: number; note: string }>(`/workspaces/${workspaceID}/advisories`, {
          advisories: records,
        });
        statusMessage = `Replaced the advisory set with ${result.replaced} record${result.replaced === 1 ? "" : "s"}. ${result.note}`;
      } else {
        const result = await apiPost<{ imported: number; note: string }>(
          `/workspaces/${workspaceID}/advisories/import`,
          { advisories: records },
        );
        statusMessage = `Imported ${result.imported} record${result.imported === 1 ? "" : "s"}. ${result.note}`;
      }
      setImportStatus(statusMessage);
      setImportText("");
      toast.push({
        tone: "success",
        title: replaceMode ? "Advisory set replaced" : "Advisories imported",
        description: "Records stored with their import timestamp; risk reports reflect the change on the next scan.",
      });
      const [nextAdvisories, nextRisk] = await Promise.all([
        apiClient<AdvisoriesResponse>(`/workspaces/${workspaceID}/advisories`),
        apiClient<RiskResponse>(`/repositories/${repositoryID}/risk?branch=${encodeURIComponent(branch)}`),
      ]);
      setAdvisories(nextAdvisories.advisories ?? []);
      setRisk(nextRisk);
      void loadHistory();
    } catch (cause) {
      setImportError(cause instanceof Error ? cause.message : "Could not save the advisory records.");
    } finally {
      setImportBusy(false);
    }
  }

  async function deleteAdvisory(advisory: OSVAdvisory) {
    if (!workspaceID) return;
    const identifier = advisory.id || advisory.advisory_id;
    if (!identifier) return;
    setDeleteBusy(identifier);
    setError("");
    try {
      await apiDelete<{ advisory_id: string; note: string }>(
        `/workspaces/${workspaceID}/advisories/${encodeURIComponent(identifier)}`,
      );
      const [nextAdvisories, nextRisk] = await Promise.all([
        apiClient<AdvisoriesResponse>(`/workspaces/${workspaceID}/advisories`),
        apiClient<RiskResponse>(`/repositories/${repositoryID}/risk?branch=${encodeURIComponent(branch)}`),
      ]);
      setAdvisories(nextAdvisories.advisories ?? []);
      setRisk(nextRisk);
      void loadHistory();
      toast.push({
        tone: "success",
        title: "Advisory removed",
        description: `${advisory.advisory_id} was deleted from the organization's imported set.`,
      });
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "Could not delete the advisory record.";
      toast.push({ tone: "danger", title: "Delete failed", description: message });
    } finally {
      setDeleteBusy("");
    }
  }

  async function loadFormat() {
    if (!workspaceID || formatBusy) return;
    setFormatBusy(true);
    setHistoryError("");
    try {
      const result = await apiClient<AdvisoryFormatResponse>(`/workspaces/${workspaceID}/advisories/format`);
      setFormatInfo(result);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "Could not load the advisory format.";
      toast.push({ tone: "danger", title: "Format unavailable", description: message });
    } finally {
      setFormatBusy(false);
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
  const riskSarifHref = `/api/lk/repositories/${repositoryID}/risk/export?format=sarif&${sbomQuery}`;
  const riskJSONHref = `/api/lk/repositories/${repositoryID}/risk/export?format=json&${sbomQuery}`;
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
              {licenses.truncated ? (
                <span className="text-warning">
                  Dependency rows truncated at {formatNumber(licenses.dependencies.length)} of{" "}
                  {formatNumber(licenses.dependency_count)} in this response
                </span>
              ) : null}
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
            {licenses.manifest_reports && licenses.manifest_reports.length > 0 ? (
              <details className="rounded-md border border-line bg-canvas px-3.5 py-2.5" open>
                <summary className="cursor-pointer text-[0.8125rem] font-medium text-muted">
                  Per-manifest parser diagnostics ({licenses.manifest_reports.length})
                </summary>
                <ul className="mt-2 space-y-1.5">
                  {licenses.manifest_reports.map((report) => (
                    <li key={report.path} className="flex flex-wrap items-baseline gap-2 text-[0.75rem] leading-relaxed">
                      <span className="font-mono text-ink">{report.path}</span>
                      <Badge tone={manifestStatusTone(report.status)}>{report.status.replaceAll("_", " ")}</Badge>
                      <span className="text-muted">
                        {report.kind} · {report.dependencies} dependenc{report.dependencies === 1 ? "y" : "ies"}
                      </span>
                      {report.warning ? <span className="text-warning">{report.warning}</span> : null}
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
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
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-line px-4 py-2.5 text-[0.75rem] text-muted">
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
              <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2">
                <a
                  href={riskSarifHref}
                  className="press inline-flex h-8 items-center gap-1.5 rounded-[6px] border border-line bg-raised px-2.5 text-[0.8125rem] font-medium text-ink transition-colors duration-150 hover:border-line-strong"
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" /> SARIF 2.1.0
                </a>
                <a
                  href={riskJSONHref}
                  className="press inline-flex h-8 items-center gap-1.5 rounded-[6px] border border-line bg-raised px-2.5 text-[0.8125rem] font-medium text-ink transition-colors duration-150 hover:border-line-strong"
                >
                  <FileJson className="h-3.5 w-3.5" aria-hidden="true" /> CI JSON
                </a>
                <span className="text-[0.75rem] text-faint">
                  Same pattern-based findings, redacted, for code-scanning or CI ingestion.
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
                  <th scope="col" className="px-4 text-right">Action</th>
                </tr>
              </thead>
              <tbody>
                {advisories.map((advisory) => {
                  const identifier = advisory.id || advisory.advisory_id;
                  return (
                    <tr key={identifier}>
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
                      <td className="px-4 text-right">
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          loading={deleteBusy === identifier}
                          disabled={!workspaceID || deleteBusy !== ""}
                          onClick={() => void deleteAdvisory(advisory)}
                          aria-label={`Delete advisory ${advisory.advisory_id}`}
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" /> Delete
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        <details className="border-t border-line px-4 py-3">
          <summary className="flex cursor-pointer list-none items-center gap-2 text-[0.875rem] font-medium text-muted transition-colors hover:text-ink">
            <Upload className="h-3.5 w-3.5" aria-hidden="true" /> Import or replace advisory records (JSON)
          </summary>
          <div className="mt-3 space-y-2.5">
            <p className="max-w-3xl text-[0.8125rem] leading-relaxed text-muted">
              Paste a JSON array (or an object with an &ldquo;advisories&rdquo; array) of up to 500 records. Each
              record needs ecosystem (npm, PyPI, Go, crates.io or RubyGems), package_name and affected_versions, and may
              include summary, severity, fixed_version and advisory_id. Import upserts records; Replace sends the
              complete desired set in one transaction and an empty array clears all imported records. Only workspace
              owners and admins can change advisory records.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setReplaceMode((value) => !value)}
                aria-pressed={replaceMode}
                className={`press inline-flex h-8 items-center gap-1.5 rounded-[6px] border px-2.5 text-[0.8125rem] font-medium transition-colors duration-150 ${
                  replaceMode
                    ? "border-accent bg-accent text-accent-fg"
                    : "border-line bg-raised text-ink hover:border-line-strong"
                }`}
              >
                {replaceMode ? "Replace mode: replaces the full set" : "Import mode: upserts by record"}
              </button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                loading={formatBusy}
                disabled={!workspaceID}
                onClick={() => void loadFormat()}
              >
                Show accepted format
              </Button>
            </div>
            {formatInfo ? (
              <div className="rounded-md border border-line bg-canvas px-3.5 py-3 text-[0.75rem] leading-relaxed text-muted">
                <p className="font-medium text-ink">Accepted advisory format</p>
                <p className="mt-1">
                  Required: <span className="font-mono text-ink">{formatInfo.required_fields.join(", ")}</span> · Optional:{" "}
                  <span className="font-mono text-ink">{formatInfo.optional_fields.join(", ")}</span>
                </p>
                <p className="mt-1">
                  Ecosystems: {formatInfo.allowed_ecosystems.join(", ")} · Severities:{" "}
                  {formatInfo.allowed_severities.join(", ")} (default {formatInfo.severity_default}) · Max records{" "}
                  {formatInfo.max_records} · Max body {formatNumber(formatInfo.max_body_bytes)} bytes
                </p>
                <p className="mt-1">
                  affected_versions: {formatInfo.affected_versions_syntax.description} Supported:{" "}
                  <span className="font-mono text-ink">{formatInfo.affected_versions_syntax.supported.join("  ")}</span>{" "}
                  · example <span className="font-mono text-ink">{formatInfo.affected_versions_syntax.example}</span>
                </p>
                <p className="mt-1">
                  {formatInfo.advisory_id_rule} {formatInfo.source_rule} {formatInfo.matching}
                </p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => setImportText(JSON.stringify(formatInfo.example, null, 2))}
                  >
                    Use example in editor
                  </Button>
                </div>
              </div>
            ) : null}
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
                <Upload className="h-3.5 w-3.5" aria-hidden="true" />{" "}
                {replaceMode ? "Replace advisory set" : "Import advisories"}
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

        <details className="border-t border-line px-4 py-3">
          <summary className="flex cursor-pointer list-none items-center gap-2 text-[0.875rem] font-medium text-muted transition-colors hover:text-ink">
            <History className="h-3.5 w-3.5" aria-hidden="true" /> Advisory change history
            <span className="text-[0.75rem] font-normal text-faint">
              {history ? `${history.count} operation${history.count === 1 ? "" : "s"}` : ""}
            </span>
          </summary>
          <div className="mt-2.5 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                loading={historyBusy}
                disabled={!workspaceID}
                onClick={() => void loadHistory()}
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> Refresh history
              </Button>
              {history ? <p className="text-[0.75rem] text-faint">{history.notice}</p> : null}
            </div>
            {historyError ? (
              <p role="alert" className="text-[0.8125rem] text-danger">
                {historyError}
              </p>
            ) : null}
            {history && history.history.length > 0 ? (
              <div className="max-h-[240px] overflow-auto rounded-md border border-line">
                <table className="data-table w-full text-left">
                  <caption className="sr-only">Advisory import, replace and delete history</caption>
                  <thead>
                    <tr>
                      <th scope="col" className="px-3">Action</th>
                      <th scope="col" className="px-3">Records</th>
                      <th scope="col" className="px-3">Details</th>
                      <th scope="col" className="px-3">When</th>
                    </tr>
                  </thead>
                  <tbody>
                    {history.history.map((entry) => (
                      <tr key={entry.id}>
                        <td className="px-3">
                          <Badge tone={entry.action === "delete" ? "warning" : "neutral"}>{entry.action}</Badge>
                        </td>
                        <td className="tabular px-3 font-mono text-[0.75rem] text-muted">{entry.advisory_count}</td>
                        <td className="px-3 text-[0.75rem] text-muted">{entry.details}</td>
                        <td className="px-3 font-mono text-[0.75rem] text-faint">{formatDateTime(entry.created_at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : history ? (
              <p className="text-[0.8125rem] text-faint">No advisory operations have been recorded yet.</p>
            ) : null}
          </div>
        </details>
      </Card>
    </div>
  );
}
