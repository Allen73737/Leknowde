export type Severity = "critical" | "high" | "medium" | "low" | "info";
export type RiskLevel = "low" | "medium" | "high" | "critical";
export type Confidence = "high" | "medium" | "low" | "insufficient";

export interface User {
  id: string;
  email: string;
  name: string;
  avatar_url: string;
  totp_enabled?: boolean;
  created_at: string;
}

export interface Organization {
  id: string;
  name: string;
  slug: string;
  role?: string;
  created_at?: string;
}

export interface Preferences {
  theme: "dark" | "light" | "system";
  default_workspace_id: string;
  density: "compact" | "comfortable";
  notification_kinds: string[];
}

export interface MeResponse {
  user: User;
  organization: Organization | Record<string, never>;
  preferences: Preferences;
}

export interface Workspace {
  id: string;
  organization_id: string;
  name: string;
  slug: string;
  description: string;
  role: string;
  repository_count: number;
  member_count: number;
  created_at: string;
  updated_at: string;
}

export interface Member {
  user_id: string;
  email: string;
  name: string;
  role: string;
  joined_at: string;
}

export interface Integration {
  id: string;
  provider: string;
  account_login: string;
  scopes: string;
  expires_at: string;
  created_at: string;
}

export type RepositoryStatus = "pending" | "indexing" | "ready" | "failed";

export interface Repository {
  id: string;
  workspace_id: string;
  provider: string;
  owner: string;
  name: string;
  full_name: string;
  description: string;
  language: string;
  visibility: string;
  html_url: string;
  default_branch: string;
  status: RepositoryStatus | string;
  parser_mode: string;
  path_scope: string;
  last_indexed_at: string;
  last_indexed_commit: string;
  is_demo: boolean;
  file_count: number;
  symbol_count: number;
  created_at: string;
  updated_at: string;
}

export interface Branch {
  name: string;
  head_sha: string;
  is_default: boolean;
}

export interface Commit {
  sha: string;
  message: string;
  author_name: string;
  author_email: string;
  committed_at: string;
}

export interface CodeFile {
  id: string;
  path: string;
  size: number;
  language: string;
  is_binary: boolean;
  line_count: number;
  content_sha: string;
  content?: string;
}

export interface TreeNode {
  path: string;
  name: string;
  type: "dir" | "file";
  language?: string;
  size?: number;
  children?: TreeNode[];
}

export interface Symbol {
  id: string;
  file_id: string;
  file_path: string;
  kind: string;
  name: string;
  qualified_name: string;
  signature: string;
  start_line: number;
  end_line: number;
  exported: boolean;
  doc_comment: string;
  parent_id?: string;
}

export interface GraphNode {
  id: string;
  kind: string;
  key: string;
  label: string;
  file_path: string;
  metadata?: Record<string, unknown> | null;
  in_degree: number;
  out_degree: number;
}

export interface GraphEdge {
  from: string;
  to: string;
  relation: string;
  weight: number;
  line?: number;
  file_path?: string;
}

export interface Graph {
  nodes: GraphNode[];
  edges: GraphEdge[];
  truncated: boolean;
}

export interface GraphResponse {
  graph: Graph;
  view: string;
}

export interface Job {
  id: string;
  repository_id: string;
  branch: string;
  kind: string;
  status: "queued" | "running" | "completed" | "failed" | string;
  progress: number;
  current_step: string;
  files_total: number;
  files_processed: number;
  symbols_found: number;
  error: string;
  logs: string[];
  attempts: number;
  started_at: string;
  completed_at: string;
  created_at: string;
}

export interface Evidence {
  file_path: string;
  start_line: number;
  end_line: number;
  symbol?: string;
  snippet: string;
  reason: string;
  kind: string;
}

export interface RepoStats {
  files: number;
  symbols: number;
  functions: number;
  classes: number;
  components: number;
  apis: number;
  tests: number;
  lines: number;
  edges: number;
  nodes: number;
  chunks: number;
  languages: Record<string, number>;
  top_files: FileMatch[];
  disk_bytes: number;
  findings: number;
  critical_findings: number;
}

export interface FileMatch {
  path: string;
  language: string;
  line_count: number;
  matches: number;
  preview: string;
  line: number;
}

export interface RepositoryResponse {
  repository: Repository;
  stats: RepoStats;
  branches: Branch[];
  jobs: Job[];
  commits: Commit[];
  branch: string;
  archive?: RepositoryArchive;
}

