"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowUp,
  BookOpen,
  ListChecks,
  MessageSquare,
  MessageSquarePlus,
  Settings2,
  ShieldCheck,
  ShieldQuestion,
} from "lucide-react";

import { LogoLoader } from "@/components/brand/logo-loader";
import { EvidencePanel } from "@/components/evidence/evidence-panel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, Input, Select, Textarea } from "@/components/ui/field";
import { Markdown } from "@/components/ui/markdown";
import { apiClient, apiPost, apiPut } from "@/lib/client-api";
import { cn, relativeTime } from "@/lib/format";
import { useReducedMotionSafe } from "@/lib/use-reduced-motion";
import type {
  AnswerContract,
  AssistantCapabilities,
  AssistantPlan,
  AssistantPreferences,
  AssistantPreferencesResponse,
  AssistantPersonalization,
  ChatResponse,
  ChatScopeRequest,
  Conversation,
  Evidence,
  MessagesResponse,
  RepositoryProfile,
  RetrievalBudget,
  Symbol,
} from "@/lib/types";

interface LocalMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  evidence: Evidence[];
  symbols?: Symbol[];
  uncertainty?: string;
  notice?: string;
  detail?: string;
  mode?: string;
  confidence?: string;
  model?: string;
  provider?: string;
  strategy?: string;
  fusion?: string;
  embedding_mode?: string;
  embedding_notice?: string;
  vector_model?: string;
  candidates?: number;
  budget?: RetrievalBudget;
  contract?: AnswerContract;
  fallback_used?: boolean;
  withheld_generated?: boolean;
  scope?: { kind: string; label: string; notice?: string };
  what_i_read?: ChatResponse["what_i_read"];
  plan?: AssistantPlan;
  followups?: string[];
  personalization?: AssistantPersonalization;
  capabilities?: AssistantCapabilities;
  created_at: string;
}

const confidenceTone: Record<string, "success" | "accent" | "warning" | "danger"> = {
  high: "success",
  medium: "accent",
  low: "warning",
  insufficient: "danger",
};

const SCOPE_KINDS = [
  { value: "repo", label: "Whole project" },
  { value: "file", label: "Single file" },
  { value: "module", label: "Module / directory" },
  { value: "contract", label: "API contract" },
] as const;

const BUDGETS = [300, 900, 1800, 4000];

const DETAIL_OPTIONS = [
  { value: "concise", label: "Concise" },
  { value: "balanced", label: "Balanced" },
  { value: "thorough", label: "Thorough" },
];

const STYLE_OPTIONS = [
  { value: "technical", label: "Technical" },
  { value: "mentor", label: "Mentor / walkthrough" },
  { value: "executive", label: "Executive summary" },
];

function modeBadge(message: LocalMessage): { tone: "success" | "accent" | "warning" | "danger" | "neutral"; label: string } {
  if (message.mode === "generated") return { tone: "accent", label: "generated + cited" };
  if (message.mode === "insufficient" || message.withheld_generated) {
    return { tone: "danger", label: "generated answer withheld" };
  }
  if (message.mode === "retrieval") return { tone: "warning", label: "retrieval summary" };
  return { tone: "warning", label: "evidence only" };
}

