"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  Bell,
  BookOpen,
  Check,
  CheckCheck,
  FileCode2,
  GitBranch,
  Info,
  Loader2,
  MailOpen,
  RotateCcw,
  ShieldCheck,
  Users,
} from "lucide-react";

import { EmptyState } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/field";
import { Timestamp } from "@/components/ui/timestamp";
import { useToast } from "@/components/ui/toast";
import { apiClient, apiPost } from "@/lib/client-api";
import { cn, relativeTime } from "@/lib/format";
import type { Notification, NotificationsResponse } from "@/lib/types";

type Tone = "accent" | "success" | "warning" | "danger" | "neutral";

const kindMeta: Record<string, { icon: typeof Bell; label: string; tone: Tone }> = {
  index: { icon: GitBranch, label: "Index", tone: "accent" },
  health: { icon: Activity, label: "Health", tone: "warning" },
  impact: { icon: AlertTriangle, label: "Impact", tone: "warning" },
  document: { icon: BookOpen, label: "Document", tone: "accent" },
  contract: { icon: FileCode2, label: "Contract", tone: "neutral" },
  member: { icon: Users, label: "Membership", tone: "success" },
  security: { icon: ShieldCheck, label: "Security", tone: "danger" },
  success: { icon: Check, label: "Success", tone: "success" },
  error: { icon: AlertTriangle, label: "Error", tone: "danger" },
  warning: { icon: AlertTriangle, label: "Warning", tone: "warning" },
  info: { icon: Info, label: "Info", tone: "accent" },
};