/** A local source snapshot stored in this instance, not a Git checkout. */
export interface RepositoryArchive {
  id: string;
  repository_id: string;
  filename: string;
  file_count: number;
  total_bytes: number;
  skipped: number;
  created_at: string;
}

export interface OverviewResponse {
  repository: Repository;
  branch: string;
  stats: RepoStats;
  commits: Commit[];
  endpoints: string[];
  graph: { nodes: number; edges: number };
}

export interface TreeResponse {
  branch: string;
  count: number;
  tree: TreeNode[];
  files: CodeFile[];
}

export interface FileResponse {
  file: CodeFile;
  symbols: Symbol[];
  dependencies: DependencyRef[];
  evidence?: Evidence[];
}

export interface DependencyRef {
  from: string;
  to: string;
  relation: string;
  direction: "incoming" | "outgoing" | string;
  counterpart: string;
  counterpart_label: string;
  is_file: boolean;
  line: number;
  confidence: number;
}

export interface CodeExplainSymbol {
  id?: string;
  kind: string;
  name: string;
  qualified_name: string;
  signature: string;
  start_line: number;
  end_line: number;
  exported: boolean;
  doc_comment: string;
}

export interface CodeExplainEdge {
  path: string;
  relation: string;
  line: number;
  direction: "incoming" | "outgoing" | string;
  confidence?: number;
}

export interface CodeExplainCall {
  direction: "incoming" | "outgoing" | "internal" | string;
  from_label: string;
  to_label: string;
  from_file_path: string;
  to_file_path: string;
  line: number;
  confidence: number;
}

export interface CodeExplainFinding {
  id: string;
  kind: string;
  severity: Severity;
  title: string;
  description: string;
  start_line: number;
  end_line: number;
  evidence: string;
}

export interface CodeExplainRisk {
  label: string;
  severity: string;
  detail: string;
}

export interface CodeExplanation {
  mode: "deterministic";
  notice: string;
  file: {
    path: string;
    language: string;
    line_count: number;
    size: number;
    is_binary: boolean;
    content_sha: string;
  };
  symbol?: CodeExplainSymbol | null;
  summary: string[];
  structure: CodeExplainSymbol[];
  imports: CodeExplainEdge[];
  dependents: CodeExplainEdge[];
  references: CodeExplainCall[];
  findings: CodeExplainFinding[];
  metrics: {
    lines: number;
    symbols: number;
    exported_symbols: number;
    imports: number;
    dependents: number;
    calls_out: number;
    calls_in: number;
    findings: number;
    language: string;
  };
  risks: CodeExplainRisk[];
  evidence: { path: string; start_line: number; end_line: number; reason: string }[];
  limits: string[];
}

export interface CodeNarrativeResponse {
  mode: "generated" | "deterministic";
  answer: string;
  notice?: string;
  model?: string;
  provider?: string;
  confidence?: string;
  uncertainty?: string;
  grounded?: boolean;
  detail?: string;
  limits?: string[];
  evidence?: { path: string; start_line: number; end_line: number; reason: string }[];
}

/** A stored explanation snapshot, independent of the current file revision. */
export interface PinnedExplanation {
  id: string;
  repository_id: string;
  file_path: string;
  symbol: string;
  content_sha: string;
  title: string;
  payload?: string;
  created_by: string;
  created_at: string;
  stale: boolean;
}

export interface SearchResponse {
  query: string;
  files: FileMatch[];
  symbols: Symbol[];
  evidence: Evidence[];
  strategy: string;
  candidates: number;
  fusion?: string;
  embedding_mode?: string;
  embedding_notice?: string;
  vector_model?: string;
  budget?: RetrievalBudget;
}

export interface DependencyRelationCount {
  relation: string;
  count: number;
}

export interface DependencyTopFile {
  path: string;
  in_degree: number;
}

export interface DependencySummaryResult {
  total: number;
  relations: DependencyRelationCount[];
  top_files: DependencyTopFile[];
}

export interface ModuleEdge {
  from: string;
  to: string;
  count: number;
}

export interface UnusedImport {
  file: string;
  line: number;
  imports: string;
  confidence: number;
  reason: string;
}

export interface DependenciesResponse {
  summary: DependencySummaryResult;
  modules: ModuleEdge[];
  cycles: string[][];
  unused_imports: UnusedImport[];
}

