import Link from "next/link";
import {
  ArrowRight,
  Boxes,
  Clock,
  FileCode2,
  GitCommitHorizontal,
  Info,
  Server,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";

import { ApiErrorNote, NotIndexedNotice } from "@/components/app/error-note";
import { Badge } from "@/components/ui/badge";
import { Card, CardHeader, InlineNotice, MetricBand } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { SignalSpine, type SignalTone } from "@/components/ui/signal";
import { getRepositoryBundle } from "@/lib/app-data";
import { formatDate, formatDateTime, formatNumber, languageColor, relativeTime } from "@/lib/format";
import { safeGet } from "@/lib/server-api";
import type {
  DependenciesResponse,
  HealthResponse,
  OverviewResponse,
  PoliciesResponse,
} from "@/lib/types";

export const metadata = { title: "Overview" };

const severityTones: Record<string, SignalTone> = {
  critical: "danger",
  high: "warning",
  medium: "accent",
  low: "neutral",
  info: "neutral",
};

export default async function RepositoryOverviewPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [bundle, overview, health, dependencies, policies] = await Promise.all([
    getRepositoryBundle(id),
    safeGet<OverviewResponse>(`/repositories/${id}/overview`),
    safeGet<HealthResponse>(`/repositories/${id}/health`),
    safeGet<DependenciesResponse>(`/repositories/${id}/dependencies`),
    safeGet<PoliciesResponse>(`/repositories/${id}/policies`),
  ]);

  if (!bundle.data) {
    return <ApiErrorNote error={bundle.error} retryHref={`/app/repositories/${id}`} />;
  }

  if (bundle.data.repository.status !== "ready") {
    return <NotIndexedNotice repositoryID={id} status={bundle.data.repository.status} />;
  }

  if (!overview.data) {
    return <ApiErrorNote error={overview.error} retryHref={`/app/repositories/${id}`} title="Overview unavailable" />;
  }

  const { repository, stats, branch, commits, endpoints } = overview.data;
  const languages = Object.entries(stats.languages ?? {}).sort((a, b) => b[1] - a[1]);
  const maxLanguage = Math.max(1, ...languages.map(([, count]) => count));
  const summary = health.data?.summary;
  const guardrails = policies.data?.policies ?? [];
  const scoreTone =
    summary && summary.score < 60 ? "text-danger" : summary && summary.score < 80 ? "text-warning" : "text-success";
  const fanIn = (dependencies.data?.summary.top_files ?? []).filter((file) => file.in_degree > 0).slice(0, 4);
  const severitySegments = ["critical", "high", "medium", "low", "info"]
    .map((severity) => ({
      label: severity,
      value: summary?.by_severity?.[severity] ?? 0,
      tone: severityTones[severity] ?? "neutral",
    }))
    .filter((segment) => segment.value > 0);

  return (
    <div className="space-y-3">
      <MetricBand
        items={[
          {
            label: "Files",
            value: formatNumber(stats.files),
            hint: `${formatNumber(stats.lines)} source lines on ${branch}`,
          },
          {
            label: "Symbols",
            value: formatNumber(stats.symbols),
            hint: `${formatNumber(stats.functions)} functions · ${formatNumber(stats.classes)} classes`,
          },
          {
            label: "Graph",
            value: formatNumber(stats.edges),
            hint: `${formatNumber(stats.nodes)} nodes · ${formatNumber(stats.chunks)} evidence chunks`,
          },
          {
            label: "Health",
            value: summary ? `${summary.score}/100` : "—",
            hint: summary ? `${summary.findings} findings · grade ${summary.grade}` : "Health analysis unavailable",
            tone: summary && summary.score < 80 ? "warning" : "default",
          },
        ]}
      />

      <div className="grid gap-2 lg:grid-cols-2 xl:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)_minmax(0,0.85fr)]">
        <Card className="flex flex-col">
          <CardHeader
            title="Composition"
            description="Languages detected in the index, not vendor brand colours."
            icon={<FileCode2 className="h-4 w-4" aria-hidden="true" />}
            action={<Badge>{branch}</Badge>}
          />
          <div className="flex-1 space-y-3 px-4 py-3">
            {languages.length === 0 ? (
              <p className="text-[0.875rem] text-faint">No language metadata was recorded.</p>
            ) : (
              languages.slice(0, 7).map(([language, count]) => (
                <div key={language}>
                  <div className="mb-1 flex items-center justify-between text-[0.8125rem]">
                    <span className="flex min-w-0 items-center gap-1.5 text-ink">
                      <span
                        className="h-1.5 w-1.5 shrink-0 rounded-full"
                        style={{ backgroundColor: languageColor(language) }}
                        aria-hidden="true"
                      />
                      <span className="truncate">{language}</span>
                    </span>
                    <span className="tabular shrink-0 text-[0.75rem] text-faint">{count}</span>
                  </div>
                  <div className="h-1 overflow-hidden rounded-[1px] bg-raised">
                    <div
                      className="bar-in h-full"
                      style={{ width: `${(count / maxLanguage) * 100}%`, backgroundColor: languageColor(language) }}
                    />
                  </div>
                </div>
              ))
            )}
          </div>
          {dependencies.error ? (
            <p
              role="alert"
              className="border-t border-line px-4 py-2.5 text-[0.75rem] leading-relaxed text-danger"
            >
              Import graph unavailable: {dependencies.error.message}
            </p>
          ) : null}
          {fanIn.length > 0 ? (
            <div className="border-t border-line px-4 py-2.5">
              <div className="flex items-baseline justify-between gap-3">
                <p className="text-[0.75rem] font-medium uppercase tracking-[0.1em] text-faint">
                  Most imported files
                </p>
                <span className="font-mono text-[0.75rem] text-faint">in-degree</span>
              </div>
              <ul className="mt-1.5">
                {fanIn.map((file) => (
                  <li key={file.path} className="flex items-baseline justify-between gap-3 border-b border-line/60 py-1 last:border-0">
                    <Link
                      href={`/app/repositories/${id}/explorer?path=${encodeURIComponent(file.path)}`}
                      className="min-w-0 truncate font-mono text-[0.75rem] text-muted transition-colors hover:text-accent"
                    >
                      {file.path}
                    </Link>
                    <span className="tabular shrink-0 text-[0.75rem] text-faint">{file.in_degree}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </Card>

        <Card className="flex flex-col">
          <CardHeader
            title="Health signals"
            description="Deductions from the latest deterministic scan."
            icon={<ShieldCheck className="h-4 w-4" aria-hidden="true" />}
            action={summary ? <Badge>{summary.grade}</Badge> : null}
          />
          {summary ? (
            <>
              <div className="px-4 py-3">
                <Progress
                  value={summary.score}
                  tone={summary.score < 60 ? "danger" : summary.score < 80 ? "warning" : "success"}
                  label="Health score"
                />
                <p className={`tabular mt-2 font-mono text-[0.75rem] ${scoreTone}`}>
                  {summary.score} / 100 · {summary.findings} {summary.findings === 1 ? "finding" : "findings"}
                </p>

                {severitySegments.length > 0 ? (
                  <div className="mt-3.5">
                    <SignalSpine
                      shortLabel="Findings by severity"
                      segments={severitySegments}
                      legend
                    />
                  </div>
                ) : null}

                {summary.penalties?.length ? (
                  <ul className="mt-3 space-y-1.5">
                    {summary.penalties.slice(0, 3).map((penalty) => (
                      <li key={penalty.label} className="flex items-center justify-between gap-3 text-[0.8125rem]">
                        <span className="min-w-0 truncate text-muted">{penalty.label.replace(/_/g, " ")}</span>
                        <span className="tabular shrink-0 font-mono text-[0.75rem] text-warning">
                          −{penalty.points}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="mt-3 text-[0.8125rem] text-faint">No deductions were recorded.</p>
                )}
              </div>
              <div className="mt-auto border-t border-line px-4 py-2.5">
                <p className="flex items-center gap-1.5 text-[0.75rem] text-faint">
                  <Clock className="h-3 w-3 shrink-0" aria-hidden="true" />
                  <span className="truncate">
                    {repository.last_indexed_at ? formatDateTime(repository.last_indexed_at) : "never indexed"}
                  </span>
                </p>
                <Link
                  href={`/app/repositories/${id}/health`}
                  className="mt-2 inline-flex items-center gap-1 text-[0.8125rem] font-semibold text-accent transition-colors hover:text-ink"
                >
                  Open health report
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </Link>
              </div>
            </>
          ) : (
            <p className="px-5 py-10 text-center text-[0.875rem] text-faint">
              {health.error
                ? `Health could not be loaded: ${health.error.message}`
                : "Health analysis is unavailable for this repository."}
            </p>
          )}
        </Card>

        <Card className="flex flex-col lg:col-span-2 xl:col-span-1">
          <CardHeader
            title="Index facts"
            description="Counts from the stored index."
            icon={<Boxes className="h-4 w-4" aria-hidden="true" />}
          />
          <dl className="grid grid-cols-2 gap-x-5 gap-y-2.5 px-4 py-3 sm:grid-cols-4 xl:grid-cols-2">
            {[
              ["Branch", branch],
              ["Files", formatNumber(stats.files)],
              ["Lines", formatNumber(stats.lines)],
              ["Nodes", formatNumber(stats.nodes)],
              ["Edges", formatNumber(stats.edges)],
              ["Chunks", formatNumber(stats.chunks)],
              ["Tests", formatNumber(stats.tests)],
              ["APIs", formatNumber(stats.apis)],
            ].map(([label, value]) => (
              <div key={label} className="min-w-0">
                <dt className="text-[0.75rem] text-faint">{label}</dt>
                <dd className="tabular mt-0.5 truncate font-mono text-[0.8125rem] text-ink">{value}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-auto border-t border-line px-5 py-2.5 font-mono text-[0.75rem] text-faint">
            {repository.parser_mode || "parser not reported"} · {stats.disk_bytes ? `${(stats.disk_bytes / 1024).toFixed(0)} KB` : "size not reported"}
          </p>
        </Card>
      </div>

      <Card className="overflow-hidden">
        <CardHeader
          title="Guardrails"
          description="Policy-as-code gates evaluated against the indexed snapshot. Deterministic; they check stored analysis, not runtime behaviour."
          icon={<ShieldAlert className="h-4 w-4" aria-hidden="true" />}
          action={
            <Link
              href={`/app/repositories/${id}/guardrails`}
              className="inline-flex items-center gap-1 text-[0.8125rem] font-semibold text-accent transition-colors hover:text-ink"
            >
              Open guardrails
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          }
        />
        {policies.error ? (
          <div className="px-4 py-4">
            <InlineNotice tone="danger" title="Guardrails could not be loaded">
              {policies.error.message} The repository overview still works; reload to try again.
            </InlineNotice>
          </div>
        ) : guardrails.length === 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-4">
            <p className="max-w-xl text-[0.8125rem] leading-relaxed text-muted">
              No guardrail yet. Define a health floor and gates once, then run them here or in CI with
              <span className="mx-1 font-mono text-[0.75rem] text-ink">leknowde check --policy</span>.
            </p>
            <Link
              href={`/app/repositories/${id}/guardrails`}
              className="inline-flex items-center gap-1 text-[0.8125rem] font-semibold text-accent transition-colors hover:text-ink"
            >
              Create the first guardrail
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          </div>
        ) : (
          <ul className="divide-y divide-line">
            {guardrails.slice(0, 4).map((policy) => (
              <li
                key={policy.id}
                className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-2.5 transition-colors hover:bg-raised/30"
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[0.875rem] font-medium text-ink">{policy.name}</p>
                  <p className="truncate text-[0.75rem] text-faint">
                    fail on {policy.config.fail_on} · health ≥ {policy.config.min_health} ·{" "}
                    {policy.run_count} {policy.run_count === 1 ? "run" : "runs"}
                  </p>
                </div>
                {policy.latest_run ? (
                  <div className="flex items-center gap-2.5">
                    <Badge tone={policy.latest_run.passed ? "success" : "danger"}>
                      {policy.latest_run.passed ? "pass" : "fail"}
                    </Badge>
                    <span className="tabular shrink-0 font-mono text-[0.75rem] text-faint">
                      {policy.latest_run.health_score}/100 · {relativeTime(policy.latest_run.created_at)}
                    </span>
                  </div>
                ) : (
                  <Badge tone="neutral">no runs</Badge>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card className="overflow-hidden">
        <CardHeader
          title="Detected surface"
          description="Route declarations and client call sites. No traffic or runtime behaviour is inferred."
          icon={<Server className="h-4 w-4" aria-hidden="true" />}
          action={<Badge>{endpoints.length}</Badge>}
        />
        {endpoints.length === 0 ? (
          <p className="px-5 py-10 text-center text-[0.875rem] text-faint">
            No HTTP endpoints were detected. This may be a library rather than a service.
          </p>
        ) : (
          <ul className="grid max-h-80 grid-cols-1 gap-px overflow-y-auto bg-line sm:grid-cols-2 xl:grid-cols-3">
            {endpoints.map((endpoint) => (
              <li
                key={endpoint}
                className="break-all bg-surface px-4 py-2 font-mono text-[0.75rem] leading-relaxed text-muted transition-colors hover:bg-raised/30"
              >
                {endpoint}
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card className="overflow-hidden">
        <CardHeader
          title="Recent commits"
          description={
            repository.is_demo
              ? "Bundled fixtures. History is illustrative, not fetched from a live provider."
              : repository.provider === "archive"
                ? "Local snapshots carry no commit history; the index reflects the uploaded files."
                : "Fetched from the connected provider for this branch."
          }
          icon={<GitCommitHorizontal className="h-4 w-4" aria-hidden="true" />}
        />
        {commits.length === 0 ? (
          <p className="px-5 py-10 text-center text-[0.875rem] text-faint">No commits were recorded.</p>
        ) : (
          <ul className="divide-y divide-line">
            {commits.slice(0, 8).map((commit) => (
              <li
                key={commit.sha}
                className="grid gap-1.5 px-4 py-2.5 transition-colors duration-150 hover:bg-raised/30 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center sm:gap-2"
              >
                <div className="flex min-w-0 items-baseline gap-2.5">
                  <span className="shrink-0 font-mono text-[0.75rem] text-faint">
                    {commit.sha.slice(0, 8)}
                  </span>
                  <span className="truncate text-[0.875rem] text-ink">{commit.message}</span>
                </div>
                <div className="flex items-center justify-between gap-2 sm:justify-end">
                  <span className="truncate text-[0.8125rem] text-muted">{commit.author_name}</span>
                  <span className="tabular shrink-0 text-[0.75rem] text-faint">
                    {formatDate(commit.committed_at)}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {repository.is_demo ? (
        <p className="flex items-start gap-2 text-[0.8125rem] leading-relaxed text-faint">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>
            Demo dataset. Commit history and pull-request metadata are bundled fixtures, not live provider
            data. The source files themselves are real.
          </span>
        </p>
      ) : repository.provider === "archive" ? (
        <p className="flex items-start gap-2 text-[0.8125rem] leading-relaxed text-faint">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>
            Local source snapshot. There is no Git remote, commit history or pull request behind this
            repository. Uploading a new archive replaces the stored files and re-indexes them.
          </span>
        </p>
      ) : null}
    </div>
  );
}