function linkFor(notification: Notification): string | null {
  const link = notification.link?.trim();
  if (!link) return null;
  if (link.startsWith("/app/")) return link;
  if (link.startsWith("/repositories/")) return `/app${link}`;
  if (link.startsWith("/workspaces")) return "/app/workspaces";
  if (link.startsWith("/")) return `/app${link}`;
  return null;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * Group headers are rendered during server rendering and again during
 * hydration. Using the environment's default locale makes Node and the browser
 * disagree (for example "15 Nov 2026" versus "Nov 15, 2026"), which React
 * reports as a hydration failure. Compute the label from UTC parts with an
 * explicit month table so both renders produce identical text.
 */
function dayKey(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "Unknown";
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  const day = date.getUTCDate();
  const now = new Date();
  const start = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const target = Date.UTC(year, month, day);
  const diff = Math.round((start - target) / 86_400_000);
  if (diff === 0) return "Today";
  if (diff === 1) return "Yesterday";
  if (diff < 7) return `${diff} days ago`;
  return `${String(day).padStart(2, "0")} ${MONTHS[month]} ${year}`;
}

const POLL_MS = 30_000;

export function NotificationList({ initial, initialUnread }: { initial: Notification[]; initialUnread: number }) {
  const router = useRouter();
  const toast = useToast();
  const [notifications, setNotifications] = useState(initial);
  const [unread, setUnread] = useState(initialUnread);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [kind, setKind] = useState("all");
  const [status, setStatus] = useState<"all" | "unread">("all");
  const [polledAt, setPolledAt] = useState<Date | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const refresh = useCallback(
    async (silent = false) => {
      if (!silent) setRefreshing(true);
      try {
        const response = await apiClient<NotificationsResponse>("/notifications?limit=120");
        setNotifications(response.notifications ?? []);
        setUnread(response.unread ?? 0);
        setPolledAt(new Date());
        setError("");
      } catch (cause) {
        if (!silent) setError(cause instanceof Error ? cause.message : "Could not refresh notifications.");
      } finally {
        if (!silent) setRefreshing(false);
      }
    },
    [],
  );

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void refresh(true);
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [refresh]);

  async function setRead(notification: Notification, read: boolean) {
    if (busy) return;
    setBusy(notification.id);
    setError("");
    try {
      await apiPost("/notifications/read", { id: notification.id, read });
      setNotifications((current) =>
        current.map((entry) => (entry.id === notification.id ? { ...entry, read } : entry)),
      );
      setUnread((current) => Math.max(0, current + (read ? -1 : 1)));
      router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not update the notification.");
    } finally {
      setBusy(null);
    }
  }

  async function markAll() {
    if (busy) return;
    setBusy("all");
    setError("");
    try {
      await apiPost("/notifications/read", {});
      setNotifications((current) => current.map((entry) => ({ ...entry, read: true })));
      setUnread(0);
      toast.push({ tone: "success", title: "All notifications marked read" });
      router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not update notifications.");
    } finally {
      setBusy(null);
    }
  }

  const kinds = useMemo(
    () => [...new Set(notifications.map((entry) => entry.kind))].sort(),
    [notifications],
  );

  const visible = useMemo(
    () =>
      notifications.filter((entry) => {
        if (kind !== "all" && entry.kind !== kind) return false;
        if (status === "unread" && entry.read) return false;
        return true;
      }),
    [notifications, kind, status],
  );

  const grouped = useMemo(() => {
    const order: string[] = [];
    const groups = new Map<string, Notification[]>();
    for (const entry of visible) {
      const key = dayKey(entry.created_at);
      if (!groups.has(key)) {
        groups.set(key, []);
        order.push(key);
      }
      groups.get(key)!.push(entry);
    }
    return order.map((key) => ({ key, entries: groups.get(key)! }));
  }, [visible]);

  if (notifications.length === 0) {
    return (
      <div className="space-y-2">
        {error ? (
          <p role="alert" className="text-[0.8125rem] text-danger">
            {error}
          </p>
        ) : null}
        <div className="rounded-card border border-line bg-surface">
          <EmptyState
            icon={<Bell className="h-5 w-5" aria-hidden="true" />}
            title="No notifications yet"
            description="Indexing results and workspace membership changes are written here. Notification email delivery is not configured."
          />
        </div>
        <div className="flex items-center justify-between gap-2 rounded-card border border-line bg-surface px-3 py-2">
          <p className="text-[0.75rem] text-faint">
            {polledAt
              ? `Checking the server every 30 seconds while this tab is visible · checked ${relativeTime(polledAt.toISOString())}`
              : "Checking the server every 30 seconds while this tab is visible."}
          </p>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            loading={refreshing}
            onClick={() => void refresh()}
            aria-label="Refresh notifications"
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" /> Refresh
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-col gap-2 rounded-card border border-line bg-surface px-3 py-2.5 sm:flex-row sm:items-center">
        <div className="flex flex-1 flex-wrap items-center gap-x-3 gap-y-1 text-[0.75rem] text-faint">
          <span className="tabular text-muted">
            {notifications.length} loaded · {unread} unread
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-1.5 w-1.5 rounded-full bg-success" aria-hidden="true" />
            auto-refresh 30s
            {polledAt ? <span className="text-faint">· checked {relativeTime(polledAt.toISOString())}</span> : null}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Select
            value={kind}
            onChange={(event) => setKind(event.target.value)}
            aria-label="Filter by notification kind"
            className="h-8 w-36 text-[0.8125rem]"
          >
            <option value="all">All kinds</option>
            {kinds.map((value) => (
              <option key={value} value={value}>
                {kindMeta[value]?.label ?? value}
              </option>
            ))}
          </Select>
          <div className="flex overflow-hidden rounded-[6px] border border-line" role="group" aria-label="Read state">
            {(["all", "unread"] as const).map((value) => (
              <button
                key={value}
                type="button"
                onClick={() => setStatus(value)}
                aria-pressed={status === value}
                className={cn(
                  "px-2.5 py-1.5 text-[0.8125rem] capitalize transition-colors",
                  status === value ? "bg-raised text-ink" : "text-muted hover:text-ink",
                )}
              >
                {value}
              </button>
            ))}
          </div>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            loading={refreshing}
            onClick={() => void refresh()}
            aria-label="Refresh notifications"
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => void markAll()}
            disabled={unread === 0 || busy !== null}
          >
            {busy === "all" ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <CheckCheck className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            Mark all read
          </Button>
        </div>
      </div>

      {error ? (
        <p role="alert" className="text-[0.8125rem] text-danger">
          {error}
        </p>
      ) : null}

      {visible.length === 0 ? (
        <div className="rounded-card border border-line bg-surface">
          <EmptyState
            icon={<MailOpen className="h-5 w-5" aria-hidden="true" />}
            title="Nothing matches this filter"
            description="Switch the kind or read-state filter to see the rest of the loaded notifications."
          />
        </div>
      ) : (
        <div className="space-y-2">
          {grouped.map((group) => (
            <section key={group.key} aria-label={group.key}>
              <div className="flex items-center gap-2 px-1 pb-1">
                <h2 className="text-[0.75rem] font-medium uppercase tracking-[0.08em] text-faint">{group.key}</h2>
                <span className="h-px flex-1 bg-line" aria-hidden="true" />
                <span className="tabular font-mono text-[0.75rem] text-faint">{group.entries.length}</span>
              </div>
              <div className="overflow-hidden rounded-card border border-line bg-surface">
                <ul className="divide-y divide-line">
                  {group.entries.map((notification) => {
                    const meta = kindMeta[notification.kind] ?? { icon: Bell, label: notification.kind, tone: "neutral" as Tone };
                    const Icon = meta.icon;
                    const href = linkFor(notification);
                    return (
                      <li
                        key={notification.id}
                        className={cn(
                          "relative px-4 py-3 transition-colors duration-200 hover:bg-raised/30",
                          !notification.read && "bg-accent/[0.035]",
                        )}
                      >
                        {!notification.read ? (
                          <span className="absolute inset-y-0 left-0 w-0.5 bg-accent" aria-hidden="true" />
                        ) : null}
                        <div className="flex items-start gap-3">
                          <div
                            className={cn(
                              "mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-[6px] border transition-colors duration-200",
                              notification.read ? "border-line bg-canvas text-faint" : "border-accent/40 bg-accent/10 text-accent",
                            )}
                          >
                            <Icon className="h-4 w-4" aria-hidden="true" />
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <p
                                className={cn(
                                  "text-[0.875rem]",
                                  notification.read ? "font-medium text-muted" : "font-semibold text-ink",
                                )}
                              >
                                {notification.title}
                              </p>
                              <Badge tone={meta.tone}>{meta.label}</Badge>
                              {!notification.read ? <Badge tone="accent">unread</Badge> : null}
                              <Timestamp
                                iso={notification.created_at}
                                mode="relative"
                                className="text-[0.75rem] text-faint"
                              />
                            </div>
                            <p className="mt-1 text-[0.8125rem] leading-relaxed text-muted">{notification.body}</p>
                            <div className="mt-1.5 flex flex-wrap items-center gap-3">
                              {href ? (
                                <Link href={href} className="text-[0.8125rem] font-semibold text-accent hover:underline">
                                  Open
                                </Link>
                              ) : (
                                <span className="text-[0.75rem] text-faint">No destination recorded.</span>
                              )}
                              <button
                                type="button"
                                onClick={() => void setRead(notification, !notification.read)}
                                disabled={busy !== null}
                                className="inline-flex items-center gap-1.5 text-[0.75rem] text-faint transition-colors hover:text-ink disabled:opacity-50"
                              >
                                {busy === notification.id ? (
                                  <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                                ) : notification.read ? (
                                  <MailOpen className="h-3 w-3" aria-hidden="true" />
                                ) : (
                                  <Check className="h-3 w-3" aria-hidden="true" />
                                )}
                                {notification.read ? "Mark unread" : "Mark read"}
                              </button>
                              <Timestamp
                                iso={notification.created_at}
                                mode="absolute"
                                className="font-mono text-[0.75rem] text-faint"
                              />
                            </div>
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </div>
            </section>
          ))}
        </div>
      )}

      <p className="text-[0.75rem] leading-relaxed text-faint">
        Read state is recorded server-side and can be toggled in either direction. Filtering and grouping happen in
        this tab over the loaded page; the server applies your notification-kind preferences before sending rows.
      </p>
    </div>
  );
}