export interface Finding {
  id: string;
  kind: string;
  severity: Severity;
  title: string;
  description: string;
  file_path: string;
  start_line: number;
  end_line: number;
  status: string;
  evidence: string;
}

export interface HealthResponse {
  analyzed_at: string;
  cycles: string[][] | null;
  findings: Finding[];
  parser: string;
  stats: RepoStats;
  summary: {
    score: number;
    grade: string;
    findings: number;
    by_severity: Record<string, number>;
    by_kind: Record<string, number>;
    penalties: { label: string; points: number; count: number }[];
    limitations: string[];
    metrics: {
      files: number;
      lines: number;
      functions: number;
      average_function_length: number;
      max_cyclomatic_complexity: number;
      average_cyclomatic_complexity: number;
      duplicate_blocks: number;
      circular_groups: number;
      untested_files: number;
      comment_ratio: number;
    };
  };
  unused_import_candidates: {
    confidence: number;
    file: string;
    imports: string;
    line: number;
    reason: string;
  }[];
  trend?: {
    at: string;
    score: number;
    grade: string;
    commit_sha: string;
    label: string;
  }[];
}

export interface OnboardingResponse {
  overview: string[];
  architecture: string[];
  steps: {
    order: number;
    title: string;
    why: string;
    files: string[];
    exercise: string;
  }[];
  key_files: {
    path: string;
    language: string;
    lines: number;
    in_degree: number;
    out_degree: number;
    role: string;
  }[];
  questions_to_ask_the_codebase: string[];
  estimated_hours: number;
  facts: {
    repository: Repository;
    branch: string;
    stats: RepoStats;
    modules: string[];
    entry_points: string[];
    endpoints: string[];
    entities: string[];
    tests: string[];
    languages: Record<string, number>;
    dependency_counts: Record<string, number>;
  };
}

export interface TwinResponse {
  nodes: number;
  edges: number;
  kinds: { kind: string; count: number; edges: number }[];
  graph: Graph;
  repository: {
    id: string;
    full_name: string;
    branch: string;
    status: string;
    parser: string;
  };
}

export interface RiskFactor {
  label: string;
  weight: number;
  evidence: string;
}

export interface RiskAssessment {
  score: number;
  level: RiskLevel;
  factors: RiskFactor[];
  rationale: string;
  formula: string;
}

export interface ImpactSeed {
  key: string;
  label: string;
  kind: string;
  file_path: string;
  why: string;
}

export interface ImpactFile {
  path: string;
  depth: number;
  via: string;
  relation: string;
  reason?: string;
}

export interface ImpactAnalysis {
  request: string;
  parser: string;
  strategy: string;
  seeds: ImpactSeed[];
  affected_files: ImpactFile[];
  affected_symbols: { key: string; label: string; kind: string; file_path: string }[];
  affected_apis: string[];
  affected_entities: string[];
  affected_services: string[];
  existing_tests: string[];
  recommended_tests: string[];
  test_plan: string[];
  implementation_sequence: string[];
  rollback_considerations: string[];
  documentation_updates: string[];
  recent_commits: Commit[];
  evidence: Evidence[];
  graph: Graph;
  risk: RiskAssessment;
  uncertainty: string[];
  ai_narrative: Record<string, unknown>;
  ai_narrative_status: string;
}

export interface ImpactReport {
  id: string;
  repository_id: string;
  user_id: string;
  title: string;
  request: string;
  summary: string;
  risk_level: RiskLevel;
  risk_rationale: string;
  payload: string;
  confidence: string;
  created_at: string;
}

export interface CreateImpactResponse {
  analysis: ImpactAnalysis;
  report: ImpactReport;
}

export interface ImpactListResponse {
  reports: ImpactReport[];
}

export interface ImpactDetailResponse {
  report: ImpactReport;
  analysis: ImpactAnalysis;
}

export interface DocumentRecord {
  id: string;
  repository_id: string;
  kind: string;
  title: string;
  path: string;
  content: string;
  status: string;
  source_fingerprint: string;
  drift: string;
  created_by: string;
  updated_at: string;
  created_at: string;
}

export interface DocumentsResponse {
  documents: DocumentRecord[];
  kinds: { kind: string; title: string; description: string; requires_llm: boolean }[];
  source_fingerprint: string;
}

export interface DocumentResponse {
  document: DocumentRecord;
  drifted: boolean;
  repository: Repository;
}

export interface ChatScopeRequest {
  kind: "repo" | "file" | "module" | "contract";
  file_path?: string;
  module?: string;
  method?: string;
  route?: string;
}

