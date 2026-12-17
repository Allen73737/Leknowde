"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  Download,
  FileDown,
  History,
  Play,
  Plus,
  Save,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  XCircle,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, EmptyState } from "@/components/ui/card";
import { Field, Input, Select, Textarea } from "@/components/ui/field";
import { useConfirm } from "@/components/ui/confirm";
import { useToast } from "@/components/ui/toast";
import { apiClient, apiDelete, apiPost } from "@/lib/client-api";
import { formatDateTime, relativeTime } from "@/lib/format";
import { buildGuardrailPdf } from "@/lib/guardrail-pdf";
import { useUnsavedChangesGuard } from "@/lib/use-unsaved-guard";
import type {
  CheckResult,
  ForbiddenDependency,
  PolicyConfig,
  PolicyRun,
  PolicyRunResponse,
  PolicyRunSummary,
  PolicyRunsResponse,
  RepositoryPolicy,
  RunPolicyResponse,
  SavePolicyResponse,
  Violation,
} from "@/lib/types";

const SEVERITIES = ["critical", "high", "medium", "low", "info"] as const;
type SeverityKey = (typeof SEVERITIES)[number];
type Tone = "success" | "warning" | "danger" | "neutral";
type Busy = "save" | "run" | "run-all" | "delete" | "pdf" | null;

const PRESETS: {
  id: string;
  label: string;
  name: string;
  description: string;
  form: Pick<FormState, "failOn" | "minHealth" | "maxCycles" | "minBusFactor" | "maxFanout" | "requireDoc" | "budgets">;
}[] = [
  {
    id: "baseline",
    label: "Baseline",
    name: "Baseline guardrail",
    description: "A health floor and high-severity gate for the default branch.",
    form: {
      failOn: "high",
      minHealth: "60",
      maxCycles: "-1",
      minBusFactor: "0",
      maxFanout: "0",
      requireDoc: false,
      budgets: { critical: "", high: "", medium: "", low: "", info: "" },
    },
  },
  {
    id: "strict",
    label: "Strict",
    name: "Strict architecture guardrail",
    description: "A high health floor, no import cycles and a small ownership floor.",
    form: {
      failOn: "medium",
      minHealth: "85",
      maxCycles: "0",
      minBusFactor: "2",
      maxFanout: "8",
      requireDoc: true,
      budgets: { critical: "0", high: "0", medium: "", low: "", info: "" },
    },
  },
  {
    id: "docs",
    label: "Docs current",
    name: "Documentation currency guardrail",
    description: "Requires generated documentation to match the indexed source.",
    form: {
      failOn: "high",
      minHealth: "70",
      maxCycles: "-1",
      minBusFactor: "0",
      maxFanout: "0",
      requireDoc: true,
      budgets: { critical: "", high: "", medium: "", low: "", info: "" },
    },
  },
];

interface FormState {
  name: string;
  description: string;
  failOn: string;
  minHealth: string;
  maxCycles: string;
  minBusFactor: string;
  maxFanout: string;
  requireDoc: boolean;
  budgets: Record<SeverityKey, string>;
  ignoreText: string;
  licenseAllowText: string;
  licenseDenyText: string;
  deps: ForbiddenDependency[];
}

function blankForm(): FormState {
  return {
    name: "Baseline guardrail",
    description:
      "A health floor, a cycle budget and explicit dependency directions for the default branch.",
    failOn: "high",
    minHealth: "60",
    maxCycles: "-1",
    minBusFactor: "0",
    maxFanout: "0",
    requireDoc: false,
    budgets: { critical: "", high: "", medium: "", low: "", info: "" },
    ignoreText: "",
    licenseAllowText: "",
    licenseDenyText: "",
    deps: [],
  };
}

function formFromPolicy(policy: RepositoryPolicy): FormState {
  const config = policy.config ?? ({} as PolicyConfig);
  return {
    name: policy.name,
    description: policy.description ?? "",
    failOn: config.fail_on ?? "high",
    minHealth: String(config.min_health ?? 0),
    maxCycles: String(config.max_cycles ?? -1),
    minBusFactor: String(config.min_bus_factor ?? 0),
    maxFanout: String(config.max_module_fanout ?? 0),
    requireDoc: Boolean(config.require_doc_current),
    budgets: {
      critical: String(config.max_findings?.critical ?? ""),
      high: String(config.max_findings?.high ?? ""),
      medium: String(config.max_findings?.medium ?? ""),
      low: String(config.max_findings?.low ?? ""),
      info: String(config.max_findings?.info ?? ""),
    },
    ignoreText: (config.ignore_paths ?? []).join("\n"),
    licenseAllowText: (config.license_allow ?? []).join("\n"),
    licenseDenyText: (config.license_deny ?? []).join("\n"),
    deps: (config.forbidden_dependencies ?? []).map((dep) => ({ ...dep })),
  };
}

function snapshot(form: FormState): string {
  return JSON.stringify(form);
}

function severityTone(severity: string): Tone {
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

function verdictTone(passed: boolean): Tone {
  return passed ? "success" : "danger";
}

function intField(
  value: string,
  label: string,
  min: number,
  max: number,
): { value: number; error?: string } {
  if (value.trim() === "") return { value: 0 };
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed)) {
    return { value: 0, error: `${label} must be a whole number.` };
  }
  if (parsed < min || parsed > max) {
    return { value: parsed, error: `${label} must be between ${min} and ${max}.` };
  }
  return { value: parsed };
}

function violationKey(violation: Violation): string {
  return [
    violation.rule,
    violation.code,
    violation.file ?? "",
    violation.line ?? 0,
    violation.message,
  ].join("|");
}

interface RunDelta {
  score: number;
  violations: number;
  added: number;
  resolved: number;
  previousAt: string;
}

function compareRuns(run: PolicyRun, previous: PolicyRun | null): RunDelta | null {
  if (!previous) return null;
  const currentKeys = new Set(run.result.violations.map(violationKey));
  const previousKeys = new Set(previous.result.violations.map(violationKey));
  return {
    score: run.result.health.score - previous.result.health.score,
    violations: run.result.violations.length - previous.result.violations.length,
    added: run.result.violations.filter((violation) => !previousKeys.has(violationKey(violation))).length,
    resolved: previous.result.violations.filter((violation) => !currentKeys.has(violationKey(violation))).length,
    previousAt: previous.created_at,
  };
}

function signed(value: number): string {
  if (value > 0) return `+${value}`;
  return String(value);
}

/** Keep shared guardrail state in the URL without a Next router round trip. */
function replaceParam(key: string, value: string | null) {
  if (typeof window === "undefined") return;
  const params = new URLSearchParams(window.location.search);
  if (value) params.set(key, value);
  else params.delete(key);
  const query = params.toString();
  window.history.replaceState(
    null,
    "",
    `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`,
  );
}