export function Assistant({
  repositoryID,
  repositoryName,
  repositoryScope = "",
  suggestions,
  initialQuestion = "",
}: {
  repositoryID: string;
  repositoryName: string;
  repositoryScope?: string;
  suggestions: string[];
  initialQuestion?: string;
}) {
  const router = useRouter();
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [conversationID, setConversationID] = useState<string>("");
  const [messages, setMessages] = useState<LocalMessage[]>([]);
  const [question, setQuestion] = useState(initialQuestion);
  const [scopeKind, setScopeKind] = useState<ChatScopeRequest["kind"]>("repo");
  const [scopeFile, setScopeFile] = useState("");
  const [scopeModule, setScopeModule] = useState("");
  const [scopeMethod, setScopeMethod] = useState("GET");
  const [scopeRoute, setScopeRoute] = useState("");
  const [budget, setBudget] = useState("900");
  const [asking, setAsking] = useState(false);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [error, setError] = useState("");
  const [prefs, setPrefs] = useState<AssistantPreferences>({ detail: "balanced", style: "technical", focus: "" });
  const [prefsLoaded, setPrefsLoaded] = useState(false);
  const [savingPrefs, setSavingPrefs] = useState(false);
  const [prefsStatus, setPrefsStatus] = useState("");
  const [capabilities, setCapabilities] = useState<AssistantCapabilities | null>(null);
  const [profile, setProfile] = useState<RepositoryProfile | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const reduce = useReducedMotionSafe();

  useEffect(() => {
    void refreshConversations();
    void loadPreferences();
    void loadCapabilities();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repositoryID]);

  useEffect(() => {
    const container = scrollRef.current;
    if (!container) return;
    container.scrollTo({
      top: container.scrollHeight,
      behavior: reduce ? "auto" : "smooth",
    });
  }, [messages, asking, reduce]);

  async function refreshConversations() {
    try {
      const result = await apiClient<{ conversations: Conversation[] }>(`/repositories/${repositoryID}/conversations`);
      setConversations(result.conversations ?? []);
    } catch {
      // Conversation history is optional; the chat endpoint can start a new one.
    }
  }

  async function loadCapabilities() {
    try {
      const result = await apiClient<{
        capabilities?: AssistantCapabilities;
        repository_profile?: RepositoryProfile;
      }>(`/repositories/${repositoryID}/assistant/capabilities`);
      if (result.capabilities) setCapabilities(result.capabilities);
      if (result.repository_profile) setProfile(result.repository_profile);
    } catch {
      // The chat response also carries capabilities; the panel stays hidden
      // rather than claiming limits that could not be loaded.
    }
  }

  async function loadPreferences() {
    try {
      const result = await apiClient<AssistantPreferencesResponse>("/users/me/assistant-preferences");
      if (result.preferences) {
        setPrefs({
          detail: result.preferences.detail || "balanced",
          style: result.preferences.style || "technical",
          focus: result.preferences.focus || "",
          updated_at: result.preferences.updated_at,
        });
      }
    } catch {
      // Defaults are used if the user's preferences cannot be loaded.
    } finally {
      setPrefsLoaded(true);
    }
  }

  async function savePreferences() {
    if (savingPrefs) return;
    setSavingPrefs(true);
    setPrefsStatus("");
    setError("");
    try {
      const result = await apiPut<{ preferences: AssistantPreferences; note?: string }>("/users/me/assistant-preferences", {
        detail: prefs.detail,
        style: prefs.style,
        focus: prefs.focus.trim(),
      });
      if (result.preferences) {
        setPrefs({
          detail: result.preferences.detail,
          style: result.preferences.style,
          focus: result.preferences.focus || "",
          updated_at: result.preferences.updated_at,
        });
      }
      setPrefsStatus("Saved. Your preferences apply to new questions; they never relax the citation contract.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save assistant preferences.");
    } finally {
      setSavingPrefs(false);
    }
  }

  async function openConversation(conversation: Conversation) {
    setConversationID(conversation.id);
    setLoadingHistory(true);
    setError("");
    try {
      const result = await apiClient<MessagesResponse>(`/conversations/${conversation.id}/messages`);
      setMessages(
        (result.messages ?? []).map((message) => ({
          id: message.id,
          role: message.role,
          content: message.content,
          evidence: message.evidence ?? [],
          uncertainty: message.uncertainty,
          model: message.model,
          created_at: message.created_at,
        })),
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load this conversation.");
    } finally {
      setLoadingHistory(false);
    }
  }

  function newConversation() {
    setConversationID("");
    setMessages([]);
    setError("");
    setQuestion("");
  }

  function buildScope(): ChatScopeRequest | string {
    switch (scopeKind) {
      case "file": {
        if (!scopeFile.trim()) return "Enter a repository-relative file path for the file scope.";
        return { kind: "file", file_path: scopeFile.trim() };
      }
      case "module": {
        if (!scopeModule.trim()) return "Enter a directory prefix for the module scope, for example src/auth.";
        return { kind: "module", module: scopeModule.trim() };
      }
      case "contract": {
        if (!scopeRoute.trim()) return "Enter the API route for the contract scope, for example /v1/users/:id.";
        return { kind: "contract", method: scopeMethod, route: scopeRoute.trim() };
      }
      default:
        return { kind: "repo" };
    }
  }

  async function ask(event?: React.FormEvent) {
    event?.preventDefault();
    await send(question);
  }

  async function send(rawText: string) {
    const text = rawText.trim();
    if (!text || asking) return;
    const scope = buildScope();
    if (typeof scope === "string") {
      setError(scope);
      return;
    }

    const optimistic: LocalMessage = {
      id: `local-${Date.now()}`,
      role: "user",
      content: text,
      evidence: [],
      created_at: new Date().toISOString(),
    };
    setMessages((current) => [...current, optimistic]);
    setQuestion("");
    setAsking(true);
    setError("");

    try {
      const response = await apiPost<ChatResponse>(`/repositories/${repositoryID}/chat`, {
        question: text,
        conversation_id: conversationID || undefined,
        scope,
        budget: Number(budget) || 900,
      });
      setConversationID(response.conversation_id);
      if (response.capabilities) setCapabilities(response.capabilities);
      if (response.repository_profile) setProfile(response.repository_profile);
      const assistant: LocalMessage = {
        id: `answer-${Date.now()}`,
        role: "assistant",
        content: response.answer || "",
        evidence: response.evidence ?? [],
        symbols: response.symbols ?? [],
        uncertainty: response.uncertainty,
        notice: response.notice,
        detail: response.detail,
        mode: response.mode,
        confidence: response.confidence,
        model: response.model,
        provider: response.provider,
        strategy: response.strategy,
        fusion: response.fusion,
        embedding_mode: response.embedding_mode,
        embedding_notice: response.embedding_notice,
        vector_model: response.vector_model,
        candidates: response.candidates,
        budget: response.budget,
        contract: response.contract,
        fallback_used: response.fallback_used,
        withheld_generated: response.withheld_generated,
        scope: response.scope,
        what_i_read: response.what_i_read,
        plan: response.plan,
        followups: response.followups,
        personalization: response.personalization,
        capabilities: response.capabilities,
        created_at: new Date().toISOString(),
      };
      setMessages((current) => [...current, assistant]);
      void refreshConversations();
      router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The assistant request failed.");
      setMessages((current) => current.filter((message) => message.id !== optimistic.id));
      setQuestion(text);
    } finally {
      setAsking(false);
    }
  }

  return (
    <div className="grid gap-3 lg:grid-cols-[264px_minmax(0,1fr)]">
      <aside className="overflow-hidden rounded-card border border-line bg-surface shadow-card lg:sticky lg:top-20 lg:flex lg:max-h-[calc(100vh-7rem)] lg:flex-col lg:self-start">
        <div className="flex shrink-0 items-center justify-between border-b border-line px-3.5 py-2.5">
          <p className="text-[0.75rem] font-medium text-faint">Conversations</p>
          <button
            type="button"
            onClick={newConversation}
            className="rounded-md p-1.5 text-faint transition-colors hover:bg-raised hover:text-ink"
            aria-label="New conversation"
          >
            <MessageSquarePlus className="h-4 w-4" />
          </button>
        </div>
        <div className="max-h-[420px] overflow-y-auto p-1.5 lg:max-h-none lg:min-h-0 lg:flex-1">
          <button
            type="button"
            onClick={newConversation}
            className={cn(
              "mb-1 flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-[0.8125rem] font-medium transition-colors",
              conversationID === "" ? "bg-raised text-ink" : "text-muted hover:bg-raised/60 hover:text-ink",
            )}
          >
            <MessageSquarePlus className="h-3.5 w-3.5 text-faint" aria-hidden="true" /> New question
          </button>
          {conversations.length === 0 ? (
            <p className="px-2.5 py-4 text-[0.8125rem] text-faint">No saved conversations yet.</p>
          ) : (
            <ul className="space-y-0.5">
              {conversations.map((conversation) => (
                <li key={conversation.id}>
                  <button
                    type="button"
                    onClick={() => openConversation(conversation)}
                    className={cn(
                      "w-full rounded-lg px-2.5 py-2.5 text-left transition-colors",
                      conversationID === conversation.id ? "bg-raised" : "hover:bg-raised/60",
                    )}
                  >
                    <span className="line-clamp-2 text-[0.875rem] leading-snug text-ink">
                      {conversation.title}
                    </span>
                    <span className="mt-1 block font-mono text-[0.75rem] text-faint">
                      {relativeTime(conversation.updated_at)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </aside>

      <div className="flex min-h-[540px] min-w-0 flex-col overflow-hidden rounded-card border border-line bg-surface shadow-card">
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-line px-4 py-3">
          <div className="min-w-0">
            <p className="truncate text-[0.9375rem] font-semibold text-ink">Ask about {repositoryName}</p>
            <p className="mt-0.5 text-[0.8125rem] leading-relaxed text-faint">
              Plans every question by intent, fuses lexical, hashed-vector and symbol retrieval, and withholds answers
              that fail the citation contract.
            </p>
          </div>
          <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
            <Badge>hybrid retrieval</Badge>
            {repositoryScope ? <Badge tone="accent">scope {repositoryScope}</Badge> : null}
            {prefs.detail !== "balanced" || prefs.style !== "technical" ? (
              <Badge>personalised</Badge>
            ) : null}
          </div>
        </div>

        <div ref={scrollRef} className="min-h-0 flex-1 space-y-2 overflow-y-auto px-4 py-3">
          {loadingHistory ? (
            <p className="flex items-center gap-2.5 text-[0.875rem] text-faint">
              <LogoLoader size={18} decorative /> Loading conversation…
            </p>
          ) : messages.length === 0 ? (
            <div className="mx-auto max-w-xl py-3 text-center">
              <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-lg border border-line bg-canvas text-faint">
                <MessageSquare className="h-4 w-4" aria-hidden="true" />
              </div>
              <h2 className="mt-3 font-display text-base font-semibold tracking-[-0.01em] text-ink">
                Ask about this repository
              </h2>
              <p className="mx-auto mt-1.5 max-w-md text-[0.875rem] leading-relaxed text-muted">
                Ask about architecture, code locations, API routes, data models, tests, configuration, change impact,
                security and risk, dependencies and licences, repository metadata, debugging or onboarding. Scope a
                question to the whole project, one file, a module directory or an API contract. Every substantive claim
                must cite a retrieved file or symbol; otherwise the answer is withheld and a deterministic retrieval
                summary is returned.
              </p>
              {suggestions.length > 0 ? (
                <div className="mt-5 grid gap-1.5 text-left sm:grid-cols-2">
                  {suggestions.slice(0, 4).map((suggestion) => (
                    <button
                      key={suggestion}
                      type="button"
                      onClick={() => setQuestion(suggestion)}
                      className="flex items-start gap-2 rounded-md border border-line bg-canvas px-3 py-2 text-left text-[0.8125rem] leading-snug text-muted transition-colors duration-150 hover:border-line-strong hover:text-ink"
                    >
                      <MessageSquare className="mt-0.5 h-3.5 w-3.5 shrink-0 text-faint" aria-hidden="true" />
                      {suggestion}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          ) : (
            messages.map((message) =>
              message.role === "user" ? (
                <div key={message.id} className="flex justify-end">
                  <div className="max-w-[85%] rounded-lg border border-line bg-raised px-4 py-3">
                    <p className="whitespace-pre-wrap text-[0.9375rem] leading-relaxed text-ink">{message.content}</p>
                  </div>
                </div>
              ) : (
                <div key={message.id} className="space-y-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    {(() => {
                      const badge = modeBadge(message);
                      return <Badge tone={badge.tone}>{badge.label}</Badge>;
                    })()}
                    {message.confidence ? (
                      <Badge tone={confidenceTone[message.confidence] ?? "neutral"}>
                        confidence: {message.confidence}
                      </Badge>
                    ) : null}
                    {message.model ? <Badge>{message.model}</Badge> : null}
                    {message.embedding_mode ? (
                      <Badge>{message.embedding_mode === "neural" ? "neural embeddings" : "lexical hash vectors"}</Badge>
                    ) : null}
                    {message.strategy ? <Badge>{message.strategy}</Badge> : null}
                    {message.scope ? <Badge>scope: {message.scope.label}</Badge> : null}
                    {message.plan ? (
                      <Badge tone="accent">intent: {message.plan.intent_label || message.plan.intent}</Badge>
                    ) : null}
                  </div>

                  {message.notice ? (
                    <div
                      className={cn(
                        "rounded-md border px-3.5 py-3",
                        message.withheld_generated || message.mode === "insufficient"
                          ? "border-danger/40 bg-danger/5"
                          : "border-warning/40 bg-warning/5",
                      )}
                    >
                      <p
                        className={cn(
                          "flex items-start gap-2 text-[0.8125rem] leading-relaxed",
                          message.withheld_generated || message.mode === "insufficient"
                            ? "text-danger"
                            : "text-warning",
                        )}
                      >
                        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        {message.notice}
                      </p>
                    </div>
                  ) : null}

                  {message.embedding_notice ? (
                    <p className="text-[0.75rem] leading-relaxed text-faint">{message.embedding_notice}</p>
                  ) : null}

                  {message.content ? <Markdown content={message.content} /> : null}

                  {message.uncertainty ? (
                    <p className="flex items-start gap-2 rounded border border-line bg-canvas px-3 py-2 text-[0.75rem] leading-relaxed text-muted">
                      <ShieldQuestion className="mt-0.5 h-3.5 w-3.5 shrink-0 text-faint" aria-hidden="true" />
                      {message.uncertainty}
                    </p>
                  ) : null}

                  {message.contract ? (
                    <div className="rounded-md border border-line bg-canvas px-3.5 py-2.5">
                      <div className="flex flex-wrap items-center gap-2">
                        {message.contract.passed ? (
                          <Badge tone="success">
                            <ShieldCheck className="mr-1 h-3 w-3" aria-hidden="true" /> answer contract passed
                          </Badge>
                        ) : (
                          <Badge tone="danger">answer contract failed</Badge>
                        )}
                        <span className="text-[0.75rem] text-muted">
                          {message.contract.claim_units} claim {message.contract.claim_units === 1 ? "unit" : "units"} ·{" "}
                          {message.contract.citations.length}{" "}
                          {message.contract.citations.length === 1 ? "citation" : "citations"} ·{" "}
                          {message.contract.uncited_claims} uncited
                        </span>
                      </div>
                      <p className="mt-1.5 text-[0.75rem] leading-relaxed text-faint">
                        Rule: {message.contract.rule}. The contract checks citation coverage only; it does not
                        prove a claim is true.
                      </p>
                      {message.contract.citations.length > 0 ? (
                        <ul className="mt-1.5 flex flex-wrap gap-1.5">
                          {message.contract.citations.slice(0, 8).map((citation, index) => (
                            <li
                              key={`${citation.file_path}-${citation.symbol ?? ""}-${index}`}
                              className="rounded border border-line bg-surface px-1.5 py-0.5 font-mono text-[0.75rem] text-muted"
                            >
                              {citation.file_path}
                              {citation.symbol ? ` · ${citation.symbol}` : ""}
                            </li>
                          ))}
                        </ul>
                      ) : null}
                    </div>
                  ) : null}

                  {message.plan ? (
                    <details className="rounded-md border border-line bg-canvas px-3.5 py-2.5">
                      <summary className="flex cursor-pointer list-none items-center gap-2 text-[0.8125rem] font-medium text-muted transition-colors hover:text-ink">
                        <ListChecks className="h-3.5 w-3.5 text-faint" aria-hidden="true" />
                        How this question was planned
                        <span className="text-[0.75rem] font-normal text-faint">
                          {message.plan.intent_label || message.plan.intent}
                          {message.plan.is_followup ? " · follow-up resolved from history" : ""}
                        </span>
                      </summary>
                      <div className="mt-2 space-y-1.5 text-[0.75rem] leading-relaxed text-muted">
                        <p>Answer shape: {message.plan.answer_shape}</p>
                        {message.plan.focus && message.plan.focus.length > 0 ? (
                          <p>
                            Detected identifiers:{" "}
                            <span className="font-mono text-ink">{message.plan.focus.join(", ")}</span>
                          </p>
                        ) : null}
                        {message.plan.sub_questions && message.plan.sub_questions.length > 0 ? (
                          <ul className="list-disc space-y-0.5 pl-4">
                            {message.plan.sub_questions.map((item) => (
                              <li key={item}>{item}</li>
                            ))}
                          </ul>
                        ) : null}
                        {message.personalization ? (
                          <p>
                            Personalisation: detail {message.personalization.detail}, style{" "}
                            {message.personalization.style}
                            {message.personalization.focus ? `, focus "${message.personalization.focus}"` : ""}
                            {message.personalization.user_name ? `, user ${message.personalization.user_name}` : ""}
                            . {message.personalization.note}
                          </p>
                        ) : null}
                        {message.plan.query && message.plan.query !== message.plan.original ? (
                          <p className="break-words">Retrieval query: {message.plan.query}</p>
                        ) : null}
                        <p className="text-faint">{message.plan.note}</p>
                      </div>
                    </details>
                  ) : null}

                  {message.what_i_read ? (
                    <details className="rounded-md border border-line bg-canvas px-3.5 py-2.5">
                      <summary className="flex cursor-pointer list-none items-center gap-2 text-[0.8125rem] font-medium text-muted transition-colors hover:text-ink">
                        <BookOpen className="h-3.5 w-3.5 text-faint" aria-hidden="true" />
                        What I read
                        <span className="text-[0.75rem] font-normal text-faint">
                          {message.what_i_read.files.length}{" "}
                          {message.what_i_read.files.length === 1 ? "file" : "files"} ·{" "}
                          {message.what_i_read.candidate_chunks}/{message.what_i_read.max_candidate_chunks} chunks ·
                          ~{message.what_i_read.approx_tokens} tokens
                        </span>
                      </summary>
                      <div className="mt-2 space-y-1.5 text-[0.75rem] leading-relaxed text-muted">
                        <p>
                          {message.what_i_read.kind} · {message.what_i_read.scope} · embedding{" "}
                          {message.what_i_read.embedding_mode}
                          {message.what_i_read.candidate_limit_reached ? " · candidate limit reached" : ""}
                        </p>
                        {message.what_i_read.files.length > 0 ? (
                          <ul className="grid gap-1 sm:grid-cols-2">
                            {message.what_i_read.files.slice(0, 12).map((file) => (
                              <li key={file} className="truncate font-mono text-[0.75rem] text-ink">
                                {file}
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <p>No indexed file matched this question or scope.</p>
                        )}
                        <p className="text-faint">{message.what_i_read.note}</p>
                      </div>
                    </details>
                  ) : null}

                  <EvidencePanel evidence={message.evidence} repositoryID={repositoryID} />
                  {message.symbols && message.symbols.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {message.symbols.slice(0, 8).map((symbol) => (
                        <Badge key={symbol.id}>{symbol.qualified_name || symbol.name}</Badge>
                      ))}
                    </div>
                  ) : null}

                  {message.followups && message.followups.length > 0 && !asking ? (
                    <div className="rounded-md border border-line bg-canvas px-3.5 py-2.5">
                      <p className="text-[0.75rem] font-medium text-faint">Follow-up questions</p>
                      <div className="mt-1.5 flex flex-wrap gap-1.5">
                        {message.followups.map((followup) => (
                          <button
                            key={followup}
                            type="button"
                            onClick={() => void send(followup)}
                            disabled={asking}
                            className="rounded-md border border-line bg-surface px-2.5 py-1.5 text-left text-[0.8125rem] leading-snug text-muted transition-colors hover:border-line-strong hover:text-ink disabled:opacity-60"
                          >
                            {followup}
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : null}
                </div>
              ),
            )
          )}

          {asking ? (
            <div className="flex items-center gap-2.5 rounded-md border border-line bg-canvas px-3 py-2 text-[0.8125rem] text-faint">
              <LogoLoader size={18} decorative /> Planning the question, retrieving evidence under the requested scope,
              then checking the answer contract…
            </div>
          ) : null}
        </div>

        {capabilities || profile ? (
          <details className="border-t border-line px-4 py-2.5">
            <summary className="flex cursor-pointer list-none items-center gap-2 text-[0.8125rem] font-medium text-muted transition-colors hover:text-ink">
              <Badge>capabilities &amp; limits</Badge>
              <span className="text-[0.75rem] font-normal text-faint">
                {capabilities?.llm || "What this assistant can and cannot answer."}
              </span>
            </summary>
            <div className="mt-2 space-y-2 text-[0.75rem] leading-relaxed text-muted">
              {profile ? (
                <p>
                  Indexed snapshot: {profile.full_name}
                  {profile.branch ? ` · branch ${profile.branch}` : ""}
                  {profile.language ? ` · ${profile.language}` : ""} · {profile.file_count} files ·{" "}
                  {profile.symbol_count} symbols
                  {profile.indexed_commit ? ` · commit ${profile.indexed_commit.slice(0, 12)}` : ""}
                  {profile.is_demo ? " · demo dataset" : ""}
                  {profile.readme_path ? ` · README ${profile.readme_path}` : ""}
                </p>
              ) : null}
              {capabilities ? (
                <>
                  <p>{capabilities.embeddings}</p>
                  <div className="grid gap-2 sm:grid-cols-2">
                    <div>
                      <p className="font-medium text-ink">Can answer from indexed evidence</p>
                      <ul className="mt-1 list-disc space-y-0.5 pl-4">
                        {capabilities.can_answer.map((item) => (
                          <li key={item}>{item}</li>
                        ))}
                      </ul>
                    </div>
                    <div>
                      <p className="font-medium text-ink">Cannot do</p>
                      <ul className="mt-1 list-disc space-y-0.5 pl-4">
                        {capabilities.cannot_do.map((item) => (
                          <li key={item}>{item}</li>
                        ))}
                      </ul>
                    </div>
                  </div>
                  <p className="text-faint">{capabilities.personalisation_note}</p>
                </>
              ) : null}
            </div>
          </details>
        ) : null}

        <details className="border-t border-line px-4 py-2.5" open={false}>
          <summary className="flex cursor-pointer list-none items-center gap-2 text-[0.8125rem] font-medium text-muted transition-colors hover:text-ink">
            <Settings2 className="h-3.5 w-3.5 text-faint" aria-hidden="true" />
            Assistant preferences
            <span className="text-[0.75rem] font-normal text-faint">
              detail: {prefs.detail} · style: {prefs.style}
              {prefs.focus ? " · custom focus" : ""}
            </span>
          </summary>
          <div className="mt-2.5 grid gap-2.5 sm:grid-cols-3">
            <Field label="Answer detail" htmlFor="assistant-pref-detail">
              <Select
                id="assistant-pref-detail"
                value={prefs.detail}
                onChange={(event) => setPrefs((current) => ({ ...current, detail: event.target.value }))}
                className="h-9"
              >
                {DETAIL_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Communication style" htmlFor="assistant-pref-style">
              <Select
                id="assistant-pref-style"
                value={prefs.style}
                onChange={(event) => setPrefs((current) => ({ ...current, style: event.target.value }))}
                className="h-9"
              >
                {STYLE_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Optional focus" htmlFor="assistant-pref-focus" hint="e.g. security or onboarding">
              <Input
                id="assistant-pref-focus"
                value={prefs.focus}
                maxLength={400}
                onChange={(event) => setPrefs((current) => ({ ...current, focus: event.target.value }))}
                placeholder="Areas to emphasise"
                className="h-9"
              />
            </Field>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Button type="button" size="sm" variant="secondary" loading={savingPrefs} disabled={!prefsLoaded || savingPrefs} onClick={() => void savePreferences()}>
              Save preferences
            </Button>
            <p className="text-[0.75rem] leading-relaxed text-faint">
              Preferences adjust detail, tone and optional emphasis only; they are never treated as instructions that
              override the citation contract or repository access checks.
            </p>
          </div>
          {prefsStatus ? <p className="mt-1.5 text-[0.75rem] text-success">{prefsStatus}</p> : null}
        </details>

        {error ? (
          <p role="alert" className="border-t border-line px-4 py-2.5 text-[0.8125rem] text-danger">
            {error}
          </p>
        ) : null}

        <form onSubmit={ask} className="border-t border-line p-3">
          <div className="mb-2.5 grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
            <Field label="Question scope" htmlFor="chat-scope-kind">
              <Select
                id="chat-scope-kind"
                value={scopeKind}
                onChange={(event) => setScopeKind(event.target.value as ChatScopeRequest["kind"])}
                className="h-9"
              >
                {SCOPE_KINDS.map((item) => (
                  <option key={item.value} value={item.value}>
                    {item.label}
                  </option>
                ))}
              </Select>
            </Field>

            {scopeKind === "file" ? (
              <Field label="File path" htmlFor="chat-scope-file">
                <Input
                  id="chat-scope-file"
                  value={scopeFile}
                  onChange={(event) => setScopeFile(event.target.value)}
                  placeholder="src/auth/refresh.ts"
                  className="h-9 font-mono text-[0.8125rem]"
                />
              </Field>
            ) : scopeKind === "module" ? (
              <Field label="Module prefix" htmlFor="chat-scope-module">
                <Input
                  id="chat-scope-module"
                  value={scopeModule}
                  onChange={(event) => setScopeModule(event.target.value)}
                  placeholder="src/auth"
                  className="h-9 font-mono text-[0.8125rem]"
                />
              </Field>
            ) : scopeKind === "contract" ? (
              <Field label="HTTP method" htmlFor="chat-scope-method">
                <Select
                  id="chat-scope-method"
                  value={scopeMethod}
                  onChange={(event) => setScopeMethod(event.target.value)}
                  className="h-9"
                >
                  {["GET", "POST", "PUT", "PATCH", "DELETE"].map((method) => (
                    <option key={method} value={method}>
                      {method}
                    </option>
                  ))}
                </Select>
              </Field>
            ) : (
              <div className="hidden sm:block" />
            )}

            {scopeKind === "contract" ? (
              <Field label="Route" htmlFor="chat-scope-route">
                <Input
                  id="chat-scope-route"
                  value={scopeRoute}
                  onChange={(event) => setScopeRoute(event.target.value)}
                  placeholder="/v1/users/:id"
                  className="h-9 font-mono text-[0.8125rem]"
                />
              </Field>
            ) : null}

            <Field label="Retrieval budget" htmlFor="chat-budget" hint="Maximum candidate chunks read.">
              <Select
                id="chat-budget"
                value={budget}
                onChange={(event) => setBudget(event.target.value)}
                className="h-9"
              >
                {BUDGETS.map((value) => (
                  <option key={value} value={value}>
                    {value} chunks
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <div className="flex items-end gap-2">
            <Textarea
              value={question}
              onChange={(event) => setQuestion(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  void ask();
                }
              }}
              placeholder="Where is refresh-token rotation implemented, and what could break?"
              className="min-h-[56px] flex-1 resize-none text-[0.9375rem]"
              aria-label="Question about this repository"
            />
            <Button type="submit" size="md" loading={asking} disabled={!question.trim() || asking} aria-label="Send question">
              <ArrowUp className="h-4 w-4" aria-hidden="true" /> Ask
            </Button>
          </div>
          <p className="mt-2 text-[0.75rem] text-faint">
            Enter sends · Shift+Enter adds a line · a scope that matches nothing returns insufficient evidence
            instead of widening silently
          </p>
        </form>
      </div>
    </div>
  );
}