export interface AnswerCitation {
  file_path: string;
  symbol?: string;
  unit: number;
}

export interface AnswerContract {
  passed: boolean;
  grounded: boolean;
  confidence: string;
  citations: AnswerCitation[];
  cited_files: string[];
  claim_units: number;
  uncited_claims: number;
  required_citation: boolean;
  rule: string;
  notice?: string;
}

export interface RetrievalBudget {
  max_candidate_chunks: number;
  candidate_chunks: number;
  evidence_supplied: number;
  approx_tokens: number;
}

export interface AssistantPreferences {
  detail: "concise" | "balanced" | "thorough" | string;
  style: "mentor" | "technical" | "executive" | string;
  focus: string;
  updated_at?: string;
}

export interface AssistantPreferencesResponse {
  preferences: AssistantPreferences;
  options?: { detail: string[]; style: string[] };
  note?: string;
}

export interface AssistantPlan {
  original: string;
  query: string;
  intent: string;
  intent_label: string;
  answer_shape: string;
  focus?: string[];
  sub_questions?: string[];
  followups: string[];
  is_followup: boolean;
  evidence_needs?: string[];
  note?: string;
}

export interface AssistantPersonalization {
  user_name?: string;
  detail: string;
  style: string;
  focus?: string;
  note: string;
}

export interface RepositoryProfile {
  full_name: string;
  provider?: string;
  branch?: string;
  description?: string;
  language?: string;
  languages?: Record<string, number>;
  file_count: number;
  symbol_count: number;
  path_scope?: string;
  html_url?: string;
  visibility?: string;
  default_branch?: string;
  indexed_commit?: string;
  last_indexed_at?: string;
  is_demo: boolean;
  readme_path?: string;
  manifest_files?: string[];
  top_level_entries?: string[];
  owner?: string;
}

export interface AssistantCapabilities {
  can_answer: string[];
  cannot_do: string[];
  llm: string;
  embeddings: string;
  repository: string;
  personalisation_note: string;
}

export interface ChatResponse {
  conversation_id: string;
  completed: boolean;
  mode?: "generated" | "retrieval" | "insufficient" | string;
  answer: string;
  notice?: string;
  detail?: string;
  evidence: Evidence[];
  symbols?: Symbol[];
  files?: string[];
  strategy?: string;
  fusion?: string;
  candidates?: number;
  embedding_mode?: string;
  embedding_notice?: string;
  vector_model?: string;
  budget?: RetrievalBudget;
  plan?: AssistantPlan;
  followups?: string[];
  personalization?: AssistantPersonalization;
  assistant_preferences?: AssistantPreferences;
  repository_profile?: RepositoryProfile;
  capabilities?: AssistantCapabilities;
  retrieval_query?: string;
  what_i_read?: {
    kind: string;
    scope: string;
    files: string[];
    candidate_chunks: number;
    max_candidate_chunks: number;
    evidence_supplied: number;
    approx_tokens: number;
    embedding_mode: string;
    candidate_limit_reached: boolean;
    note: string;
  };
  scope?: { kind: string; label: string; notice?: string };
  scope_notice?: string;
  grounded?: boolean;
  contract?: AnswerContract;
  fallback_contract?: AnswerContract;
  fallback_used?: boolean;
  withheld_generated?: boolean;
  confidence: Confidence | string;
  uncertainty?: string;
  model?: string;
  provider?: string;
  tokens_in?: number;
  tokens_out?: number;
}

export interface Conversation {
  id: string;
  repository_id: string;
  title: string;
  created_at: string;
  updated_at: string;
}

export interface Message {
  id: string;
  role: "user" | "assistant";
  content: string;
  evidence: Evidence[];
  uncertainty: string;
  model: string;
  tokens_in: number;
  tokens_out: number;
  created_at: string;
}

export interface PullRequest {
  number: number;
  title: string;
  state: string;
  author: string;
  branch: string;
  base: string;
  additions: number;
  deletions: number;
  changed_files: number;
  url: string;
  created_at: string;
  body: string;
}

export interface PullRequestAnalysis {
  number: number;
  title: string;
  files: { path: string; status: string; additions: number; deletions: number; patch: string }[];
  changed_paths: string[];
  modules: string[];
  impact: {
    path: string;
    depth: number;
    via: string;
    relation: string;
    risk?: string;
  }[];
  risk: RiskAssessment;
  missing_tests: string[];
  review_recommendations: string[];
  evidence: Evidence[];
  uncertainty: string[];
}