function configFromForm(form: FormState): { config?: PolicyConfig; error?: string } {
  if (!form.name.trim()) return { error: "Give the policy a name." };
  if (form.name.trim().length > 80) return { error: "Policy name is limited to 80 characters." };

  const minHealth = intField(form.minHealth, "Minimum health", 0, 100);
  if (minHealth.error) return { error: minHealth.error };
  const maxCycles = intField(form.maxCycles, "Maximum cycles", -1, 500);
  if (maxCycles.error) return { error: maxCycles.error };
  const minBusFactor = intField(form.minBusFactor, "Minimum bus factor", 0, 100);
  if (minBusFactor.error) return { error: minBusFactor.error };
  const maxFanout = intField(form.maxFanout, "Maximum module fan-out", 0, 1000);
  if (maxFanout.error) return { error: maxFanout.error };

  const budgets: Record<string, number> = {};
  for (const severity of SEVERITIES) {
    const raw = form.budgets[severity].trim();
    if (!raw) continue;
    const parsed = intField(raw, `${severity} finding budget`, 0, 100000);
    if (parsed.error) return { error: parsed.error };
    budgets[severity] = parsed.value;
  }

  const deps: ForbiddenDependency[] = [];
  for (const [index, dep] of form.deps.entries()) {
    const from = dep.from.trim();
    const to = dep.to.trim();
    if (!from && !to) continue;
    if (!from || !to) {
      return { error: `Forbidden dependency ${index + 1} needs both a from and a to pattern.` };
    }
    if (from.length > 200 || to.length > 200) {
      return { error: "Dependency patterns are limited to 200 characters." };
    }
    if (dep.reason.trim().length > 300) {
      return { error: "Dependency reasons are limited to 300 characters." };
    }
    deps.push({ from, to, reason: dep.reason.trim() });
  }

  const ignorePaths = form.ignoreText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (ignorePaths.length > 50) return { error: "At most 50 ignored paths can be declared." };

  const licenseAllow = form.licenseAllowText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const licenseDeny = form.licenseDenyText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (licenseAllow.length > 40 || licenseDeny.length > 40) {
    return { error: "At most 40 licence patterns can be declared in each list." };
  }
  if ([...licenseAllow, ...licenseDeny].some((pattern) => pattern.length > 100)) {
    return { error: "Licence patterns are limited to 100 characters." };
  }

  return {
    config: {
      fail_on: form.failOn,
      min_health: minHealth.value,
      max_cycles: maxCycles.value,
      max_findings: budgets,
      max_module_fanout: maxFanout.value,
      forbidden_dependencies: deps,
      require_doc_current: form.requireDoc,
      min_bus_factor: minBusFactor.value,
      ignore_paths: ignorePaths,
      license_allow: licenseAllow,
      license_deny: licenseDeny,
    },
  };
}

