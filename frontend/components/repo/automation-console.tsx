"use client";

import Link from "next/link";
import { useState } from "react";
import { Bell, Check, Copy, Mail, Webhook } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, InlineNotice } from "@/components/ui/card";
import { Field, Input } from "@/components/ui/field";
import { useConfirm } from "@/components/ui/confirm";
import { useToast } from "@/components/ui/toast";
import { apiDelete, apiPut } from "@/lib/client-api";
import { formatDateTime, relativeTime } from "@/lib/format";
import type {
  SubscriptionResponse,
  SubscriptionSaveResponse,
  WebhookCreateResponse,
  WebhookResponse,
} from "@/lib/types";

const KIND_LABELS: Record<string, string> = {
  success: "Completed indexing",
  error: "Failed jobs",
  warning: "Warnings and drift",
  info: "General notices",
};

export function AutomationConsole({
  repositoryID,
  provider,
  canManage,
  subscription,
  webhook,
}: {
  repositoryID: string;
  provider: string;
  canManage: boolean;
  subscription: SubscriptionResponse;
  webhook: WebhookResponse;
}) {
  const toast = useToast();
  const confirm = useConfirm();
  const [immediate, setImmediate] = useState(subscription.subscription.email_immediate);
  const [digest, setDigest] = useState(subscription.subscription.email_digest);
  const [kinds, setKinds] = useState<string[]>(
    subscription.subscription.kinds.length > 0
      ? subscription.subscription.kinds
      : ["success", "error", "warning"],
  );
  const [saveBusy, setSaveBusy] = useState(false);
  const [emailReady, setEmailReady] = useState<boolean | null>(subscription.email_ready ?? null);
  const [saved, setSaved] = useState(false);

  const [hook, setHook] = useState<WebhookResponse>(webhook);
  const [secret, setSecret] = useState("");
  const [hookBusy, setHookBusy] = useState<"" | "save" | "delete">("");
  const demo = provider === "demo";

  function toggleKind(kind: string) {
    setKinds((current) =>
      current.includes(kind) ? current.filter((item) => item !== kind) : [...current, kind],
    );
  }

  async function saveSubscription() {
    setSaveBusy(true);
    setSaved(false);
    try {
      const result = await apiPut<SubscriptionSaveResponse>(`/repositories/${repositoryID}/subscription`, {
        email_immediate: immediate,
        email_digest: digest,
        kinds,
      });
      setEmailReady(result.email_ready);
      setSaved(true);
      toast.push({ tone: "success", title: "Email preferences saved" });
    } catch (cause) {
      toast.push({
        tone: "danger",
        title: "Could not save preferences",
        description: cause instanceof Error ? cause.message : undefined,
      });
    } finally {
      setSaveBusy(false);
    }
  }

  async function unsubscribe() {
    setSaveBusy(true);
    try {
      await apiDelete(`/repositories/${repositoryID}/subscription`);
      setImmediate(false);
      setDigest(false);
      setSaved(false);
      toast.push({ tone: "neutral", title: "Unsubscribed from this repository" });
    } catch (cause) {
      toast.push({
        tone: "danger",
        title: "Could not unsubscribe",
        description: cause instanceof Error ? cause.message : undefined,
      });
    } finally {
      setSaveBusy(false);
    }
  }

  async function createWebhook() {
    if (hook.exists) {
      const approved = await confirm({
        title: "Rotate the signing secret?",
        description: "The old secret stops working immediately. Update the setting in your Git host or pushes will be rejected.",
        confirmLabel: "Rotate secret",
        tone: "danger",
      });
      if (!approved) return;
    }
    setHookBusy("save");
    try {
      const result = await apiPut<WebhookCreateResponse>(`/repositories/${repositoryID}/webhook`, {});
      setSecret(result.secret);
      setHook((current) => ({ ...current, exists: true, url: result.url }));
      toast.push({ tone: "success", title: hook.exists ? "Secret rotated" : "Webhook created" });
    } catch (cause) {
      toast.push({
        tone: "danger",
        title: "Could not configure the webhook",
        description: cause instanceof Error ? cause.message : undefined,
      });
    } finally {
      setHookBusy("");
    }
  }

  async function removeWebhook() {
    const approved = await confirm({
      title: "Remove this webhook?",
      description: "Pushes will no longer queue a re-index. The index stays as it is until you start one manually.",
      confirmLabel: "Remove webhook",
      tone: "danger",
    });
    if (!approved) return;
    setHookBusy("delete");
    try {
      await apiDelete(`/repositories/${repositoryID}/webhook`);
      setHook((current) => ({ ...current, exists: false }));
      setSecret("");
      toast.push({ tone: "neutral", title: "Webhook removed" });
    } catch (cause) {
      toast.push({
        tone: "danger",
        title: "Could not remove the webhook",
        description: cause instanceof Error ? cause.message : undefined,
      });
    } finally {
      setHookBusy("");
    }
  }

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast.push({ title: "Copied" });
    } catch {
      toast.push({ tone: "danger", title: "Copy failed", description: "Select the value and copy it manually." });
    }
  }

  return (
    <div className="grid gap-2 lg:grid-cols-2">
      <Card className="flex flex-col">
        <CardHeader
          title="Email for this repository"
          description="Choose what reaches your inbox. Immediate mail covers indexing runs; the digest collects unread notices of the kinds you keep. Quiet kinds are never mailed."
          icon={<Mail className="h-4 w-4" aria-hidden="true" />}
        />
        <div className="flex flex-1 flex-col gap-3 px-4 py-3">
          <label className="flex items-start gap-2.5 text-[0.875rem] text-ink">
            <input
              type="checkbox"
              checked={immediate}
              onChange={(event) => setImmediate(event.target.checked)}
              className="mt-0.5 h-4 w-4 accent-[var(--accent)]"
            />
            <span>
              Email me when an indexing run finishes
              <span className="block text-[0.8125rem] text-muted">
                One message per run, sent when it completes or fails.
              </span>
            </span>
          </label>
          <label className="flex items-start gap-2.5 text-[0.875rem] text-ink">
            <input
              type="checkbox"
              checked={digest}
              onChange={(event) => setDigest(event.target.checked)}
              className="mt-0.5 h-4 w-4 accent-[var(--accent)]"
            />
            <span>
              Include this repository in my digest
              <span className="block text-[0.8125rem] text-muted">
                At most one digest per account every 20 hours, never more often.
              </span>
            </span>
          </label>
          <fieldset className="border-t border-line/60 pt-3">
            <legend className="mb-2 text-[0.8125rem] font-medium text-ink">Notify me about</legend>
            <div className="grid gap-1.5 sm:grid-cols-2">
              {subscription.available_kinds.map((kind) => (
                <label key={kind} className="flex items-center gap-2 text-[0.8125rem] text-muted">
                  <input
                    type="checkbox"
                    checked={kinds.includes(kind)}
                    onChange={() => toggleKind(kind)}
                    className="h-3.5 w-3.5 accent-[var(--accent)]"
                  />
                  {KIND_LABELS[kind] ?? kind}
                </label>
              ))}
            </div>
          </fieldset>
          {emailReady === false ? (
            <InlineNotice tone="warning" title="Email is not configured">
              Your preferences are stored, but this instance has no SMTP relay, so nothing can be delivered yet.
            </InlineNotice>
          ) : null}
          <div className="mt-auto flex flex-wrap items-center gap-2 border-t border-line/60 pt-3">
            <Button type="button" size="sm" loading={saveBusy} onClick={() => void saveSubscription()}>
              {saved ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : <Bell className="h-3.5 w-3.5" aria-hidden="true" />}
              Save preferences
            </Button>
            <Button type="button" size="sm" variant="ghost" disabled={saveBusy} onClick={() => void unsubscribe()}>
              Unsubscribe
            </Button>
          </div>
        </div>
      </Card>

      <Card className="flex flex-col">
        <CardHeader
          title="Push webhook"
          description="A verified push queues a re-index for the pushed branch. Nothing from the payload is executed."
          icon={<Webhook className="h-4 w-4" aria-hidden="true" />}
        />
        <div className="flex flex-1 flex-col gap-3 px-4 py-3">
          <Field label="Payload URL" htmlFor="webhook-url">
            <div className="flex items-center gap-2">
              <Input id="webhook-url" readOnly value={hook.url} className="font-mono text-[0.75rem]" />
              <Button type="button" size="sm" variant="outline" onClick={() => void copy(hook.url)} aria-label="Copy payload URL">
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
            </div>
          </Field>
          <p className="text-[0.8125rem] leading-relaxed text-muted">
            {demo
              ? "This is a demo repository, so no Git host can deliver a push. Connect a real repository to use webhooks."
              : provider === "gitlab"
                ? "GitLab sends the secret in the X-Gitlab-Token header. Use the same value as the Secret token in the GitLab webhook form."
                : "The request must carry X-Hub-Signature-256: sha256=<HMAC of the raw body>. A generic sender may use X-LeKnowde-Signature-256."}
          </p>
          {!canManage ? (
            <InlineNotice tone="neutral">
              Only workspace owners and admins can create or rotate a webhook. You can read the configuration here.
            </InlineNotice>
          ) : null}
          {hook.exists ? (
            <div className="flex flex-wrap items-center gap-2 text-[0.8125rem] text-muted">
              <Badge tone={hook.webhook.last_delivery_status === "rejected" ? "danger" : "neutral"}>
                {hook.webhook.last_delivery_status || "no deliveries yet"}
              </Badge>
              {hook.webhook.last_delivery_at ? (
                <span title={formatDateTime(hook.webhook.last_delivery_at)}>
                  Last delivery {relativeTime(hook.webhook.last_delivery_at)}
                  {hook.webhook.last_delivery_note ? ` — ${hook.webhook.last_delivery_note}` : ""}
                </span>
              ) : (
                <span>Configure the URL and secret in your Git host to start receiving pushes.</span>
              )}
            </div>
          ) : (
            <p className="text-[0.8125rem] leading-relaxed text-muted">
              No webhook yet. Creating one generates a 32-byte secret, shown once.
            </p>
          )}
          {secret ? (
            <InlineNotice tone="warning" title="Signing secret (shown once)">
              <p className="break-all font-mono text-[0.75rem]">{secret}</p>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="mt-2"
                onClick={() => void copy(secret)}
              >
                <Copy className="h-3.5 w-3.5" aria-hidden="true" /> Copy secret
              </Button>
            </InlineNotice>
          ) : null}
          <div className="mt-auto flex flex-wrap items-center gap-2 border-t border-line/60 pt-3">
            <Button
              type="button"
              size="sm"
              variant={hook.exists ? "outline" : "primary"}
              loading={hookBusy === "save"}
              disabled={demo || !canManage || hookBusy === "delete"}
              onClick={() => void createWebhook()}
            >
              {hook.exists ? "Rotate secret" : "Create webhook"}
            </Button>
            {hook.exists ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={demo || !canManage || hookBusy !== ""}
                onClick={() => void removeWebhook()}
              >
                Remove
              </Button>
            ) : null}
          </div>
          <p className="text-[0.8125rem] leading-relaxed text-muted">
            Need to re-index without a push?{" "}
            <Link href={`/app/repositories/${repositoryID}`} className="text-accent hover:underline">
              Start one from the overview
            </Link>
            .
          </p>
        </div>
      </Card>
    </div>
  );
}