export interface Notification {
  id: string;
  kind: string;
  title: string;
  body: string;
  link: string;
  read: boolean;
  created_at: string;
}

export interface AuditLog {
  id: string;
  action: string;
  target_type: string;
  target_id: string;
  actor_email: string;
  metadata: string;
  ip: string;
  created_at: string;
  entry_hash?: string;
}

export interface AuditChainReport {
  checked: number;
  legacy: number;
  verified: boolean;
  broken_ids: string[];
  first_at: string;
  last_at: string;
  /** Present when retention pruned older entries and the retained segment was anchored. */
  retention_anchor_id?: string;
  retention_anchor_at?: string;
}

export interface DashboardResponse {
  stats: {
    workspaces: number;
    repositories: number;
    ready_repositories: number;
    files: number;
    symbols: number;
    findings: number;
    critical_findings: number;
    active_jobs: number;
    conversations: number;
    impact_reports: number;
  };
  recent_repositories: Repository[];
  notifications: Notification[];
}

export interface MetaResponse {
  product?: string;
  tagline?: string;
  service?: string;
  version: string;
  environment?: string;
  api_version?: string;
  capabilities: Record<string, unknown>;
  llm?: { configured: boolean; provider: string; model: string; reason?: string };
  embeddings?: { mode: string; model: string };
  parser?: string;
  integrations?: Record<string, boolean>;
  ai_service?: { status: string; error?: string };
  ai?: Record<string, unknown>;
}

export interface WorkspacesResponse {
  workspaces: Workspace[];
}

export interface WorkspaceDetailResponse {
  workspace: Workspace;
  repositories: Repository[];
}

export interface MembersResponse {
  members: Member[];
}

export interface IntegrationsResponse {
  integrations: Integration[];
  github_oauth_enabled: boolean;
}

export interface RepositoriesResponse {
  repositories: Repository[];
}

export interface BranchesResponse {
  branches: Branch[];
}

export interface JobsResponse {
  jobs: Job[];
}

export interface ConversationsResponse {
  conversations: Conversation[];
}

export interface MessagesResponse {
  conversation: Conversation;
  messages: Message[];
}

export interface PullRequestsResponse {
  pull_requests: PullRequest[];
  provider: string;
  demo: boolean;
}

export interface NotificationsResponse {
  notifications: Notification[];
  unread: number;
  kinds?: string[];
  counts?: Record<string, number>;
  polled_at?: string;
}

export interface AuditLogsResponse {
  logs: AuditLog[];
  total: number;
  next: string;
  limit?: number;
  actions?: string[];
  target_types?: string[];
}

export interface SessionInfo {
  id: string;
  ip: string;
  user_agent: string;
  created_at: string;
  last_seen_at: string;
  current: boolean;
}

export interface SessionsResponse {
  sessions: SessionInfo[];
  count: number;
}

/* Per-repository email preferences and push webhooks. */
export interface RepositorySubscription {
  repository_id: string;
  email_immediate: boolean;
  email_digest: boolean;
  kinds: string[];
}

export interface SubscriptionResponse {
  subscription: RepositorySubscription;
  available_kinds: string[];
  /** False when this instance has no SMTP relay, so nothing can be delivered. */
  email_ready?: boolean;
}

export interface SubscriptionSaveResponse {
  subscription: RepositorySubscription;
  note: string;
  email_ready: boolean;
}

export interface RepositoryWebhook {
  repository_id: string;
  provider: string;
  created_at: string;
  last_delivery_at: string;
  last_delivery_status: string;
  last_delivery_note: string;
}

export interface WebhookResponse {
  webhook: RepositoryWebhook;
  exists: boolean;
  url: string;
  note: string;
}

export interface WebhookCreateResponse {
  secret: string;
  url: string;
  note: string;
}

export interface SavedSearch {
  id: string;
  workspace_id: string;
  repository_id: string;
  name: string;
  query: string;
  created_at: string;
}

export interface SavedSearchesResponse {
  searches: SavedSearch[];
}

export interface TOTPStatusResponse {
  enabled: boolean;
  pending: boolean;
  recovery_remaining: number;
  algorithm: string;
  digits: number;
  period_seconds: number;
}

export interface SymbolSearchHit extends Symbol {
  repository_id: string;
  repository_name: string;
}

