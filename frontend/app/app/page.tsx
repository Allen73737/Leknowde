import Link from "next/link";
import {
  ArrowRight,
  Boxes,
  ChevronRight,
  Clock3,
  FileCode2,
  GitCommitHorizontal,
  Plus,
  Server,
} from "lucide-react";

import { ApiErrorNote } from "@/components/app/error-note";
import { Greeting } from "@/components/app/greeting";
import { DemoConnectButton } from "@/components/repo/demo-connect-button";
import { StatusBadge } from "@/components/repo/status-badge";
import { Badge } from "@/components/ui/badge";
import { buttonStyles } from "@/components/ui/button";
import {
  Card,
  CardHeader,
  EmptyState,
  InlineNotice,
  MetricBand,
  SectionHeading,
} from "@/components/ui/card";
import { RepoGlyph } from "@/components/ui/signal";
import { getDashboard, getWorkspaces } from "@/lib/app-data";
import {
  formatDate,
  formatDateTime,
  formatNumber,
  languageColor,
  plural,
  relativeTime,
} from "@/lib/format";
import { safeGet } from "@/lib/server-api";
import type {
  DashboardResponse,
  MeResponse,
  MetaResponse,
  Notification,
  OverviewResponse,
  Repository,
  Workspace,
} from "@/lib/types";

export const metadata = { title: "Dashboard" };

const repoGrid =
  "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 lg:grid-cols-[minmax(0,1fr)_4rem_6.5rem_6.5rem] 2xl:grid-cols-[minmax(0,1fr)_4rem_5.5rem_6.5rem_6.5rem]";