export function GuardrailConsole({
  repositoryID,
  repositoryName,
  branch,
  initialPolicies,
}: {
  repositoryID: string;
  repositoryName: string;
  branch: string;
  initialPolicies: RepositoryPolicy[];
}) {
  const toast = useToast();
  const confirm = useConfirm();
  const first = initialPolicies[0] ?? null;
  const [policies, setPolicies] = useState<RepositoryPolicy[]>(initialPolicies);
  const [selectedID, setSelectedID] = useState<string | null>(first?.id ?? null);
  const [form, setForm] = useState<FormState>(() => (first ? formFromPolicy(first) : blankForm()));
  const [savedSnapshot, setSavedSnapshot] = useState<string>(() =>
    first ? snapshot(formFromPolicy(first)) : "",
  );
  const [runs, setRuns] = useState<PolicyRunSummary[]>(first?.latest_run ? [first.latest_run] : []);
  const [run, setRun] = useState<PolicyRun | null>(null);
  const [previousRun, setPreviousRun] = useState<PolicyRun | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState("");
  const [historyLoading, setHistoryLoading] = useState(Boolean(first));
  const initialised = useRef(false);

  const dirty = useMemo(() => snapshot(form) !== savedSnapshot, [form, savedSnapshot]);
  const selected = policies.find((policy) => policy.id === selectedID) ?? null;

  useUnsavedChangesGuard(dirty, {
    title: "Leave with unsaved guardrail edits?",
    description:
      "The thresholds and rules in the editor have not been saved. Leaving now discards them.",
    confirmLabel: "Discard and leave",
  });

  /* A shared link can carry `?policy=` and `?run=`. The first load resolves
     both once, then the URL mirrors whichever policy and run are open. */
  useEffect(() => {
    if (initialised.current) return;
    initialised.current = true;
    const params = new URLSearchParams(window.location.search);
    const policyParam = params.get("policy");
    const chosen = policies.find((policy) => policy.id === policyParam) ?? policies[0] ?? null;
    if (chosen) void loadPolicy(chosen, { runID: params.get("run") });
    // This effect intentionally runs once for the initial server-provided list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    replaceParam("policy", selectedID);
  }, [selectedID]);

  useEffect(() => {
    if (historyLoading) return;
    replaceParam("run", run?.id ?? null);
  }, [run?.id, historyLoading]);

  function patch(next: Partial<FormState>) {
    setForm((current) => ({ ...current, ...next }));
    setError("");
  }

  function applyPreset(preset: (typeof PRESETS)[number]) {
    setForm((current) => ({
      ...current,
      ...preset.form,
      ...(selectedID ? {} : { name: preset.name, description: preset.description }),
    }));
    setError("");
  }

  async function loadPolicy(
    policy: RepositoryPolicy,
    options: { runID?: string | null } = {},
  ) {
    setHistoryLoading(true);
    setSelectedID(policy.id);
    const nextForm = formFromPolicy(policy);
    setForm(nextForm);
    setSavedSnapshot(snapshot(nextForm));
    setRun(null);
    setPreviousRun(null);
    setRuns(policy.latest_run ? [policy.latest_run] : []);
    setError("");
    try {
      const history = await apiClient<PolicyRunsResponse>(
        `/repositories/${repositoryID}/policies/${policy.id}/runs`,
      );
      const list = history.runs ?? [];
      setRuns(list);
      let index = 0;
      if (options.runID) {
        const found = list.findIndex((item) => item.id === options.runID);
        if (found >= 0) {
          index = found;
        } else {
          toast.push({
            tone: "neutral",
            title: "Run not found",
            description:
              "That shared run is not in this policy's stored history. Showing the newest run instead.",
          });
        }
      }
      const target = list[index];
      const previous = list[index + 1];
      const [targetRun, previousRunValue] = await Promise.all([
        target
          ? apiClient<PolicyRunResponse>(
              `/repositories/${repositoryID}/policies/${policy.id}/runs/${target.id}`,
            ).then((response) => response.run)
          : Promise.resolve(null),
        previous
          ? apiClient<PolicyRunResponse>(
              `/repositories/${repositoryID}/policies/${policy.id}/runs/${previous.id}`,
            ).then((response) => response.run)
          : Promise.resolve(null),
      ]);
      setRun(targetRun);
      setPreviousRun(previousRunValue);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load the run history.");
    } finally {
      setHistoryLoading(false);
    }
  }

  function startNew(force = false) {
    if (!force && dirty) {
      void confirm({
        title: "Discard unsaved guardrail edits?",
        description: "Starting a new policy clears the thresholds and rules in the editor. Saved policies are not touched.",
        confirmLabel: "Discard and start new",
        tone: "danger",
      }).then((approved) => {
        if (approved) startNew(true);
      });
      return;
    }
    setSelectedID(null);
    setForm(blankForm());
    setSavedSnapshot("");
    setRuns([]);
    setRun(null);
    setPreviousRun(null);
    setError("");
    setHistoryLoading(false);
  }

  async function switchPolicy(policy: RepositoryPolicy) {
    if (policy.id === selectedID) return;
    if (dirty) {
      const approved = await confirm({
        title: "Discard unsaved guardrail edits?",
        description: "Loading another policy replaces the thresholds and rules currently in the editor.",
        confirmLabel: "Discard and switch",
        tone: "danger",
      });
      if (!approved) return;
    }
    await loadPolicy(policy);
  }

  async function persist(): Promise<RepositoryPolicy | null> {
    const { config, error: configError } = configFromForm(form);
    if (!config) {
      setError(configError ?? "The policy is not valid.");
      return null;
    }
    setBusy("save");
    setError("");
    try {
      const response = await apiPost<SavePolicyResponse>(
        `/repositories/${repositoryID}/policies`,
        {
          id: selectedID ?? undefined,
          name: form.name.trim(),
          description: form.description.trim(),
          config,
        },
      );
      const saved = response.policy;
      setPolicies((current) => {
        const exists = current.some((policy) => policy.id === saved.id);
        if (!exists) return [saved, ...current];
        return current.map((policy) => (policy.id === saved.id ? saved : policy));
      });
      setSelectedID(saved.id);
      const nextForm = formFromPolicy(saved);
      setForm(nextForm);
      setSavedSnapshot(snapshot(nextForm));
      toast.push({
        tone: "success",
        title: "Guardrail saved",
        description: `${saved.name} is stored for this repository.`,
      });
      return saved;
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "Could not save the policy.";
      setError(message);
      toast.push({ tone: "danger", title: "Save failed", description: message });
      return null;
    } finally {
      setBusy(null);
    }
  }

  async function runNow() {
    let policyID = selectedID;
    if (!policyID || dirty) {
      const saved = await persist();
      if (!saved) return;
      policyID = saved.id;
    }
    setBusy("run");
    setError("");
    try {
      const response = await apiPost<RunPolicyResponse>(
        `/repositories/${repositoryID}/policies/${policyID}/run`,
        {},
      );
      const priorRun = run;
      setRun(response.run);
      setPreviousRun(priorRun);
      setRuns((current) => [
        response.run,
        ...current.filter((item) => item.id !== response.run.id),
      ]);
      setPolicies((current) =>
        current.map((policy) =>
          policy.id === response.run.policy_id
            ? {
                ...policy,
                latest_run: response.run,
                run_count: policy.run_count + 1,
              }
            : policy,
        ),
      );
      toast.push({
        tone: response.run.passed ? "success" : "danger",
        title: response.run.passed ? "Guardrail passed" : "Guardrail failed",
        description: response.run.passed
          ? "No violations for the indexed snapshot."
          : `${response.run.violations} violation${response.run.violations === 1 ? "" : "s"} for the indexed snapshot.`,
      });
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "Could not run the policy.";
      setError(message);
      toast.push({ tone: "danger", title: "Run failed", description: message });
    } finally {
      setBusy(null);
    }
  }

  async function runAll() {
    let targets = policies;
    if (!selectedID || dirty) {
      const saved = await persist();
      if (!saved) return;
      targets = [saved, ...policies.filter((policy) => policy.id !== saved.id)];
    }
    if (targets.length === 0) {
      toast.push({
        tone: "neutral",
        title: "Nothing to run",
        description: "Save a policy first.",
      });
      return;
    }
    setBusy("run-all");
    setError("");
    const focusID = selectedID ?? targets[0]?.id ?? null;
    let passed = 0;
    let failed = 0;
    let focused: PolicyRun | null = null;
    try {
      for (const policy of targets) {
        try {
          const response = await apiPost<RunPolicyResponse>(
            `/repositories/${repositoryID}/policies/${policy.id}/run`,
            {},
          );
          if (response.run.passed) passed += 1;
          else failed += 1;
          if (policy.id === focusID) focused = response.run;
          setPolicies((current) =>
            current.map((item) =>
              item.id === response.run.policy_id
                ? { ...item, latest_run: response.run, run_count: item.run_count + 1 }
                : item,
            ),
          );
        } catch {
          failed += 1;
        }
      }
      if (focused) {
        const latest: PolicyRun = focused;
        const priorRun = run;
        setRun(latest);
        setPreviousRun(priorRun);
        setRuns((current) => [latest, ...current.filter((item) => item.id !== latest.id)]);
      }
      toast.push({
        tone: failed > 0 ? "danger" : "success",
        title: "Guardrail sweep finished",
        description: `${passed} passed, ${failed} failed. Runs are stored for each policy.`,
      });
    } finally {
      setBusy(null);
    }
  }

  async function openRun(runID: string) {
    if (!selectedID) return;
    setBusy("run");
    setError("");
    try {
      const index = runs.findIndex((item) => item.id === runID);
      const previous = index >= 0 && index + 1 < runs.length ? runs[index + 1] : undefined;
      const [detail, previousDetail] = await Promise.all([
        apiClient<PolicyRunResponse>(
          `/repositories/${repositoryID}/policies/${selectedID}/runs/${runID}`,
        ),
        previous
          ? apiClient<PolicyRunResponse>(
              `/repositories/${repositoryID}/policies/${selectedID}/runs/${previous.id}`,
            )
          : Promise.resolve(null),
      ]);
      setRun(detail.run);
      setPreviousRun(previousDetail?.run ?? null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load this run.");
    } finally {
      setBusy(null);
    }
  }

  async function removePolicy() {
    if (!selectedID || !selected) return;
    const approved = await confirm({
      title: `Delete “${selected.name}”?`,
      description:
        "Its stored run history is removed too. Source files are not touched.",
      confirmLabel: "Delete guardrail",
      tone: "danger",
    });
    if (!approved) return;
    setBusy("delete");
    setError("");
    try {
      await apiDelete(`/repositories/${repositoryID}/policies/${selectedID}`);
      const remaining = policies.filter((policy) => policy.id !== selectedID);
      setPolicies(remaining);
      if (remaining[0]) {
        await loadPolicy(remaining[0]);
      } else {
        startNew(true);
      }
      toast.push({ tone: "success", title: "Guardrail deleted", description: selected.name });
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "Could not delete the policy.";
      setError(message);
      toast.push({ tone: "danger", title: "Delete failed", description: message });
    } finally {
      setBusy(null);
    }
  }

  function downloadPolicyJSON() {
    const { config, error: configError } = configFromForm(form);
    if (!config) {
      setError(configError ?? "The policy is not valid.");
      return;
    }
    const blob = new Blob([JSON.stringify(config, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${(form.name || "guardrail").toLowerCase().replace(/[^a-z0-9]+/g, "-")}.policy.json`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 4000);
    toast.push({
      tone: "neutral",
      title: "Policy file downloaded",
      description: "This is the document `leknowde check --policy` reads.",
    });
  }

  async function copyCICommand() {
    const command = `leknowde check --repo ${repositoryName} --branch ${branch} --policy guardrail.policy.json --format annotations`;
    try {
      await navigator.clipboard.writeText(command);
      toast.push({
        tone: "success",
        title: "CI command copied",
        description: "Download the policy file, then run this where the CLI has database access.",
      });
    } catch {
      toast.push({ tone: "danger", title: "Clipboard unavailable", description: command });
    }
  }

  async function exportPdf() {
    if (!run) return;
    setBusy("pdf");
    setError("");
    try {
      const bytes = await buildGuardrailPdf({
        policyName: selected?.name ?? form.name,
        policyDescription: selected?.description ?? form.description,
        repository: repositoryName,
        branch: run.branch,
        commit: run.commit_sha,
        result: run.result,
        runAt: run.created_at,
        generatedAt: new Date(),
      });
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const blob = new Blob([copy.buffer], { type: "application/pdf" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `leknowde-guardrail-${new Date().toISOString().slice(0, 10)}.pdf`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 4000);
      toast.push({ tone: "success", title: "PDF exported", description: "Rendered from the stored run." });
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "Could not build the PDF.";
      setError(message);
      toast.push({ tone: "danger", title: "PDF failed", description: message });
    } finally {
      setBusy(null);
    }
  }

  async function copyRunLink() {
    if (!run) return;
    const url = new URL(window.location.href);
    url.searchParams.set("policy", selectedID ?? run.policy_id);
    url.searchParams.set("run", run.id);
    try {
      await navigator.clipboard.writeText(url.toString());
      toast.push({
        tone: "success",
        title: "Run link copied",
        description: "Opening it restores this policy and run.",
      });
    } catch {
      toast.push({ tone: "danger", title: "Clipboard unavailable", description: url.toString() });
    }
  }

  return (
    <div className="space-y-3">
      <Card className="overflow-hidden">
        <div className="grid lg:grid-cols-[280px_minmax(0,1fr)]">
          {/* ---------------------------------------------------------- list */}
          <div className="border-b border-line lg:border-b-0 lg:border-r">
            <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
              <div>
                <p className="meta-label">Policies</p>
                <p className="mt-0.5 text-[0.75rem] text-faint">Stored with this repository</p>
              </div>
              <Button type="button" size="sm" variant="outline" onClick={() => startNew()}>
                <Plus className="h-3.5 w-3.5" aria-hidden="true" /> New
              </Button>
            </div>
            {policies.length === 0 ? (
              <div className="px-4 py-6">
                <p className="text-[0.875rem] leading-relaxed text-muted">
                  No guardrail yet. Start from the baseline, adjust the thresholds, and run it against
                  the indexed snapshot.
                </p>
                <p className="mt-2 text-[0.75rem] leading-relaxed text-faint">
                  Policies are deterministic checks. They do not execute repository code.
                </p>
              </div>
            ) : (
              <ul className="divide-y divide-line/70">
                {policies.map((policy) => {
                  const active = policy.id === selectedID;
                  const latest = policy.latest_run;
                  return (
                    <li key={policy.id}>
                      <button
                        type="button"
                        onClick={() => void switchPolicy(policy)}
                        className={`tap-target w-full px-4 py-3 text-left transition-colors ${
                          active ? "bg-raised/60" : "hover:bg-raised/40"
                        }`}
                      >
                        <span className="flex items-center justify-between gap-2">
                          <span
                            className={`min-w-0 truncate text-[0.875rem] font-medium ${
                              active ? "text-ink" : "text-muted"
                            }`}
                          >
                            {policy.name}
                          </span>
                          {latest ? (
                            <Badge tone={verdictTone(latest.passed)}>
                              {latest.passed ? "pass" : "fail"}
                            </Badge>
                          ) : (
                            <Badge>not run</Badge>
                          )}
                        </span>
                        <span className="mt-1 block truncate text-[0.75rem] text-faint">
                          {policy.description || "No description"}
                        </span>
                        <span className="mt-1 flex items-center gap-2 font-mono text-[0.75rem] text-faint">
                          <span>{policy.run_count} run{policy.run_count === 1 ? "" : "s"}</span>
                          {latest ? (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{relativeTime(latest.created_at)}</span>
                            </>
                          ) : null}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {/* -------------------------------------------------------- editor */}
          <div className="min-w-0">
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void persist();
              }}
            >
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-5 py-4">
                <div className="min-w-0 flex-1">
                  <p className="meta-label">{selectedID ? "Edit policy" : "New policy"}</p>
                  <Input
                    value={form.name}
                    onChange={(event) => patch({ name: event.target.value })}
                    aria-label="Policy name"
                    maxLength={80}
                    className="mt-2 max-w-xl font-display text-[1.05rem] font-semibold"
                  />
                  <Input
                    value={form.description}
                    onChange={(event) => patch({ description: event.target.value })}
                    aria-label="Policy description"
                    placeholder="What this gate protects, in one sentence."
                    maxLength={400}
                    className="mt-2 max-w-xl"
                  />
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  {dirty ? (
                    <Badge tone="warning">unsaved</Badge>
                  ) : (
                    <Badge tone="success">saved</Badge>
                  )}
                </div>
              </div>

              <div className="space-y-5 px-5 py-4">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="meta-label mr-1">Threshold presets</span>
                  {PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => applyPreset(preset)}
                      className="rounded-[4px] border border-line bg-shell px-2 py-1 text-[0.75rem] font-medium text-muted transition-colors hover:border-line-strong hover:text-ink"
                    >
                      {preset.label}
                    </button>
                  ))}
                  <span className="ml-auto hidden text-[0.75rem] text-faint sm:block">
                    Presets change thresholds only; dependency rules and ignored paths stay.
                  </span>
                </div>

                <section>
                  <h3 className="font-display text-[1rem] font-semibold tracking-[-0.01em] text-ink">
                    Gate
                  </h3>
                  <p className="mt-1 max-w-3xl text-[0.8125rem] leading-relaxed text-muted">
                    Thresholds are compared with the deterministic health report. A value of 0 (or -1
                    for cycles) disables that rule; “none” disables the finding severity gate.
                  </p>
                  <div className="mt-3 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                    <Field label="Fail on finding severity" htmlFor="fail-on">
                      <Select
                        id="fail-on"
                        value={form.failOn}
                        onChange={(event) => patch({ failOn: event.target.value })}
                      >
                        {["none", "info", "low", "medium", "high", "critical"].map((value) => (
                          <option key={value} value={value}>
                            {value}
                          </option>
                        ))}
                      </Select>
                    </Field>
                    <Field label="Minimum health score" htmlFor="min-health" hint="0 disables">
                      <Input
                        id="min-health"
                        type="number"
                        min={0}
                        max={100}
                        value={form.minHealth}
                        onChange={(event) => patch({ minHealth: event.target.value })}
                      />
                    </Field>
                    <Field label="Maximum cycle groups" htmlFor="max-cycles" hint="-1 disables">
                      <Input
                        id="max-cycles"
                        type="number"
                        min={-1}
                        max={500}
                        value={form.maxCycles}
                        onChange={(event) => patch({ maxCycles: event.target.value })}
                      />
                    </Field>
                    <Field label="Minimum bus factor" htmlFor="min-bus-factor" hint="0 disables">
                      <Input
                        id="min-bus-factor"
                        type="number"
                        min={0}
                        max={100}
                        value={form.minBusFactor}
                        onChange={(event) => patch({ minBusFactor: event.target.value })}
                      />
                    </Field>
                    <Field
                      label="Maximum module fan-out"
                      htmlFor="max-fanout"
                      hint="0 disables"
                    >
                      <Input
                        id="max-fanout"
                        type="number"
                        min={0}
                        max={1000}
                        value={form.maxFanout}
                        onChange={(event) => patch({ maxFanout: event.target.value })}
                      />
                    </Field>
                    <label className="flex cursor-pointer items-start gap-2.5 self-start rounded-[6px] border border-line bg-surface px-3 py-2.5 transition-colors hover:border-line-strong">
                      <input
                        type="checkbox"
                        checked={form.requireDoc}
                        onChange={(event) => patch({ requireDoc: event.target.checked })}
                        className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--accent)]"
                      />
                      <span>
                        <span className="block text-[0.8125rem] font-medium text-ink">
                          Require current documentation
                        </span>
                        <span className="mt-0.5 block text-[0.75rem] leading-snug text-faint">
                          Fails when generated docs are missing or older than the indexed source.
                        </span>
                      </span>
                    </label>
                  </div>
                </section>

                <section className="border-t border-line pt-4">
                  <h3 className="font-display text-[1rem] font-semibold tracking-[-0.01em] text-ink">
                    Finding budgets
                  </h3>
                  <p className="mt-1 max-w-3xl text-[0.8125rem] leading-relaxed text-muted">
                    Leave a field blank for no budget. Budgets count the health report’s findings by
                    severity.
                  </p>
                  <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-5">
                    {SEVERITIES.map((severity) => (
                      <Field key={severity} label={severity} htmlFor={`budget-${severity}`}>
                        <Input
                          id={`budget-${severity}`}
                          type="number"
                          min={0}
                          max={100000}
                          value={form.budgets[severity]}
                          onChange={(event) =>
                            patch({
                              budgets: { ...form.budgets, [severity]: event.target.value },
                            })
                          }
                          placeholder="none"
                        />
                      </Field>
                    ))}
                  </div>
                </section>

                <section className="border-t border-line pt-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="font-display text-[1rem] font-semibold tracking-[-0.01em] text-ink">
                        Forbidden dependencies
                      </h3>
                      <p className="mt-1 max-w-3xl text-[0.8125rem] leading-relaxed text-muted">
                        Module patterns support <code className="font-mono">*</code> and{" "}
                        <code className="font-mono">?</code>. A dependency from the first pattern to
                        the second is a violation.
                      </p>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        patch({
                          deps: [...form.deps, { from: "", to: "", reason: "" }],
                        })
                      }
                    >
                      <Plus className="h-3.5 w-3.5" aria-hidden="true" /> Add rule
                    </Button>
                  </div>
                  {form.deps.length === 0 ? (
                    <p className="mt-3 rounded-[6px] border border-dashed border-line px-3 py-4 text-[0.8125rem] text-faint">
                      No dependency directions are forbidden.
                    </p>
                  ) : (
                    <ul className="mt-3 space-y-2">
                      {form.deps.map((dep, index) => (
                        <li
                          key={index}
                          className="grid gap-2 rounded-[7px] border border-line bg-surface p-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.1fr)_auto]"
                        >
                          <Field label="From" htmlFor={`dep-from-${index}`}>
                            <Input
                              id={`dep-from-${index}`}
                              value={dep.from}
                              onChange={(event) => {
                                const deps = form.deps.map((item, itemIndex) =>
                                  itemIndex === index ? { ...item, from: event.target.value } : item,
                                );
                                patch({ deps });
                              }}
                              placeholder="src/api"
                              maxLength={200}
                            />
                          </Field>
                          <Field label="To" htmlFor={`dep-to-${index}`}>
                            <Input
                              id={`dep-to-${index}`}
                              value={dep.to}
                              onChange={(event) => {
                                const deps = form.deps.map((item, itemIndex) =>
                                  itemIndex === index ? { ...item, to: event.target.value } : item,
                                );
                                patch({ deps });
                              }}
                              placeholder="src/ui"
                              maxLength={200}
                            />
                          </Field>
                          <Field label="Reason" htmlFor={`dep-reason-${index}`}>
                            <Input
                              id={`dep-reason-${index}`}
                              value={dep.reason}
                              onChange={(event) => {
                                const deps = form.deps.map((item, itemIndex) =>
                                  itemIndex === index
                                    ? { ...item, reason: event.target.value }
                                    : item,
                                );
                                patch({ deps });
                              }}
                              placeholder="Keep the transport layer out of the UI."
                              maxLength={300}
                            />
                          </Field>
                          <div className="flex items-end">
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              aria-label={`Remove dependency rule ${index + 1}`}
                              onClick={() =>
                                patch({ deps: form.deps.filter((_, itemIndex) => itemIndex !== index) })
                              }
                            >
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            </Button>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>

                <section className="border-t border-line pt-4">
                  <Field
                    label="Ignored paths"
                    htmlFor="ignore-paths"
                    hint="One path or glob per line. Ignored files do not produce fail_on findings."
                  >
                    <Textarea
                      id="ignore-paths"
                      value={form.ignoreText}
                      onChange={(event) => patch({ ignoreText: event.target.value })}
                      placeholder={"vendor/**\ngenerated/**"}
                      className="min-h-[88px] font-mono text-[0.8125rem]"
                    />
                  </Field>
                </section>

                <section className="border-t border-line pt-4">
                  <div className="flex items-center gap-2">
                    <ShieldAlert className="h-4 w-4 text-faint" aria-hidden="true" />
                    <h3 className="font-display text-[1rem] font-semibold tracking-[-0.01em] text-ink">
                      Licence policy
                    </h3>
                  </div>
                  <p className="mt-1 max-w-3xl text-[0.8125rem] leading-relaxed text-muted">
                    Checked deterministically against licence declarations found in indexed lockfiles and
                    manifests. UNKNOWN means the manifest did not state a licence and is never guessed.
                    Patterns are case-insensitive and support a trailing * wildcard (for example GPL-*).
                  </p>
                  <div className="mt-3 grid gap-3 sm:grid-cols-2">
                    <Field
                      label="Denied licence patterns"
                      htmlFor="license-deny"
                      hint="One pattern per line. Any matching dependency produces a high-severity license_denied violation."
                    >
                      <Textarea
                        id="license-deny"
                        value={form.licenseDenyText}
                        onChange={(event) => patch({ licenseDenyText: event.target.value })}
                        placeholder={"GPL-*\nAGPL-*"}
                        className="min-h-[80px] font-mono text-[0.8125rem]"
                      />
                    </Field>
                    <Field
                      label="Allowed licence patterns"
                      htmlFor="license-allow"
                      hint="Optional allowlist. A licence not matching any pattern produces a license_not_allowed violation."
                    >
                      <Textarea
                        id="license-allow"
                        value={form.licenseAllowText}
                        onChange={(event) => patch({ licenseAllowText: event.target.value })}
                        placeholder={"MIT\nApache-2.0\nBSD-*"}
                        className="min-h-[80px] font-mono text-[0.8125rem]"
                      />
                    </Field>
                  </div>
                </section>

                {error ? (
                  <p role="alert" className="flex items-start gap-2 rounded-[6px] border border-danger/30 bg-danger/5 px-3 py-2 text-[0.8125rem] leading-relaxed text-danger">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    {error}
                  </p>
                ) : null}
              </div>

              <div className="flex flex-wrap items-center gap-2 border-t border-line px-5 py-3">
                <Button type="submit" size="sm" loading={busy === "save"}>
                  <Save className="h-3.5 w-3.5" aria-hidden="true" /> Save policy
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  loading={busy === "run"}
                  onClick={() => void runNow()}
                >
                  <Play className="h-3.5 w-3.5" aria-hidden="true" /> Run now
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  loading={busy === "run-all"}
                  onClick={() => void runAll()}
                  disabled={busy !== null && busy !== "run-all"}
                >
                  <Play className="h-3.5 w-3.5" aria-hidden="true" /> Run all
                </Button>
                <Button type="button" size="sm" variant="outline" onClick={downloadPolicyJSON}>
                  <Download className="h-3.5 w-3.5" aria-hidden="true" /> Policy JSON
                </Button>
                <Button type="button" size="sm" variant="outline" onClick={() => void copyCICommand()}>
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" /> CI command
                </Button>
                <span className="flex-1" />
                {selectedID ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="danger"
                    loading={busy === "delete"}
                    onClick={() => void removePolicy()}
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" /> Delete
                  </Button>
                ) : null}
              </div>
            </form>
          </div>
        </div>
      </Card>

      <div className="grid gap-3 xl:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
        <RunResult
          repositoryID={repositoryID}
          run={run}
          previous={previousRun}
          busy={busy === "pdf"}
          onExport={() => void exportPdf()}
          onRun={() => void runNow()}
          onCopyLink={() => void copyRunLink()}
        />
        <RunHistory
          runs={runs}
          selectedRunID={run?.id ?? null}
          busy={busy === "run"}
          onOpen={(runID) => void openRun(runID)}
        />
      </div>

      <RunComparison
        key={selectedID ?? "new-policy"}
        repositoryID={repositoryID}
        policyID={selectedID}
        runs={runs}
        loading={historyLoading}
      />
    </div>
  );
}

/* ------------------------------------------------------------------------- */
/* Result                                                                    */
/* ------------------------------------------------------------------------- */

function RunResult({
  repositoryID,
  run,
  previous,
  busy,
  onExport,
  onRun,
  onCopyLink,
}: {
  repositoryID: string;
  run: PolicyRun | null;
  previous: PolicyRun | null;
  busy: boolean;
  onExport: () => void;
  onRun: () => void;
  onCopyLink: () => void;
}) {
  if (!run) {
    return (
      <Card className="overflow-hidden">
        <CardHeader
          title="Run result"
          description="The latest evaluation for the selected policy."
          meta={<Badge>not run</Badge>}
        />
        <EmptyState
          icon={<ShieldAlert className="h-4 w-4" aria-hidden="true" />}
          title="No evaluation loaded"
          description="Run the policy against the indexed snapshot. The result records the branch and commit it evaluated, and is stored in the run history."
          action={
            <Button type="button" size="sm" onClick={onRun}>
              <Play className="h-3.5 w-3.5" aria-hidden="true" /> Run policy
            </Button>
          }
          className="py-10"
        />
      </Card>
    );
  }

  const result: CheckResult = run.result;
  const counts = result.counts ?? {};
  const delta = compareRuns(run, previous);
  const previousKeys = previous
    ? new Set(previous.result.violations.map(violationKey))
    : null;

  return (
    <Card className="overflow-hidden">
      <CardHeader
        title="Run result"
        description="Deterministic fitness evaluation of the indexed snapshot."
        icon={<ShieldCheck className="h-4 w-4" aria-hidden="true" />}
        meta={
          <Badge tone={verdictTone(run.passed)}>
            {run.passed ? "pass" : "fail"}
          </Badge>
        }
        action={
          <div className="flex flex-wrap items-center gap-1.5">
            <Button type="button" size="sm" variant="outline" onClick={onCopyLink}>
              <Copy className="h-3.5 w-3.5" aria-hidden="true" /> Copy link
            </Button>
            <a
              href={`/api/lk/repositories/${repositoryID}/policies/${run.policy_id}/runs/${run.id}/export?format=sarif`}
              className="press inline-flex h-8 items-center gap-1.5 rounded-[6px] border border-line bg-raised px-2.5 text-[0.8125rem] font-medium text-ink transition-colors duration-150 hover:border-line-strong"
              title="Download this stored run as SARIF 2.1.0"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" /> SARIF
            </a>
            <a
              href={`/api/lk/repositories/${repositoryID}/policies/${run.policy_id}/runs/${run.id}/export?format=json`}
              className="press inline-flex h-8 items-center gap-1.5 rounded-[6px] border border-line bg-raised px-2.5 text-[0.8125rem] font-medium text-ink transition-colors duration-150 hover:border-line-strong"
              title="Download this stored run as CI JSON"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" /> CI JSON
            </a>
            <Button type="button" size="sm" variant="outline" loading={busy} onClick={onExport}>
              <FileDown className="h-3.5 w-3.5" aria-hidden="true" /> Export PDF
            </Button>
          </div>
        }
      />

      <div className="grid grid-cols-2 divide-x divide-line border-b border-line sm:grid-cols-4">
        {[
          { label: "Health", value: `${result.health.score}/100`, hint: result.health.grade || "ungraded" },
          { label: "Findings", value: String(result.health.findings), hint: "all severities" },
          { label: "Violations", value: String(result.violations.length), hint: "policy rules" },
          {
            label: "Snapshot",
            value: run.commit_sha ? run.commit_sha.slice(0, 7) : "working",
            hint: run.branch,
          },
        ].map((item) => (
          <div key={item.label} className="px-4 py-3">
            <p className="text-[0.75rem] uppercase tracking-[0.1em] text-faint">{item.label}</p>
            <p className="tabular mt-1 font-display text-[1.05rem] font-semibold leading-none text-ink">
              {item.value}
            </p>
            <p className="mt-1 truncate font-mono text-[0.75rem] text-faint">{item.hint}</p>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          {SEVERITIES.map((severity) => (
            <span
              key={severity}
              className="inline-flex items-center gap-1.5 rounded-[4px] border border-line bg-shell px-2 py-1 font-mono text-[0.75rem] text-muted"
            >
              <span
                aria-hidden="true"
                className={`h-1.5 w-1.5 rounded-full ${
                  severity === "critical" || severity === "high"
                    ? "bg-danger"
                    : severity === "medium"
                      ? "bg-warning"
                      : "bg-faint"
                }`}
              />
              {severity} {counts[severity] ?? 0}
            </span>
          ))}
        </div>
        <span className="font-mono text-[0.75rem] text-faint">
          {formatDateTime(run.created_at)}
        </span>
      </div>

      <div className="border-b border-line bg-shell/40 px-4 py-2.5">
        {delta ? (
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[0.8125rem] leading-relaxed text-muted">
            <span className="font-medium text-ink">Compared with the previous run</span>
            <span className={delta.score < 0 ? "text-danger" : delta.score > 0 ? "text-success" : "text-faint"}>
              health {signed(delta.score)}
            </span>
            <span className={delta.added > 0 ? "text-danger" : "text-faint"}>
              {delta.added} new
            </span>
            <span className={delta.resolved > 0 ? "text-success" : "text-faint"}>
              {delta.resolved} resolved
            </span>
            <span className="text-faint">{relativeTime(delta.previousAt)}</span>
          </p>
        ) : (
          <p className="text-[0.8125rem] leading-relaxed text-faint">
            First stored run for this policy. Later runs show health and violation drift here.
          </p>
        )}
      </div>

      {result.violations.length === 0 ? (
        <div className="flex items-start gap-3 px-4 py-6">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden="true" />
          <div>
            <p className="text-[0.875rem] font-medium text-ink">Every configured rule passed.</p>
            <p className="mt-1 text-[0.8125rem] leading-relaxed text-muted">
              This is a statement about the indexed snapshot, not a guarantee about runtime
              behaviour.
            </p>
          </div>
        </div>
      ) : (
        <ul className="divide-y divide-line/70">
          {result.violations.map((violation, index) => (
            <ViolationRow
              key={`${violation.code}-${violation.file}-${violation.line}-${index}`}
              repositoryID={repositoryID}
              violation={violation}
              isNew={previousKeys ? !previousKeys.has(violationKey(violation)) : false}
            />
          ))}
        </ul>
      )}

      <div className="border-t border-line px-4 py-3">
        <p className="meta-label">Limitations</p>
        <ul className="mt-2 space-y-1.5">
          {(result.limitations ?? []).map((limitation) => (
            <li
              key={limitation}
              className="flex items-start gap-2 text-[0.75rem] leading-relaxed text-faint"
            >
              <span aria-hidden="true" className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-faint" />
              {limitation}
            </li>
          ))}
        </ul>
      </div>
    </Card>
  );
}

function ViolationRow({
  repositoryID,
  violation,
  isNew,
}: {
  repositoryID: string;
  violation: Violation;
  isNew: boolean;
}) {
  return (
    <li className="px-4 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={severityTone(violation.severity)}>{violation.severity}</Badge>
        {isNew ? <Badge tone="accent">new</Badge> : null}
        <span className="font-mono text-[0.75rem] text-faint">{violation.rule}</span>
        {violation.file ? (
          <Link
            href={`/app/repositories/${repositoryID}/explorer?path=${encodeURIComponent(violation.file)}`}
            className="min-w-0 truncate font-mono text-[0.75rem] text-accent transition-colors hover:text-ink"
          >
            {violation.file}
            {violation.line ? `:${violation.line}` : ""}
          </Link>
        ) : (
          <span className="text-[0.75rem] text-faint">repository-wide</span>
        )}
      </div>
      <p className="mt-1.5 text-[0.875rem] leading-relaxed text-muted">{violation.message}</p>
    </li>
  );
}

/* ------------------------------------------------------------------------- */
/* History                                                                   */
/* ------------------------------------------------------------------------- */

function RunHistory({
  runs,
  selectedRunID,
  busy,
  onOpen,
}: {
  runs: PolicyRunSummary[];
  selectedRunID: string | null;
  busy: boolean;
  onOpen: (runID: string) => void;
}) {
  return (
    <Card className="flex flex-col overflow-hidden">
      <CardHeader
        title="Run history"
        description="Newest first. Runs keep the commit they evaluated."
        icon={<History className="h-4 w-4" aria-hidden="true" />}
        meta={<Badge mono>{String(runs.length).padStart(2, "0")}</Badge>}
      />
      {runs.length === 0 ? (
        <div className="px-4 py-8 text-center">
          <p className="text-[0.8125rem] text-faint">No runs stored yet.</p>
          <p className="mt-1 text-[0.75rem] leading-relaxed text-faint">
            Running a policy writes one record here.
          </p>
        </div>
      ) : (
        <ul className="divide-y divide-line/70">
          {runs.map((item) => {
            const active = item.id === selectedRunID;
            return (
              <li key={item.id}>
                <button
                  type="button"
                  onClick={() => onOpen(item.id)}
                  disabled={busy}
                  className={`tap-target flex w-full items-center gap-3 px-4 py-2.5 text-left transition-colors ${
                    active ? "bg-raised/60" : "hover:bg-raised/40"
                  }`}
                >
                  {item.passed ? (
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-success" aria-hidden="true" />
                  ) : (
                    <XCircle className="h-3.5 w-3.5 shrink-0 text-danger" aria-hidden="true" />
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center justify-between gap-2">
                      <span className="truncate font-mono text-[0.75rem] text-muted">
                        {item.commit_sha ? item.commit_sha.slice(0, 7) : "working"}
                      </span>
                      <span className="shrink-0 text-[0.75rem] text-faint">
                        {relativeTime(item.created_at)}
                      </span>
                    </span>
                    <span className="mt-0.5 flex items-center justify-between gap-2 text-[0.75rem] text-faint">
                      <span>
                        score {item.health_score} · {item.violations} violation
                        {item.violations === 1 ? "" : "s"}
                      </span>
                      <span className="truncate font-mono">{item.branch}</span>
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <p className="mt-auto border-t border-line px-4 py-2.5 text-[0.75rem] leading-relaxed text-faint">
        The newest 50 runs are kept per policy. Deleting the policy removes its history.
      </p>
    </Card>
  );
}

/* ------------------------------------------------------------------------- */
/* Comparison                                                                */
/* ------------------------------------------------------------------------- */

function runOptionLabel(item: PolicyRunSummary): string {
  const commit = item.commit_sha ? item.commit_sha.slice(0, 7) : "working tree";
  return `${commit} · score ${item.health_score} · ${item.passed ? "pass" : "fail"} · ${relativeTime(item.created_at)}`;
}

function RunComparison({
  repositoryID,
  policyID,
  runs,
  loading,
}: {
  repositoryID: string;
  policyID: string | null;
  runs: PolicyRunSummary[];
  loading: boolean;
}) {
  const toast = useToast();
  const [baseID, setBaseID] = useState(runs[1]?.id ?? "");
  const [headID, setHeadID] = useState(runs[0]?.id ?? "");
  const [data, setData] = useState<{ base: PolicyRun; head: PolicyRun } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const urlApplied = useRef(false);

  /* Keep the selection valid as history loads or the policy changes. A shared
     ?base=&head= pair is adopted once if both runs belong to this policy. */
  useEffect(() => {
    if (runs.length === 0) {
      setBaseID("");
      setHeadID("");
      return;
    }
    let nextBase = runs.some((item) => item.id === baseID)
      ? baseID
      : (runs[1]?.id ?? "");
    let nextHead = runs.some((item) => item.id === headID) ? headID : (runs[0]?.id ?? "");
    if (!urlApplied.current && runs.length > 1) {
      urlApplied.current = true;
      const params = new URLSearchParams(window.location.search);
      const sharedBase = params.get("base");
      const sharedHead = params.get("head");
      if (sharedBase && runs.some((item) => item.id === sharedBase)) nextBase = sharedBase;
      if (sharedHead && runs.some((item) => item.id === sharedHead)) nextHead = sharedHead;
      replaceParam("base", nextBase || null);
      replaceParam("head", nextHead || null);
    }
    setBaseID(nextBase);
    setHeadID(nextHead);
  }, [runs, baseID, headID]);

  useEffect(() => {
    if (!policyID || !baseID || !headID || baseID === headID) {
      setData(null);
      setError("");
      setBusy(false);
      return;
    }
    let cancelled = false;
    setBusy(true);
    setError("");
    Promise.all([
      apiClient<PolicyRunResponse>(
        `/repositories/${repositoryID}/policies/${policyID}/runs/${baseID}`,
      ),
      apiClient<PolicyRunResponse>(
        `/repositories/${repositoryID}/policies/${policyID}/runs/${headID}`,
      ),
    ])
      .then(([base, head]) => {
        if (!cancelled) setData({ base: base.run, head: head.run });
      })
      .catch((cause) => {
        if (!cancelled) {
          setError(cause instanceof Error ? cause.message : "Could not load the two runs.");
        }
      })
      .finally(() => {
        if (!cancelled) setBusy(false);
      });
    return () => {
      cancelled = true;
    };
  }, [repositoryID, policyID, baseID, headID]);

  function choose(which: "base" | "head", value: string) {
    if (which === "base") {
      setBaseID(value);
      replaceParam("base", value || null);
    } else {
      setHeadID(value);
      replaceParam("head", value || null);
    }
  }

  async function copyCompareLink() {
    const url = new URL(window.location.href);
    if (policyID) url.searchParams.set("policy", policyID);
    url.searchParams.set("base", baseID);
    url.searchParams.set("head", headID);
    try {
      await navigator.clipboard.writeText(url.toString());
      toast.push({
        tone: "success",
        title: "Comparison link copied",
        description: "Opening it restores both runs.",
      });
    } catch {
      toast.push({ tone: "danger", title: "Clipboard unavailable", description: url.toString() });
    }
  }

  if (runs.length < 2) {
    return (
      <Card className="overflow-hidden">
        <CardHeader
          title="Compare runs"
          description="Any two stored runs for this policy, newest or oldest."
          icon={<History className="h-4 w-4" aria-hidden="true" />}
          meta={<Badge>{loading ? "loading" : `${runs.length} stored`}</Badge>}
        />
        {loading ? (
          <p className="px-4 py-8 text-center text-[0.8125rem] text-faint">
            Loading stored run history…
          </p>
        ) : (
          <EmptyState
            icon={<ShieldAlert className="h-4 w-4" aria-hidden="true" />}
            title="Two runs are needed to compare"
            description="Run the policy again or open a policy with stored history. Comparison is computed from the deterministic outputs, not from a model."
            className="py-10"
          />
        )}
      </Card>
    );
  }

  const delta = data ? compareRuns(data.head, data.base) : null;
  const baseKeys = data ? new Set(data.base.result.violations.map(violationKey)) : null;
  const headKeys = data ? new Set(data.head.result.violations.map(violationKey)) : null;
  const added = data && baseKeys ? data.head.result.violations.filter((v) => !baseKeys.has(violationKey(v))) : [];
  const resolved = data && headKeys ? data.base.result.violations.filter((v) => !headKeys.has(violationKey(v))) : [];

  return (
    <Card className="overflow-hidden">
      <CardHeader
        title="Compare runs"
        description="Pick any two stored runs. The head is the newer point of view; deltas are deterministic."
        icon={<History className="h-4 w-4" aria-hidden="true" />}
        meta={<Badge>{runs.length} stored</Badge>}
        action={
          <Button type="button" size="sm" variant="outline" onClick={() => void copyCompareLink()}>
            <Copy className="h-3.5 w-3.5" aria-hidden="true" /> Copy comparison link
          </Button>
        }
      />

      <div className="grid gap-3 border-b border-line px-4 py-3 sm:grid-cols-2">
        <Field label="Base run" htmlFor="compare-base" hint="The reference point.">
          <Select
            id="compare-base"
            value={baseID || runs[1]?.id || ""}
            onChange={(event) => choose("base", event.target.value)}
          >
            {runs.map((item) => (
              <option key={item.id} value={item.id}>
                {runOptionLabel(item)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Head run" htmlFor="compare-head" hint="The run compared against the base.">
          <Select
            id="compare-head"
            value={headID}
            onChange={(event) => choose("head", event.target.value)}
          >
            {runs.map((item) => (
              <option key={item.id} value={item.id}>
                {runOptionLabel(item)}
              </option>
            ))}
          </Select>
        </Field>
      </div>

      {baseID === headID ? (
        <p className="border-b border-line px-4 py-3 text-[0.8125rem] leading-relaxed text-muted">
          Choose two different runs to see what changed.
        </p>
      ) : null}

      {error ? (
        <p role="alert" className="border-b border-line px-4 py-3 text-[0.8125rem] text-danger">
          {error}
        </p>
      ) : null}

      {busy ? (
        <p className="border-b border-line px-4 py-3 text-[0.8125rem] text-faint">
          Loading both runs…
        </p>
      ) : null}

      {data && delta ? (
        <>
          <div className="grid grid-cols-2 divide-x divide-line border-b border-line sm:grid-cols-4">
            {[
              {
                label: "Health",
                value: signed(delta.score),
                hint: `${data.base.result.health.score} → ${data.head.result.health.score}`,
                tone: delta.score < 0 ? "text-danger" : delta.score > 0 ? "text-success" : "text-ink",
              },
              {
                label: "Violations",
                value: signed(delta.violations),
                hint: `${data.base.result.violations.length} → ${data.head.result.violations.length}`,
                tone:
                  delta.violations > 0
                    ? "text-danger"
                    : delta.violations < 0
                      ? "text-success"
                      : "text-ink",
              },
              {
                label: "New in head",
                value: String(added.length),
                hint: "not present in base",
                tone: added.length > 0 ? "text-danger" : "text-ink",
              },
              {
                label: "Resolved",
                value: String(resolved.length),
                hint: "not present in head",
                tone: resolved.length > 0 ? "text-success" : "text-ink",
              },
            ].map((item) => (
              <div key={item.label} className="px-4 py-3">
                <p className="text-[0.75rem] uppercase tracking-[0.1em] text-faint">{item.label}</p>
                <p className={`tabular mt-1 font-display text-[1.05rem] font-semibold leading-none ${item.tone}`}>
                  {item.value}
                </p>
                <p className="mt-1 truncate font-mono text-[0.75rem] text-faint">{item.hint}</p>
              </div>
            ))}
          </div>

          <div className="grid gap-0 divide-y divide-line lg:grid-cols-2 lg:divide-x lg:divide-y-0">
            <CompareList
              title="New in head"
              description="Rules that fail in the head run but passed in the base."
              items={added}
              repositoryID={repositoryID}
              empty="No new violations."
              markNew
            />
            <CompareList
              title="Resolved"
              description="Rules that failed in the base run but pass in the head."
              items={resolved}
              repositoryID={repositoryID}
              empty="No resolved violations."
            />
          </div>

          <p className="border-t border-line px-4 py-2.5 font-mono text-[0.75rem] text-faint">
            base {data.base.commit_sha ? data.base.commit_sha.slice(0, 7) : "working"} ·{" "}
            {formatDateTime(data.base.created_at)} → head{" "}
            {data.head.commit_sha ? data.head.commit_sha.slice(0, 7) : "working"} ·{" "}
            {formatDateTime(data.head.created_at)}
          </p>
        </>
      ) : null}
    </Card>
  );
}

function CompareList({
  title,
  description,
  items,
  repositoryID,
  empty,
  markNew = false,
}: {
  title: string;
  description: string;
  items: Violation[];
  repositoryID: string;
  empty: string;
  markNew?: boolean;
}) {
  const shown = items.slice(0, 12);
  return (
    <section className="min-w-0">
      <div className="px-4 pb-2 pt-3">
        <p className="flex items-baseline gap-2">
          <span className="text-[0.875rem] font-medium text-ink">{title}</span>
          <Badge mono>{items.length}</Badge>
        </p>
        <p className="mt-0.5 text-[0.75rem] leading-relaxed text-faint">{description}</p>
      </div>
      {items.length === 0 ? (
        <p className="px-4 pb-4 text-[0.8125rem] text-faint">{empty}</p>
      ) : (
        <ul className="divide-y divide-line/70 border-t border-line">
          {shown.map((violation, index) => (
            <ViolationRow
              key={`${violationKey(violation)}-${index}`}
              repositoryID={repositoryID}
              violation={violation}
              isNew={markNew}
            />
          ))}
        </ul>
      )}
      {items.length > shown.length ? (
        <p className="border-t border-line px-4 py-2 text-[0.75rem] text-faint">
          Showing {shown.length} of {items.length}. The exported run keeps every violation.
        </p>
      ) : null}
    </section>
  );
}