export interface SymbolSearchResponse {
  symbols: SymbolSearchHit[];
  query: string;
  count: number;
  scope: string;
}

export interface GenerateDocumentResponse {
  document: DocumentRecord;
  generated_by_model: boolean;
  provider: string;
  note: string;
  drifted?: boolean;
}

export interface AboutMetadata {
  description: string;
  topics: string[];
  source: string;
  source_fingerprint: string;
  limits: string[];
}

export interface ReadmeResponse {
  title: string;
  markdown: string;
  about: AboutMetadata;
  repository: Repository;
  has_readme: boolean;
  license_file: string;
  manifests: string[];
  saved_document_id: string;
  source_fingerprint: string;
  generated_by: string;
  max_topics: number;
  max_description: number;
}

export interface SaveReadmeResponse {
  document: DocumentRecord;
  about: AboutMetadata;
  markdown: string;
}

export interface SaveAboutResponse {
  description: string;
  topics: string[];
  source: string;
}

export interface ProviderRepository {
  owner: string;
  name: string;
  full_name: string;
  description: string;
  language: string;
  private: boolean;
  default_branch: string;
  html_url: string;
  external_id: string;
}

export interface ProviderRepositoriesResponse {
  repositories: ProviderRepository[];
  provider: string;
}

export interface ApiErrorPayload {
  error: string;
  message: string;
  document_id?: string;
  updated_at?: string;
}

// ---------------------------------------------------------------------------
// API contracts (cross-repository)
// ---------------------------------------------------------------------------

export interface Contract {
  id: string;
  repository_id: string;
  repository_name?: string;
  branch: string;
  commit_sha?: string;
  direction: string;
  method: string;
  path: string;
  normalized_path: string;
  operation: string;
  file_path: string;
  line: number;
  handler?: string;
  source?: string;
}

export interface ContractLink {
  producer_repository_id: string;
  producer_repository_name: string;
  producer_file: string;
  producer_line: number;
  consumer_repository_id: string;
  consumer_repository_name: string;
  consumer_file: string;
  consumer_line: number;
  method: string;
  path: string;
  operation: string;
  match: string;
  confidence: number;
  cross_repository: boolean;
}

export interface ContractSurface {
  producers: Contract[];
  consumers: Contract[];
  links: ContractLink[];
  unmatched_consumers: Contract[];
  orphan_producers: Contract[];
  cross_repo_links: number;
  totals: { producers: number; consumers: number };
  analyzed_at: string;
  limitations: string[];
}

export interface ContractRepository {
  repository: Repository;
  branch: string;
  indexed: boolean;
  producers: Contract[];
  consumers: Contract[];
}

export interface ContractWorkspace {
  workspace_id: string;
  repositories: ContractRepository[];
  surface: ContractSurface;
  summary: {
    repositories: number;
    indexed_repositories: number;
    producers: number;
    consumers: number;
    links: number;
    cross_repo_links: number;
    unmatched_consumers: number;
    orphan_producers: number;
  };
  limitations: string[];
}

export interface ContractEndpoint {
  method: string;
  path: string;
  file: string;
  line: number;
}

export interface ContractBreakingChange {
  kind: string;
  severity: string;
  method: string;
  path: string;
  detail: string;
  base_file?: string;
  head_file?: string;
  consumers?: ContractLink[];
}

export interface ContractDiff {
  repository: Repository;
  base_branch: string;
  head_branch: string;
  base_commit: string;
  head_commit: string;
  diff: {
    base_commit?: string;
    head_commit?: string;
    added: ContractEndpoint[];
    removed: ContractEndpoint[];
    renamed_parameters: ContractBreakingChange[];
    breaking: ContractBreakingChange[];
    unchanged: number;
    base_total: number;
    head_total: number;
    limitations: string[];
  };
  affected_repositories: string[];
  missing_branches: string[];
  limitations: string[];
}

// ---------------------------------------------------------------------------
// Architecture snapshots and temporal diff
// ---------------------------------------------------------------------------

export interface SnapshotRef {
  id: string;
  commit_sha: string;
  branch: string;
  label: string;
  created_at: string;
  nodes: number;
  edges: number;
  files: number;
  modules: number;
  api_producers: number;
  api_consumers: number;
  cycles: number;
  health_score?: number;
  health_grade?: string;
}

export interface ModuleEdgeChange {
  from: string;
  to: string;
  before: number;
  after: number;
  delta: number;
}