export default async function DashboardPage() {
  const [dashboardResult, workspacesResult, meResult, metaResult] = await Promise.all([
    getDashboard(),
    getWorkspaces(),
    safeGet<MeResponse>("/auth/me"),
    safeGet<MetaResponse>("/meta"),
  ]);

  const me = meResult.data;
  const firstName = me?.user.name.split(" ")[0] ?? "there";
  const workspaces = workspacesResult.data?.workspaces ?? [];
  const primaryWorkspace = workspaces[0];
  const meta = metaResult.data;
  const dashboard = dashboardResult.data;
  const stats = dashboard?.stats;
  const workspaceName = new Map(workspaces.map((workspace) => [workspace.id, workspace.name]));
  const aiOnline = Boolean(meta?.ai_service?.status && meta.ai_service.status !== "unavailable");

  /* Sparse data gets a composed brief rather than a three-row table above a
     long empty column. The overview call also supplies real composition. */
  const repositories = dashboard?.recent_repositories ?? [];
  const primaryRepository = repositories[0];
  const sparse = repositories.length > 0 && repositories.length <= 2;
  const overviewResult =
    sparse && primaryRepository
      ? await safeGet<OverviewResponse>(`/repositories/${primaryRepository.id}/overview`)
      : null;
  const overview = overviewResult?.data;

  return (
    <div className="space-y-3">
      <SectionHeading
        eyebrow="Control room"
        title={<Greeting name={firstName} />}
        description={
          stats
            ? `${plural(stats.ready_repositories, "repository", "repositories")} indexed and ready across ${plural(stats.workspaces, "workspace")}. Structure, risk and activity in one place.`
            : "Everything you can reach, with computed structure kept separate from generated judgment."
        }
        meta={
          stats
            ? [
                { label: "Workspaces", value: String(stats.workspaces).padStart(2, "0") },
                { label: "Repositories", value: String(stats.repositories).padStart(2, "0") },
                { label: "Symbols", value: formatNumber(stats.symbols) },
                { label: "Active jobs", value: String(stats.active_jobs).padStart(2, "0") },
              ]
            : undefined
        }
        action={
          <div className="flex flex-wrap items-center gap-1.5">
            <Link href="/app/workspaces" className={buttonStyles("outline", "sm")}>
              <Boxes className="h-3.5 w-3.5" aria-hidden="true" /> Workspaces
            </Link>
            <Link href="/app/repositories" className={buttonStyles("primary", "sm")}>
              <Plus className="h-3.5 w-3.5" aria-hidden="true" /> Add repository
            </Link>
          </div>
        }
      />

      {!dashboard ? (
        <ApiErrorNote error={dashboardResult.error} retryHref="/app" />
      ) : (
        <>
          <MetricBand
            items={[
              {
                label: "Repositories",
                value: formatNumber(dashboard.stats.repositories),
                hint: `${formatNumber(dashboard.stats.ready_repositories)} indexed and ready`,
              },
              {
                label: "Indexed files",
                value: formatNumber(dashboard.stats.files),
                hint: `Across ${plural(dashboard.stats.workspaces, "workspace")}`,
              },
              {
                label: "Symbols",
                value: formatNumber(dashboard.stats.symbols),
                hint: "Functions, classes and types",
              },
              {
                label: "Findings",
                value: formatNumber(dashboard.stats.findings),
                hint: `${formatNumber(dashboard.stats.critical_findings)} high or critical`,
                tone: dashboard.stats.critical_findings > 0 ? "warning" : "default",
              },
            ]}
          />

          {sparse && primaryRepository ? (
            <>
              {overviewResult?.error ? (
                <InlineNotice tone="danger" title="Repository overview could not be loaded">
                  {overviewResult.error.message} The summary below is limited to data that did load;
                  reload to try again.
                </InlineNotice>
              ) : null}
              <RepositoryBrief
                repository={primaryRepository}
                workspace={workspaceName.get(primaryRepository.workspace_id) ?? "Workspace"}
                overview={overview ?? undefined}
                secondary={repositories.slice(1)}
                workspaceNames={workspaceName}
              />
            </>
          ) : (
            <Card className="overflow-hidden">
              <CardHeader
                title="Repository index"
                description="Most recently updated first. Status reflects the latest indexing job."
                meta={<Badge mono>{String(repositories.length).padStart(2, "0")}</Badge>}
                action={
                  <Link
                    href="/app/repositories"
                    className="inline-flex items-center gap-1 text-[0.8125rem] font-medium text-muted transition-colors hover:text-ink"
                  >
                    View all
                    <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </Link>
                }
              />
              {repositories.length === 0 ? (
                <EmptyState
                  icon={<FileCode2 className="h-4 w-4" aria-hidden="true" />}
                  title="No repositories yet"
                  description="Connect the bundled demo dataset to run the full ingest, parse, graph and impact pipeline without external credentials."
                  action={
                    primaryWorkspace ? (
                      <DemoConnectButton workspaceID={primaryWorkspace.id} />
                    ) : (
                      <Link href="/app/workspaces" className={buttonStyles("primary", "sm")}>
                        Create a workspace
                      </Link>
                    )
                  }
                />
              ) : (
                <>
                  <div
                    className={`hidden border-b border-line bg-shell/50 px-4 py-2 lg:grid ${repoGrid}`}
                    aria-hidden="true"
                  >
                    <span className="meta-label">Repository</span>
                    <span className="meta-label text-right">Files</span>
                    <span className="meta-label hidden text-right 2xl:block">Symbols</span>
                    <span className="meta-label">Updated</span>
                    <span className="meta-label">Status</span>
                  </div>
                  <ul className="stagger divide-y divide-line/70">
                    {repositories.slice(0, 6).map((repo) => (
                      <li key={repo.id}>
                        <Link
                          href={`/app/repositories/${repo.id}`}
                          className={`tap-target group ${repoGrid} px-4 py-3 transition-colors duration-150 hover:bg-raised/40`}
                        >
                          <div className="flex min-w-0 items-center gap-3">
                            <RepoGlyph name={repo.name} status={repo.status} />
                            <div className="min-w-0">
                              <div className="flex min-w-0 items-center gap-2">
                                <span className="truncate font-mono text-[0.8125rem] font-medium text-ink transition-colors group-hover:text-accent">
                                  {repo.full_name}
                                </span>
                                {repo.is_demo ? <Badge tone="warning">demo</Badge> : null}
                              </div>
                              <p className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[0.75rem] text-faint">
                                <span className="shrink-0">
                                  {workspaceName.get(repo.workspace_id) ?? "Workspace"}
                                </span>
                                <span aria-hidden="true" className="shrink-0 text-faint">·</span>
                                <span
                                  aria-hidden="true"
                                  className="h-1.5 w-1.5 shrink-0 rounded-full"
                                  style={{ backgroundColor: languageColor(repo.language) }}
                                />
                                <span className="shrink-0">{repo.language || "unknown"}</span>
                              </p>
                            </div>
                          </div>

                          <span className="tabular hidden text-right font-mono text-[0.75rem] text-muted lg:block">
                            {formatNumber(repo.file_count)}
                          </span>

                          <span className="tabular hidden text-right font-mono text-[0.75rem] text-faint 2xl:block">
                            {formatNumber(repo.symbol_count)}
                          </span>

                          <span className="hidden text-[0.75rem] text-faint lg:block">
                            {relativeTime(repo.updated_at)}
                          </span>

                          <span className="flex items-center justify-end gap-2">
                            <span className="hidden sm:block">
                              <StatusBadge status={repo.status} />
                            </span>
                            <ChevronRight
                              className="h-3.5 w-3.5 shrink-0 text-faint transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-muted"
                              aria-hidden="true"
                            />
                          </span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </Card>
          )}

          <div className="stagger grid gap-3 lg:grid-cols-3">
            <CompactWorkspaces workspaces={workspaces} />
            <ActivityCard notifications={dashboard.notifications} />
            <RuntimeCard meta={meta} aiOnline={aiOnline} />
          </div>
        </>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------------- */
/* Sparse composition                                                         */
/* ------------------------------------------------------------------------- */

function RepositoryBrief({
  repository,
  workspace,
  overview,
  secondary,
  workspaceNames,
}: {
  repository: Repository;
  workspace: string;
  overview?: OverviewResponse;
  secondary: Repository[];
  workspaceNames: Map<string, string>;
}) {
  const languages = Object.entries(overview?.stats.languages ?? {}).sort((a, b) => b[1] - a[1]);
  const maxLanguage = Math.max(1, ...languages.map(([, count]) => count));
  const facts = [
    { label: "Files", value: formatNumber(overview?.stats.files ?? repository.file_count) },
    { label: "Symbols", value: formatNumber(overview?.stats.symbols ?? repository.symbol_count) },
    { label: "Edges", value: overview ? formatNumber(overview.stats.edges) : "-" },
    { label: "Endpoints", value: overview ? String(overview.endpoints.length) : "—" },
  ];
  const commits = overview?.commits ?? [];

  return (
    <Card className="overflow-hidden">
      <div className="grid lg:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)_minmax(0,0.95fr)]">
        <div className="min-w-0 px-5 py-4">
          <div className="flex items-center justify-between gap-3">
            <p className="meta-label flex items-center gap-2">
              <span aria-hidden="true" className="tick" />
              Primary repository
            </p>
            <StatusBadge status={repository.status} />
          </div>

          <div className="mt-3 flex items-start gap-3">
            <RepoGlyph name={repository.name} status={repository.status} size={40} />
            <div className="min-w-0">
              <Link
                href={`/app/repositories/${repository.id}`}
                className="block truncate font-display text-[1.3rem] font-semibold leading-tight tracking-[-0.03em] text-ink transition-colors hover:text-accent"
              >
                {repository.full_name}
              </Link>
              <p className="mt-1 line-clamp-2 text-[0.8125rem] leading-relaxed text-muted">
                {repository.description || "No repository description recorded."}
              </p>
              <p className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[0.75rem] text-faint">
                <span>{workspace}</span>
                <span aria-hidden="true" className="text-faint">·</span>
                <span className="inline-flex items-center gap-1.5">
                  <span
                    aria-hidden="true"
                    className="h-1.5 w-1.5 rounded-full"
                    style={{ backgroundColor: languageColor(repository.language) }}
                  />
                  {repository.language || "unknown"}
                </span>
                <span aria-hidden="true" className="text-faint">·</span>
                <span>{repository.default_branch}</span>
                {repository.is_demo ? (
                  <>
                    <span aria-hidden="true" className="text-faint">·</span>
                    <Badge tone="warning">demo</Badge>
                  </>
                ) : null}
              </p>
            </div>
          </div>

          <dl className="mt-4 grid grid-cols-2 gap-px overflow-hidden rounded-[7px] border border-line bg-line">
            {facts.map((fact) => (
              <div key={fact.label} className="bg-surface px-3.5 py-3">
                <dt className="text-[0.75rem] uppercase tracking-[0.1em] text-faint">{fact.label}</dt>
                <dd className="tabular mt-1 font-display text-[1.125rem] font-semibold leading-none tracking-[-0.02em] text-ink">
                  {fact.value}
                </dd>
              </div>
            ))}
          </dl>

          <div className="mt-3 flex flex-wrap items-center gap-1.5">
            <Link
              href={`/app/repositories/${repository.id}`}
              className={buttonStyles("primary", "sm")}
            >
              Open repository
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
            <Link
              href={`/app/repositories/${repository.id}/health`}
              className={buttonStyles("outline", "sm")}
            >
              Health
            </Link>
            <Link
              href={`/app/repositories/${repository.id}/impact`}
              className={buttonStyles("outline", "sm")}
            >
              Impact
            </Link>
            <span className="ml-auto hidden font-mono text-[0.75rem] text-faint sm:block">
              {repository.last_indexed_at
                ? `indexed ${relativeTime(repository.last_indexed_at)}`
                : "never indexed"}
            </span>
          </div>
        </div>

        <div className="min-w-0 border-t border-line px-5 py-4 lg:border-l lg:border-t-0">
          <div className="flex items-baseline justify-between gap-3">
            <p className="meta-label">Composition</p>
            <span className="font-mono text-[0.75rem] text-faint">
              {plural(languages.length, "language")}
            </span>
          </div>
          {languages.length === 0 ? (
            <p className="mt-3 text-[0.8125rem] leading-relaxed text-faint">
              No language metadata was recorded for this index. Open the overview for the structural
              summary.
            </p>
          ) : (
            <ul className="mt-3 space-y-2">
              {languages.slice(0, 4).map(([language, count]) => (
                <li key={language}>
                  <div className="mb-1 flex items-center justify-between gap-3 text-[0.8125rem]">
                    <span className="flex min-w-0 items-center gap-1.5 text-ink">
                      <span
                        aria-hidden="true"
                        className="h-1.5 w-1.5 shrink-0 rounded-full"
                        style={{ backgroundColor: languageColor(language) }}
                      />
                      <span className="truncate">{language}</span>
                    </span>
                    <span className="tabular shrink-0 font-mono text-[0.75rem] text-faint">
                      {formatNumber(count)}
                    </span>
                  </div>
                  <div className="h-1 overflow-hidden rounded-[1px] bg-raised">
                    <div
                      className="bar-in h-full"
                      style={{
                        width: `${(count / maxLanguage) * 100}%`,
                        backgroundColor: languageColor(language),
                      }}
                    />
                  </div>
                </li>
              ))}
            </ul>
          )}

          <div className="mt-4 border-t border-line pt-3">
            <p className="font-mono text-[0.75rem] leading-relaxed text-faint">
              {overview
                ? `${formatNumber(overview.stats.lines)} source lines · ${formatNumber(overview.stats.chunks)} evidence chunks`
                : "Composition details are unavailable for this repository right now."}
            </p>
          </div>
        </div>

        <div className="min-w-0 border-t border-line px-5 py-4 lg:border-l lg:border-t-0">
          <p className="meta-label flex items-center gap-1.5">
            <GitCommitHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
            Recent commits
          </p>
          {commits.length === 0 ? (
            <p className="mt-3 text-[0.8125rem] leading-relaxed text-faint">
              No commits were recorded for this branch.
            </p>
          ) : (
            <ul className="mt-2 divide-y divide-line/70">
              {commits.slice(0, 3).map((commit) => (
                <li key={commit.sha} className="py-2.5">
                  <div className="flex items-baseline gap-2">
                    <span className="shrink-0 font-mono text-[0.75rem] text-faint">
                      {commit.sha.slice(0, 7)}
                    </span>
                    <span className="truncate text-[0.8125rem] text-ink">{commit.message}</span>
                  </div>
                  <p className="mt-0.5 flex items-center justify-between gap-2 text-[0.75rem] text-faint">
                    <span className="truncate">{commit.author_name}</span>
                    <span className="shrink-0">{formatDate(commit.committed_at)}</span>
                  </p>
                </li>
              ))}
            </ul>
          )}

          <dl className="mt-3 space-y-2 border-t border-line pt-3 text-[0.8125rem]">
            <div className="flex items-center justify-between gap-3">
              <dt className="text-faint">Provider</dt>
              <dd className="font-mono text-muted">{repository.provider}</dd>
            </div>
            <div className="flex items-center justify-between gap-3">
              <dt className="text-faint">Parser</dt>
              <dd className="font-mono text-muted">{repository.parser_mode || "not reported"}</dd>
            </div>
            <div className="flex items-center justify-between gap-3">
              <dt className="text-faint">Last indexed</dt>
              <dd className="flex items-center gap-1 font-mono text-muted">
                <Clock3 className="h-3 w-3" aria-hidden="true" />
                {repository.last_indexed_at ? formatDateTime(repository.last_indexed_at) : "never"}
              </dd>
            </div>
          </dl>
        </div>
      </div>

      {secondary.length > 0 ? (
        <div className="border-t border-line bg-shell/50 px-5 py-3">
          <p className="meta-label">Also in this workspace</p>
          <ul className="mt-1.5 divide-y divide-line/70">
            {secondary.map((repo) => (
              <li key={repo.id}>
                <Link
                  href={`/app/repositories/${repo.id}`}
                  className="tap-target group flex items-center gap-3 py-2"
                >
                  <RepoGlyph name={repo.name} status={repo.status} size={22} />
                  <span className="min-w-0 flex-1 truncate font-mono text-[0.8125rem] text-ink transition-colors group-hover:text-accent">
                    {repo.full_name}
                  </span>
                  <span className="hidden shrink-0 text-[0.75rem] text-faint sm:block">
                    {workspaceNames.get(repo.workspace_id) ?? "Workspace"}
                  </span>
                  <StatusBadge status={repo.status} />
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </Card>
  );
}

/* ------------------------------------------------------------------------- */
/* Supporting rails                                                           */
/* ------------------------------------------------------------------------- */

function CompactWorkspaces({ workspaces }: { workspaces: Workspace[] }) {
  return (
    <Card className="overflow-hidden">
      <CardHeader
        title="Workspaces"
        description="Access boundaries and membership."
        meta={<Badge mono>{String(workspaces.length).padStart(2, "0")}</Badge>}
        action={
          <Link
            href="/app/workspaces"
            className="inline-flex items-center gap-1 text-[0.8125rem] font-medium text-muted transition-colors hover:text-ink"
          >
            Manage
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </Link>
        }
      />
      {workspaces.length === 0 ? (
        <EmptyState
          icon={<Server className="h-4 w-4" aria-hidden="true" />}
          title="No workspace"
          description="Create a workspace to define repository access, members and audit scope."
          action={
            <Link href="/app/workspaces" className={buttonStyles("primary", "sm")}>
              Create workspace
            </Link>
          }
          className="py-8"
        />
      ) : (
        <ul className="stagger divide-y divide-line/70">
          {workspaces.slice(0, 5).map((workspace) => (
            <li key={workspace.id}>
              <Link
                href={`/app/repositories?workspace=${workspace.id}`}
                className="tap-target group flex items-center gap-2.5 px-4 py-2.5 transition-colors duration-150 hover:bg-raised/40"
              >
                <span
                  aria-hidden="true"
                  className="grid h-6 w-6 shrink-0 place-items-center rounded-[5px] border border-line bg-shell font-mono text-[0.75rem] font-semibold text-faint"
                >
                  {workspace.name.slice(0, 1).toUpperCase()}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[0.8125rem] font-medium text-ink transition-colors group-hover:text-accent">
                    {workspace.name}
                  </span>
                  <span className="mt-0.5 block truncate font-mono text-[0.75rem] text-faint">
                    {plural(workspace.repository_count, "repo", "repos")} ·{" "}
                    {plural(workspace.member_count, "member")}
                  </span>
                </span>
                <Badge tone={workspace.role === "owner" ? "accent" : "neutral"}>
                  {workspace.role}
                </Badge>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function ActivityCard({ notifications }: { notifications: Notification[] }) {
  return (
    <Card className="flex flex-col overflow-hidden">
      <CardHeader
        title="Activity"
        description="Platform events, not model output."
        meta={
          notifications.length > 0 ? (
            <Badge mono>{String(notifications.length).padStart(2, "0")}</Badge>
          ) : undefined
        }
        action={
          <Link
            href="/app/notifications"
            className="text-[0.8125rem] font-medium text-muted transition-colors hover:text-ink"
          >
            View all
          </Link>
        }
      />
      {notifications.length === 0 ? (
        <div className="px-4 py-8 text-center">
          <p className="text-[0.8125rem] text-faint">Nothing has happened yet.</p>
          <p className="mt-1 text-[0.75rem] leading-relaxed text-faint">
            Indexing results and membership changes appear here.
          </p>
        </div>
      ) : (
        <ul className="stagger flex-1 px-4 py-1">
          {notifications.slice(0, 4).map((notification, index, list) => (
            <li key={notification.id} className="relative flex gap-3 py-2.5">
              {index < list.length - 1 ? (
                <span aria-hidden="true" className="absolute left-[3px] top-5 h-full w-px bg-line" />
              ) : null}
              <span
                aria-hidden="true"
                className={`relative mt-[5px] h-[7px] w-[7px] shrink-0 rounded-full border ${
                  notification.read ? "border-line-strong bg-surface" : "border-accent bg-accent"
                }`}
              />
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline justify-between gap-2">
                  <p className="truncate text-[0.8125rem] font-medium text-ink">
                    {notification.title}
                  </p>
                  <span className="shrink-0 font-mono text-[0.75rem] text-faint">
                    {relativeTime(notification.created_at)}
                  </span>
                </div>
                <p className="mt-0.5 line-clamp-2 text-[0.75rem] leading-relaxed text-muted">
                  {notification.body}
                </p>
                <p className="mt-1 font-mono text-[0.75rem] text-faint">
                  {notification.kind.replace(/_/g, " ")}
                </p>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function RuntimeCard({
  meta,
  aiOnline,
}: {
  meta?: MetaResponse | null;
  aiOnline: boolean;
}) {
  return (
    <Card className="flex flex-col overflow-hidden">
      <CardHeader
        title="Runtime"
        description="Reported by the running API and AI service."
        meta={
          <span className="inline-flex items-center gap-1.5 font-mono text-[0.75rem] text-faint">
            <span
              aria-hidden="true"
              className={`h-1.5 w-1.5 rounded-full ${aiOnline ? "bg-success" : "bg-warning"}`}
            />
            {aiOnline ? "linked" : "offline"}
          </span>
        }
      />
      <dl className="divide-y divide-line/70">
        {[
          {
            label: "Parser",
            value: <Badge mono>{meta?.parser || "not reported"}</Badge>,
          },
          {
            label: "LLM",
            value: (
              <Badge tone={meta?.llm?.configured ? "success" : "warning"}>
                {meta?.llm?.configured ? "configured" : "not configured"}
              </Badge>
            ),
          },
          {
            label: "Embeddings",
            value: <Badge mono>{meta?.embeddings?.mode || "not reported"}</Badge>,
          },
          {
            label: "AI service",
            value: (
              <Badge
                tone={
                  meta?.ai_service?.status === "unavailable"
                    ? "danger"
                    : meta
                      ? "success"
                      : "neutral"
                }
              >
                {meta?.ai_service?.status ?? "not reported"}
              </Badge>
            ),
          },
        ].map((row) => (
          <div key={row.label} className="flex items-center justify-between gap-3 px-4 py-2">
            <dt className="text-[0.8125rem] text-muted">{row.label}</dt>
            <dd>{row.value}</dd>
          </div>
        ))}
      </dl>
      {!meta?.llm?.configured ? (
        <p className="mt-auto border-t border-line px-4 py-2.5 text-[0.75rem] leading-relaxed text-faint">
          Answers stay extractive until a provider key is set. Graph, impact, health and documentation
          fallbacks keep working.
        </p>
      ) : (
        <p className="mt-auto border-t border-line px-4 py-2.5 text-[0.75rem] leading-relaxed text-faint">
          Model output is additive. Deterministic analysis still runs when the provider is unreachable.
        </p>
      )}
    </Card>
  );
}
