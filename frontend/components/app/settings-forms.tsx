"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import {
  AlertTriangle,
  Bell,
  Check,
  Copy,
  Download,
  KeyRound,
  Loader2,
  Mail,
  MonitorSmartphone,
  Save,
  Settings2,
  ShieldCheck,
  Trash2,
  UserRound,
} from "lucide-react";

import { Avatar } from "@/components/app/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, InlineNotice } from "@/components/ui/card";
import { Field, Input, Select } from "@/components/ui/field";
import { useToast } from "@/components/ui/toast";
import { apiClient, apiPatch, apiPost } from "@/lib/client-api";
import { formatDateTime, relativeTime } from "@/lib/format";
import type { MeResponse, SessionsResponse, TOTPStatusResponse, Workspace } from "@/lib/types";

type Feedback = { tone: "success" | "danger" | "neutral"; message: string } | null;

// These are the outcome tones the server actually writes to the notifications
// table, so every option corresponds to rows that can really arrive.
const NOTIFICATION_KINDS: { id: string; label: string; description: string }[] = [
  { id: "success", label: "Success", description: "Completed indexing runs and other finished jobs." },
  { id: "error", label: "Errors", description: "Failed jobs and failures that need attention." },
  { id: "warning", label: "Warnings", description: "Degraded health, drift and other non-fatal warnings." },
  { id: "info", label: "Information", description: "Workspace membership changes and general notices." },
];