export interface DriftFactor {
  label: string;
  points: number;
  detail: string;
}

export interface ArchitectureSnapshot {
  id: string;
  repository_id: string;
  branch: string;
  commit_sha: string;
  label: string;
  nodes: number;
  edges: number;
  files: number;
  modules: number;
  api_producers: number;
  api_consumers: number;
  cycles: number;
  health_score?: number;
  health_grade?: string;
  finding_counts?: Record<string, number>;
  created_at: string;
  payload?: {
    files: string[];
    modules: string[];
    module_edges: ModuleEdge[];
    cycles: string[][];
    producers: string[];
    consumers: string[];
    top_files: { path: string; in_degree: number }[];
    imports: number;
    symbols: number;
    cross_module_edges: number;
  };
}

export interface TemporalDiff {
  base: SnapshotRef;
  head: SnapshotRef;
  added_files: string[];
  removed_files: string[];
  added_module_edges: ModuleEdgeChange[];
  removed_module_edges: ModuleEdgeChange[];
  changed_module_edges: ModuleEdgeChange[];
  new_cycles: string[][];
  resolved_cycles: string[][];
  added_apis: string[];
  removed_apis: string[];
  coupling_delta: number;
  cross_module_delta: number;
  edge_delta: number;
  file_delta: number;
  drift_score: number;
  drift_level: string;
  drift_factors: DriftFactor[];
  summary: string[];
  limitations: string[];
}

// ---------------------------------------------------------------------------
// Ownership / hotspots / bus factor
// ---------------------------------------------------------------------------

export interface AuthorShare {
  name: string;
  email: string;
  touches: number;
  additions: number;
  deletions: number;
  share: number;
}

export interface AuthorOwnership {
  name: string;
  email: string;
  commits: number;
  files: number;
  touches: number;
  additions: number;
  deletions: number;
  share: number;
  last_active: string;
}

export interface FileOwnership {
  path: string;
  touches: number;
  additions: number;
  deletions: number;
  lines: number;
  fan_in: number;
  findings: number;
  authors: AuthorShare[];
  top_author: string;
  top_author_email: string;
  top_share: number;
  bus_factor: number;
  last_touched: string;
}

export interface ModuleOwnership {
  module: string;
  files: number;
  touches: number;
  top_author: string;
  top_email: string;
  top_share: number;
  bus_factor: number;
  hotspot_sum: number;
}

export interface Hotspot {
  path: string;
  score: number;
  breakdown: Record<string, number>;
  reason: string;
  top_author: string;
  bus_factor: number;
}

export interface CodeownerRule {
  pattern: string;
  handle: string;
  owner: string;
  share: number;
  touches: number;
  line: string;
}

export interface OwnershipReport {
  repository: Repository;
  branch: string;
  authors: AuthorOwnership[];
  files: FileOwnership[];
  modules: ModuleOwnership[];
  hotspots: Hotspot[];
  unowned_hotspots: string[];
  codeowners: CodeownerRule[];
  repo_bus_factor: number;
  top_author_share: number;
  total_touches: number;
  commits_with_file_evidence: number;
  total_stored_commits: number;
  limitations: string[];
}

// ---------------------------------------------------------------------------
// Test impact selection
// ---------------------------------------------------------------------------

export interface TestReason {
  test: string;
  covers: string;
  hops: number;
  chain: string[];
  confidence: string;
  evidence: string;
}

export interface TestSelection {
  repository: Repository;
  branch: string;
  changed_files: string[];
  affected_files: { path: string; depth: number; via: string; why: string; chain: string[] }[];
  direct_tests: string[];
  transitive_tests: string[];
  selected_tests: string[];
  reasons: TestReason[];
  unmapped_files: string[];
  runner: string;
  command: string;
  full_suite_command: string;
  command_rationale: string;
  confidence: string;
  confidence_score: number;
  caveats: string[];
}

// ---------------------------------------------------------------------------
// CI / check gate
// ---------------------------------------------------------------------------

export interface Violation {
  code: string;
  severity: string;
  message: string;
  file?: string;
  line?: number;
  end_line?: number;
  rule: string;
}

export interface CheckResult {
  repository: Repository;
  branch: string;
  verdict: string;
  passed: boolean;
  health: {
    score: number;
    grade: string;
    findings: number;
    by_severity: Record<string, number>;
    by_kind: Record<string, number>;
    penalties: { label: string; points: number; count: number }[];
    limitations: string[];
    metrics: any;
  };
  violations: Violation[];
  counts: { [key: string]: number };
  policy: any;
  generated_at: string;
  limitations: string[];
}

// ---------------------------------------------------------------------------
// Guardrails
// ---------------------------------------------------------------------------

export interface ForbiddenDependency {
  from: string;
  to: string;
  reason: string;
}

export interface PolicyConfig {
  fail_on: string;
  min_health: number;
  max_cycles: number;
  max_findings: Record<string, number>;
  max_module_fanout: number;
  forbidden_dependencies: ForbiddenDependency[];
  require_doc_current: boolean;
  min_bus_factor: number;
  ignore_paths: string[];
  license_allow?: string[];
  license_deny?: string[];
}

export interface PolicyRunSummary {
  id: string;
  repository_id: string;
  policy_id: string;
  branch: string;
  commit_sha: string;
  verdict: string;
  passed: boolean;
  health_score: number;
  health_grade: string;
  violations: number;
  created_by: string;
  created_at: string;
}

export interface PolicyRun extends PolicyRunSummary {
  result: CheckResult;
}

export interface RepositoryPolicy {
  id: string;
  repository_id: string;
  name: string;
  description: string;
  config: PolicyConfig;
  created_by: string;
  created_at: string;
  updated_at: string;
  latest_run?: PolicyRunSummary | null;
  run_count: number;
}

export interface PoliciesResponse {
  repository: Repository;
  branch: string;
  policies: RepositoryPolicy[];
}

export interface SavePolicyResponse {
  policy: RepositoryPolicy;
}

export interface RunPolicyResponse {
  policy: RepositoryPolicy;
  run: PolicyRun;
}

export interface PolicyRunsResponse {
  policy: RepositoryPolicy;
  runs: PolicyRunSummary[];
}

export interface PolicyRunResponse {
  run: PolicyRun;
}

// ---------------------------------------------------------------------------
// Supply chain, risk and repository scope (features 8, 9, 11)
// ---------------------------------------------------------------------------

export interface SupplyDependency {
  name: string;
  version: string;
  ecosystem: string;
  license: string;
  source_file: string;
  direct: boolean;
}

export interface LicenseCount {
  license: string;
  count: number;
}

export interface ManifestReport {
  path: string;
  kind: string;
  status: string;
  dependencies: number;
  warning?: string;
}

export interface LicensesResponse {
  branch: string;
  path_scope: string;
  license_count: number;
  unknown_license: number;
  licenses: LicenseCount[];
  dependencies: SupplyDependency[];
  dependency_count: number;
  truncated: boolean;
  manifest_files: string[];
  manifest_reports?: ManifestReport[];
  limitations: string[];
  notice: string;
}

export interface AdvisoryHistoryEntry {
  id: string;
  action: string;
  advisory_count: number;
  details: string;
  actor_id?: string;
  created_at: string;
}

export interface AdvisoryHistoryResponse {
  history: AdvisoryHistoryEntry[];
  count: number;
  notice: string;
}

export interface AdvisoryFormatResponse {
  content_type: string;
  max_body_bytes: number;
  max_records: number;
  endpoints: Record<string, string>;
  required_fields: string[];
  optional_fields: string[];
  field_limits: Record<string, number>;
  allowed_ecosystems: string[];
  allowed_severities: string[];
  severity_default: string;
  source_values: string[];
  source_rule: string;
  advisory_id_rule: string;
  affected_versions_syntax: {
    description: string;
    supported: string[];
    example: string;
  };
  matching: string;
  example: { advisories: OSVAdvisory[] };
  notice: string;
}

export interface RiskResponse {
  branch: string;
  path_scope: string;
  method: string;
  notice: string;
  files_scanned: number;
  findings: Finding[];
  counts: {
    severity: Record<string, number>;
    by_kind: Record<string, number>;
    total: number;
  };
  advisories_imported: number;
  advisory_matches: number;
  generated_at: string;
  limitations: string[];
}

export interface OSVAdvisory {
  id?: string;
  advisory_id: string;
  ecosystem: string;
  package_name: string;
  summary: string;
  severity: string;
  affected_versions: string;
  fixed_version: string;
  source?: string;
  imported_by?: string;
  imported_at?: string;
}

export interface AdvisoriesResponse {
  advisories: OSVAdvisory[];
  count: number;
  notice: string;
}

export interface ScopeUpdateResponse {
  repository: Repository;
  job: Job;
  note: string;
}