export function SettingsForms({ me, workspaces }: { me: MeResponse; workspaces: Workspace[] }) {
  const router = useRouter();
  const toast = useToast();

  const [name, setName] = useState(me.user.name);
  const [avatarURL, setAvatarURL] = useState(me.user.avatar_url ?? "");
  const [profileBusy, setProfileBusy] = useState(false);
  const [profileFeedback, setProfileFeedback] = useState<Feedback>(null);

  const [theme, setTheme] = useState<string>(me.preferences.theme || "dark");
  const [density, setDensity] = useState<string>(me.preferences.density || "compact");
  const [defaultWorkspace, setDefaultWorkspace] = useState(me.preferences.default_workspace_id || "");
  const [kinds, setKinds] = useState<string[]>(
    me.preferences.notification_kinds?.length
      ? me.preferences.notification_kinds
      : NOTIFICATION_KINDS.map((kind) => kind.id),
  );
  const [prefBusy, setPrefBusy] = useState(false);
  const [prefFeedback, setPrefFeedback] = useState<Feedback>(null);

  const [resetBusy, setResetBusy] = useState(false);
  const [resetFeedback, setResetFeedback] = useState<Feedback>(null);
  const [devToken, setDevToken] = useState("");

  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmNewPassword, setConfirmNewPassword] = useState("");
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [passwordFeedback, setPasswordFeedback] = useState<Feedback>(null);

  const [sessions, setSessions] = useState<SessionsResponse | null>(null);
  const [sessionBusy, setSessionBusy] = useState<string | null>(null);
  const [sessionError, setSessionError] = useState("");

  const [exportBusy, setExportBusy] = useState(false);
  const [exportFeedback, setExportFeedback] = useState<Feedback>(null);

  const [totp, setTotp] = useState<TOTPStatusResponse | null>(null);
  const [totpSecret, setTotpSecret] = useState("");
  const [totpURL, setTotpURL] = useState("");
  const [totpCode, setTotpCode] = useState("");
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [totpBusy, setTotpBusy] = useState(false);
  const [totpError, setTotpError] = useState("");
  const [disablePassword, setDisablePassword] = useState("");
  const [disableCode, setDisableCode] = useState("");

  const [confirmText, setConfirmText] = useState("");
  const [password, setPassword] = useState("");
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteFeedback, setDeleteFeedback] = useState<Feedback>(null);

  const org = "name" in me.organization ? me.organization.name : "No organization";

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [sessionResponse, totpResponse] = await Promise.all([
          apiClient<SessionsResponse>("/users/me/sessions"),
          apiClient<TOTPStatusResponse>("/auth/totp"),
        ]);
        if (!cancelled) {
          setSessions(sessionResponse);
          setTotp(totpResponse);
        }
      } catch (cause) {
        if (!cancelled) setSessionError(cause instanceof Error ? cause.message : "Could not load account security.");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function saveProfile(event: React.FormEvent) {
    event.preventDefault();
    setProfileBusy(true);
    setProfileFeedback(null);
    try {
      await apiPatch("/users/me", { name: name.trim(), avatar_url: avatarURL.trim() });
      setProfileFeedback({ tone: "success", message: "Profile saved." });
      toast.push({ tone: "success", title: "Profile saved", description: name.trim() });
      router.refresh();
    } catch (cause) {
      setProfileFeedback({
        tone: "danger",
        message: cause instanceof Error ? cause.message : "Could not save the profile.",
      });
    } finally {
      setProfileBusy(false);
    }
  }

  async function savePreferences(event: React.FormEvent) {
    event.preventDefault();
    setPrefBusy(true);
    setPrefFeedback(null);
    try {
      await apiClient("/users/me/preferences", {
        method: "PUT",
        body: JSON.stringify({
          theme,
          density,
          default_workspace_id: defaultWorkspace,
          notification_kinds: kinds,
        }),
      });
      if (theme === "light" || theme === "dark") {
        document.documentElement.setAttribute("data-theme", theme);
        window.localStorage.setItem("lk-theme", theme);
      } else {
        const resolved = window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
        document.documentElement.setAttribute("data-theme", resolved);
        window.localStorage.removeItem("lk-theme");
      }
      document.documentElement.setAttribute("data-density", density);
      window.localStorage.setItem("lk-density", density);
      setPrefFeedback({ tone: "success", message: "Preferences saved to your account." });
      toast.push({
        tone: "success",
        title: "Preferences saved",
        description: "Theme, density, workspace and notification kinds are stored on your account.",
      });
      router.refresh();
    } catch (cause) {
      setPrefFeedback({
        tone: "danger",
        message: cause instanceof Error ? cause.message : "Could not save preferences.",
      });
    } finally {
      setPrefBusy(false);
    }
  }

  function toggleKind(id: string) {
    setKinds((current) =>
      current.includes(id) ? current.filter((value) => value !== id) : [...current, id],
    );
  }

  async function changePassword(event: React.FormEvent) {
    event.preventDefault();
    setPasswordFeedback(null);
    if (newPassword !== confirmNewPassword) {
      setPasswordFeedback({ tone: "danger", message: "The new passwords do not match." });
      return;
    }
    setPasswordBusy(true);
    try {
      await apiClient("/users/me/password", {
        method: "POST",
        body: JSON.stringify({ current_password: currentPassword, new_password: newPassword }),
      });
      setPasswordFeedback({ tone: "success", message: "Password changed. Other devices were signed out." });
      setCurrentPassword("");
      setNewPassword("");
      setConfirmNewPassword("");
      const refreshed = await apiClient<SessionsResponse>("/users/me/sessions").catch(() => null);
      if (refreshed) setSessions(refreshed);
      toast.push({ tone: "success", title: "Password updated", description: "Other sessions were signed out." });
    } catch (cause) {
      setPasswordFeedback({
        tone: "danger",
        message: cause instanceof Error ? cause.message : "Could not change the password.",
      });
    } finally {
      setPasswordBusy(false);
    }
  }

  async function sendReset() {
    setResetBusy(true);
    setResetFeedback(null);
    setDevToken("");
    try {
      const response = await fetch("/api/auth/forgot", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: me.user.email }),
      });
      const payload = (await response.json().catch(() => ({}))) as {
        message?: string;
        dev_reset_token?: string;
        error?: string;
      };
      if (!response.ok) throw new Error(payload.message ?? payload.error ?? "Could not start a password reset.");
      setDevToken(payload.dev_reset_token ?? "");
      setResetFeedback({
        tone: "success",
        message:
          payload.message ??
          "If an account exists for that address, a reset link has been sent.",
      });
    } catch (cause) {
      setResetFeedback({
        tone: "danger",
        message: cause instanceof Error ? cause.message : "Could not start a password reset.",
      });
    } finally {
      setResetBusy(false);
    }
  }

  async function revokeSession(id: string) {
    setSessionBusy(id || "others");
    setSessionError("");
    try {
      await apiPost("/users/me/sessions/revoke", { id });
      const next = await apiClient<SessionsResponse>("/users/me/sessions");
      setSessions(next);
      toast.push({ tone: "success", title: id ? "Session revoked" : "Other sessions revoked" });
    } catch (cause) {
      setSessionError(cause instanceof Error ? cause.message : "Could not revoke the session.");
    } finally {
      setSessionBusy(null);
    }
  }

  async function beginTOTP() {
    setTotpBusy(true);
    setTotpError("");
    setRecoveryCodes([]);
    try {
      const response = await apiClient<{ secret: string; otpauth_url: string }>("/auth/totp/setup", {
        method: "POST",
        body: JSON.stringify({}),
      });
      setTotpSecret(response.secret);
      setTotpURL(response.otpauth_url);
      setTotpCode("");
    } catch (cause) {
      setTotpError(cause instanceof Error ? cause.message : "Could not start enrolment.");
    } finally {
      setTotpBusy(false);
    }
  }

  async function enableTOTP() {
    setTotpBusy(true);
    setTotpError("");
    try {
      const response = await apiClient<{ recovery_codes: string[] }>("/auth/totp/enable", {
        method: "POST",
        body: JSON.stringify({ code: totpCode.trim() }),
      });
      setRecoveryCodes(response.recovery_codes ?? []);
      setTotpSecret("");
      setTotpURL("");
      setTotpCode("");
      setTotp(await apiClient<TOTPStatusResponse>("/auth/totp"));
      setSessions(await apiClient<SessionsResponse>("/users/me/sessions"));
      toast.push({ tone: "success", title: "Two-factor authentication enabled" });
    } catch (cause) {
      setTotpError(cause instanceof Error ? cause.message : "Could not enable two-factor authentication.");
    } finally {
      setTotpBusy(false);
    }
  }

  async function disableTOTP() {
    setTotpBusy(true);
    setTotpError("");
    try {
      await apiPost("/auth/totp/disable", { password: disablePassword, code: disableCode.trim() });
      setDisablePassword("");
      setDisableCode("");
      setRecoveryCodes([]);
      setTotp(await apiClient<TOTPStatusResponse>("/auth/totp"));
      toast.push({ tone: "success", title: "Two-factor authentication disabled" });
    } catch (cause) {
      setTotpError(cause instanceof Error ? cause.message : "Could not disable two-factor authentication.");
    } finally {
      setTotpBusy(false);
    }
  }

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast.push({ title: "Copied" });
    } catch {
      toast.push({ tone: "danger", title: "Copy failed", description: "Select the text and copy it manually." });
    }
  }

  async function exportAccount() {
    setExportBusy(true);
    setExportFeedback(null);
    try {
      const data = await apiClient<Record<string, unknown>>("/users/me/export");
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `leknowde-account-${new Date().toISOString().slice(0, 10)}.json`;
      anchor.click();
      URL.revokeObjectURL(url);
      setExportFeedback({ tone: "success", message: "Export downloaded." });
    } catch (cause) {
      setExportFeedback({
        tone: "danger",
        message: cause instanceof Error ? cause.message : "Could not build the export.",
      });
    } finally {
      setExportBusy(false);
    }
  }

  async function deleteAccount(event: React.FormEvent) {
    event.preventDefault();
    setDeleteBusy(true);
    setDeleteFeedback(null);
    try {
      await apiClient("/users/me", {
        method: "DELETE",
        body: JSON.stringify({ confirmation: confirmText.trim(), password }),
      });
      await fetch("/api/session/logout", { method: "POST" }).catch(() => undefined);
      window.location.assign("/login?deleted=1");
    } catch (cause) {
      setDeleteFeedback({
        tone: "danger",
        message: cause instanceof Error ? cause.message : "Could not delete the account.",
      });
      setDeleteBusy(false);
    }
  }

  return (
    <div className="space-y-2">
      <div className="grid gap-2 lg:grid-cols-2">
        <Card className="flex flex-col">
          <CardHeader
            title="Profile"
            description="Your display name and avatar. Email is the sign-in identity and cannot be changed here."
            icon={<UserRound className="h-4 w-4" aria-hidden="true" />}
          />
          <form onSubmit={saveProfile} className="flex flex-1 flex-col gap-3 px-4 py-3">
            <div className="flex items-center gap-3">
              <Avatar name={name || me.user.name} src={avatarURL} size={40} />
              <div className="min-w-0">
                <p className="truncate text-[0.875rem] font-medium text-ink">{name || me.user.name}</p>
                <p className="truncate font-mono text-[0.75rem] text-faint">
                  {avatarURL ? "Image rendered directly from the URL" : "Initials are shown until an image is set"}
                </p>
              </div>
            </div>
            <Field label="Display name" htmlFor="profile-name">
              <Input
                id="profile-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={120}
                required
              />
            </Field>
            <Field
              label="Avatar URL"
              hint="Optional. Must be an absolute https URL; the image is not proxied or uploaded."
              htmlFor="profile-avatar"
            >
              <Input
                id="profile-avatar"
                value={avatarURL}
                onChange={(event) => setAvatarURL(event.target.value)}
                placeholder="https://…"
                className="font-mono text-xs"
              />
            </Field>
            <Field
              label="Email"
              htmlFor="profile-email"
              hint="The sign-in identity. It cannot be changed from this page."
            >
              <Input id="profile-email" value={me.user.email} readOnly disabled className="font-mono text-xs" />
            </Field>
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
              <span className="min-w-0 max-w-full truncate">
                <Badge>{org}</Badge>
              </span>
              <span className="font-mono text-[0.75rem] text-faint">
                member since {formatDateTime(me.user.created_at)}
              </span>
            </div>
            {profileFeedback ? (
              <InlineNotice tone={profileFeedback.tone === "success" ? "success" : "danger"}>
                {profileFeedback.message}
              </InlineNotice>
            ) : null}
            <Button type="submit" size="sm" loading={profileBusy} disabled={!name.trim()} className="mt-auto self-start">
              <Save className="h-3.5 w-3.5" aria-hidden="true" /> Save profile
            </Button>
          </form>
        </Card>

        <Card className="flex flex-col">
          <CardHeader
            title="Preferences"
            description="Stored on your account. Density changes padding only, never type size."
            icon={<Settings2 className="h-4 w-4" aria-hidden="true" />}
          />
          <form onSubmit={savePreferences} className="flex flex-1 flex-col gap-3 px-4 py-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Preferred theme" htmlFor="pref-theme" hint="System follows this device.">
                <Select id="pref-theme" value={theme} onChange={(event) => setTheme(event.target.value)}>
                  <option value="dark">Dark</option>
                  <option value="light">Light</option>
                  <option value="system">System</option>
                </Select>
              </Field>
              <Field label="Row density" htmlFor="pref-density" hint="Padding only; text stays 12px or larger.">
                <Select id="pref-density" value={density} onChange={(event) => setDensity(event.target.value)}>
                  <option value="compact">Compact</option>
                  <option value="comfortable">Comfortable</option>
                </Select>
              </Field>
            </div>
            <Field
              label="Default workspace"
              htmlFor="pref-workspace"
              hint="Used as the initial selection when browsing repositories."
            >
              <Select
                id="pref-workspace"
                value={defaultWorkspace}
                onChange={(event) => setDefaultWorkspace(event.target.value)}
              >
                <option value="">No default</option>
                {workspaces.map((workspace) => (
                  <option key={workspace.id} value={workspace.id}>
                    {workspace.name}
                  </option>
                ))}
              </Select>
            </Field>
            {prefFeedback ? (
              <InlineNotice tone={prefFeedback.tone === "success" ? "success" : "danger"}>
                {prefFeedback.message}
              </InlineNotice>
            ) : null}
            {kinds.length === 0 ? (
              <InlineNotice tone="warning">
                Select at least one notification kind. An empty list is stored as “all kinds”, so saving nothing would
                not mute everything.
              </InlineNotice>
            ) : null}
            <Button
              type="submit"
              size="sm"
              loading={prefBusy}
              disabled={kinds.length === 0}
              className="mt-auto self-start"
            >
              <Save className="h-3.5 w-3.5" aria-hidden="true" /> Save preferences
            </Button>
          </form>
        </Card>
      </div>

      <Card>
        <CardHeader
          title="Notification kinds"
          description="Choose which events appear in the bell and on the notifications page. Unticked kinds are not written for your account."
          icon={<Bell className="h-4 w-4" aria-hidden="true" />}
          action={
            <Badge tone={kinds.length === NOTIFICATION_KINDS.length ? "neutral" : "accent"}>
              {kinds.length}/{NOTIFICATION_KINDS.length} on
            </Badge>
          }
        />
        <div className="grid gap-2 px-4 py-3 sm:grid-cols-2 xl:grid-cols-3">
          {NOTIFICATION_KINDS.map((kind) => {
            const checked = kinds.includes(kind.id);
            return (
              <label
                key={kind.id}
                className="flex cursor-pointer items-start gap-2.5 rounded-[6px] border border-line bg-surface px-3 py-2.5 transition-colors hover:border-line-strong"
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => toggleKind(kind.id)}
                  className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--accent)]"
                />
                <span className="min-w-0">
                  <span className="flex items-center gap-1.5 text-[0.8125rem] font-medium text-ink">
                    {kind.label}
                    {checked ? <Check className="h-3 w-3 text-accent" aria-hidden="true" /> : null}
                  </span>
                  <span className="mt-0.5 block text-[0.75rem] leading-snug text-faint">{kind.description}</span>
                </span>
              </label>
            );
          })}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-2.5">
          <p className="text-[0.75rem] text-faint">
            Changes are saved with the preferences button above. Existing notifications are not deleted. At least one
            kind must stay selected.
          </p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={prefBusy}
            onClick={() => setKinds(NOTIFICATION_KINDS.map((kind) => kind.id))}
          >
            Select all kinds
          </Button>
        </div>
      </Card>

      <div className="grid gap-2 lg:grid-cols-2">
        <Card className="flex flex-col">
          <CardHeader
            title="Two-factor authentication"
            description="TOTP (RFC 6238): a 6-digit code from an authenticator app, checked with ±30 seconds of drift tolerance."
            icon={<ShieldCheck className="h-4 w-4" aria-hidden="true" />}
            action={
              <Badge tone={totp?.enabled ? "success" : "neutral"}>{totp?.enabled ? "enabled" : "off"}</Badge>
            }
          />
          <div className="flex flex-1 flex-col gap-3 px-4 py-3">
            {totpError ? <InlineNotice tone="danger">{totpError}</InlineNotice> : null}

            {recoveryCodes.length > 0 ? (
              <InlineNotice tone="warning" title="Save these recovery codes">
                <p className="text-[0.8125rem] leading-relaxed">
                  Each code works once if you lose access to your authenticator. They are shown only now.
                </p>
                <div className="mt-2 grid grid-cols-2 gap-1 font-mono text-[0.75rem] text-ink">
                  {recoveryCodes.map((code) => (
                    <span key={code} className="rounded-[4px] border border-line bg-surface px-1.5 py-1">
                      {code}
                    </span>
                  ))}
                </div>
                <Button type="button" size="sm" variant="outline" className="mt-2" onClick={() => void copy(recoveryCodes.join("\n"))}>
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" /> Copy codes
                </Button>
              </InlineNotice>
            ) : null}

            {totp?.enabled ? (
              <>
                <p className="text-[0.8125rem] leading-relaxed text-muted">
                  Enabled. {totp.recovery_remaining} recovery code{totp.recovery_remaining === 1 ? "" : "s"} remaining.
                  Disabling requires your password and a current code.
                </p>
                <Field label="Current password" htmlFor="totp-disable-password">
                  <Input
                    id="totp-disable-password"
                    type="password"
                    autoComplete="current-password"
                    value={disablePassword}
                    onChange={(event) => setDisablePassword(event.target.value)}
                  />
                </Field>
                <Field label="Authenticator or recovery code" htmlFor="totp-disable-code">
                  <Input
                    id="totp-disable-code"
                    value={disableCode}
                    onChange={(event) => setDisableCode(event.target.value)}
                    placeholder="123456"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    className="font-mono"
                  />
                </Field>
                <Button
                  type="button"
                  size="sm"
                  variant="danger"
                  loading={totpBusy}
                  disabled={!disablePassword || !disableCode.trim()}
                  onClick={() => void disableTOTP()}
                  className="mt-auto self-start"
                >
                  Disable two-factor authentication
                </Button>
              </>
            ) : totpSecret ? (
              <>
                <p className="text-[0.8125rem] leading-relaxed text-muted">
                  Add this secret to your authenticator app, then confirm a generated code. The secret is stored encrypted
                  and is never shown again after enrolment.
                </p>
                <div className="rounded-[6px] border border-line bg-shell px-3 py-2">
                  <p className="meta-label">Secret</p>
                  <p className="mt-1 break-all font-mono text-[0.8125rem] text-ink">{totpSecret}</p>
                  <Button type="button" size="sm" variant="ghost" className="mt-1" onClick={() => void copy(totpSecret)}>
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" /> Copy secret
                  </Button>
                </div>
                <Field label="otpauth URL" htmlFor="totp-url" hint="Paste into an authenticator that accepts a URI.">
                  <Input id="totp-url" value={totpURL} readOnly className="font-mono text-[0.75rem]" />
                </Field>
                <Field label="6-digit code" htmlFor="totp-code">
                  <Input
                    id="totp-code"
                    value={totpCode}
                    onChange={(event) => setTotpCode(event.target.value)}
                    placeholder="123456"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    className="font-mono tracking-[0.3em]"
                  />
                </Field>
                <Button
                  type="button"
                  size="sm"
                  loading={totpBusy}
                  disabled={totpCode.trim().length !== 6}
                  onClick={() => void enableTOTP()}
                  className="mt-auto self-start"
                >
                  Confirm and enable
                </Button>
              </>
            ) : (
              <>
                <p className="text-[0.8125rem] leading-relaxed text-muted">
                  Add a second factor to this account. Sign-in will then require the password and a rotating code.
                  Enabling signs out every other device.
                </p>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  loading={totpBusy}
                  onClick={() => void beginTOTP()}
                  className="mt-auto self-start"
                >
                  Begin setup
                </Button>
              </>
            )}
          </div>
        </Card>

        <Card className="flex flex-col">
          <CardHeader
            title="Active sessions"
            description="Every sign-in creates a revocable session. Only a SHA-256 digest of the token is stored."
            icon={<MonitorSmartphone className="h-4 w-4" aria-hidden="true" />}
            action={<Badge tone="neutral">{sessions?.count ?? 0}</Badge>}
          />
          <div className="flex flex-1 flex-col gap-3 px-4 py-3">
            {sessionError ? <InlineNotice tone="danger">{sessionError}</InlineNotice> : null}
            {sessions === null && !sessionError ? (
              <p className="flex items-center gap-2 text-[0.8125rem] text-faint">
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> Loading sessions…
              </p>
            ) : null}
            {sessions && sessions.sessions.length === 0 ? (
              <p className="text-[0.8125rem] text-faint">
                No tracked sessions. Tokens issued before session tracking remain valid until they expire.
              </p>
            ) : null}
            <ul className="divide-y divide-line rounded-[6px] border border-line">
              {sessions?.sessions.map((session) => (
                <li key={session.id} className="flex items-start justify-between gap-3 px-3 py-2.5">
                  <div className="min-w-0">
                    <p className="flex items-center gap-2 text-[0.8125rem] text-ink">
                      <span className="truncate font-mono text-[0.75rem]">{session.ip || "unknown IP"}</span>
                      {session.current ? <Badge tone="accent">this device</Badge> : null}
                    </p>
                    <p className="mt-0.5 truncate text-[0.75rem] text-faint" title={session.user_agent}>
                      {session.user_agent || "No user agent recorded"}
                    </p>
                    <p className="mt-0.5 text-[0.75rem] text-faint">
                      Signed in {formatDateTime(session.created_at)} · last seen {relativeTime(session.last_seen_at)}
                    </p>
                  </div>
                  {!session.current ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      loading={sessionBusy === session.id}
                      onClick={() => void revokeSession(session.id)}
                    >
                      Revoke
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="mt-auto self-start"
              loading={sessionBusy === "others"}
              disabled={!sessions || sessions.count <= 1}
              onClick={() => void revokeSession("")}
            >
              Sign out other devices
            </Button>
          </div>
        </Card>
      </div>

      <div className="grid gap-2 lg:grid-cols-2">
        <Card className="flex flex-col">
          <CardHeader
            title="Password"
            description="Changing it signs out every other device. Reset links stop working too."
            icon={<KeyRound className="h-4 w-4" aria-hidden="true" />}
          />
          <form onSubmit={changePassword} className="flex flex-1 flex-col gap-3 px-4 py-3">
            <Field label="Current password" htmlFor="current-password">
              <Input
                id="current-password"
                type="password"
                autoComplete="current-password"
                value={currentPassword}
                onChange={(event) => setCurrentPassword(event.target.value)}
                required
              />
            </Field>
            <div className="grid gap-2 sm:grid-cols-2">
              <Field label="New password" htmlFor="new-password">
                <Input
                  id="new-password"
                  type="password"
                  autoComplete="new-password"
                  minLength={8}
                  value={newPassword}
                  onChange={(event) => setNewPassword(event.target.value)}
                  required
                />
              </Field>
              <Field label="Confirm new password" htmlFor="confirm-password">
                <Input
                  id="confirm-password"
                  type="password"
                  autoComplete="new-password"
                  minLength={8}
                  value={confirmNewPassword}
                  onChange={(event) => setConfirmNewPassword(event.target.value)}
                  required
                />
              </Field>
            </div>
            {passwordFeedback ? (
              <InlineNotice tone={passwordFeedback.tone === "success" ? "success" : "danger"}>
                {passwordFeedback.message}
              </InlineNotice>
            ) : null}
            <Button
              type="submit"
              size="sm"
              loading={passwordBusy}
              disabled={!currentPassword || !newPassword || !confirmNewPassword}
              className="self-start"
            >
              Update password
            </Button>
            <div className="mt-auto border-t border-line/60 pt-3">
              <p className="text-[0.8125rem] leading-relaxed text-muted">
                Forgot it? A reset link is emailed to <span className="font-mono text-ink">{me.user.email}</span> when
                SMTP is configured. Without a mail relay the API logs a warning, and development builds return the
                token here so the flow stays testable.
              </p>
              {devToken ? (
                <InlineNotice tone="warning" title="Development reset token">
                  <p className="break-all font-mono text-[0.75rem]">{devToken}</p>
                  <Link
                    href={`/reset-password?token=${encodeURIComponent(devToken)}`}
                    className="mt-2 inline-block text-[0.8125rem] text-accent hover:underline"
                  >
                    Continue to reset password →
                  </Link>
                </InlineNotice>
              ) : null}
              {resetFeedback ? (
                <InlineNotice tone={resetFeedback.tone === "success" ? "success" : "danger"}>
                  {resetFeedback.message}
                </InlineNotice>
              ) : null}
              <Button
                type="button"
                size="sm"
                variant="ghost"
                loading={resetBusy}
                onClick={() => void sendReset()}
                className="mt-2 self-start px-0"
              >
                <Mail className="h-3.5 w-3.5" aria-hidden="true" /> Send a reset link instead
              </Button>
            </div>
          </form>
        </Card>

        <Card className="flex flex-col">
          <CardHeader
            title="Session"
            description="Signing out revokes this device's session server-side, not just the cookie."
            icon={<AlertTriangle className="h-4 w-4" aria-hidden="true" />}
          />
          <div className="flex flex-1 flex-col gap-3 px-4 py-3">
            <p className="text-[0.8125rem] leading-relaxed text-muted">
              Tokens are not refreshed automatically; when the session expires you are redirected to sign in again.
              Revoking a session here invalidates its token immediately.
            </p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="mt-auto self-start"
              onClick={async () => {
                await fetch("/api/session/logout", { method: "POST" }).catch(() => undefined);
                window.location.assign("/login");
              }}
            >
              Sign out
            </Button>
          </div>
        </Card>
      </div>

      <Card>
        <CardHeader
          title="Your data"
          description="A machine-readable copy of everything this account holds."
          icon={<Download className="h-4 w-4" aria-hidden="true" />}
        />
        <div className="flex flex-col gap-3 px-4 py-3">
          <p className="text-[0.8125rem] leading-relaxed text-muted">
            The export contains your profile, preferences, sessions (IP, device label and timestamps — never tokens),
            workspaces, repositories, saved searches, email subscriptions, your 500 most recent notifications and up to
            2,000 audit entries from your organization — including actions by other members, which is what the ledger
            actually stores.
          </p>
          <p className="text-[0.8125rem] leading-relaxed text-muted">
            It never contains credentials: no password hash, authenticator secret, recovery codes, session tokens or
            repository provider tokens.
          </p>
          {exportFeedback ? (
            <InlineNotice tone={exportFeedback.tone === "success" ? "success" : "danger"}>
              {exportFeedback.message}
            </InlineNotice>
          ) : null}
          <Button
            type="button"
            size="sm"
            variant="outline"
            loading={exportBusy}
            onClick={() => void exportAccount()}
            className="self-start"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" /> Download account JSON
          </Button>
        </div>
      </Card>

      <Card className="border-danger/30">
        <CardHeader
          title="Delete account"
          description="Permanent. Provider tokens, sessions and reset tokens are revoked. Repositories in shared workspaces stay available to other members."
          icon={<Trash2 className="h-4 w-4 text-danger" aria-hidden="true" />}
        />
        <form onSubmit={deleteAccount} className="flex flex-1 flex-col gap-3 px-4 py-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Current password" htmlFor="delete-password">
              <Input
                id="delete-password"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                required
              />
            </Field>
            <Field label="Type DELETE to confirm" htmlFor="delete-confirm">
              <Input
                id="delete-confirm"
                value={confirmText}
                onChange={(event) => setConfirmText(event.target.value)}
                placeholder="DELETE"
                className="font-mono"
                required
              />
            </Field>
          </div>
          {deleteFeedback ? (
            <InlineNotice tone="danger">{deleteFeedback.message}</InlineNotice>
          ) : null}
          <Button
            type="submit"
            size="sm"
            variant="danger"
            loading={deleteBusy}
            disabled={confirmText.trim() !== "DELETE" || !password}
          >
            {deleteBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />}
            Delete my account
          </Button>
        </form>
      </Card>
    </div>
  );
}
