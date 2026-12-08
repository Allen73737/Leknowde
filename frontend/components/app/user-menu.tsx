"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Check, ChevronDown, Keyboard, LogOut, Rows3, Settings, UserRound } from "lucide-react";

import { cn } from "@/lib/format";
import { useReducedMotionSafe } from "@/lib/use-reduced-motion";
import { apiClient } from "@/lib/client-api";
import { Avatar } from "@/components/app/avatar";

export function UserMenu({ name, email, avatarUrl }: { name: string; email: string; avatarUrl?: string | null }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [density, setDensity] = useState<"compact" | "comfortable">("compact");
  const ref = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const router = useRouter();
  const reduce = useReducedMotionSafe();

  useEffect(() => {
    function onClick(event: MouseEvent) {
      if (ref.current && !ref.current.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, []);

  useEffect(() => {
    setDensity(
      document.documentElement.getAttribute("data-density") === "comfortable"
        ? "comfortable"
        : "compact",
    );
  }, []);

  /* Move focus into the menu when it opens, as the menu role promises. */
  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => {
      menuRef.current?.querySelector<HTMLElement>('[role^="menuitem"]')?.focus();
    }, 30);
    return () => window.clearTimeout(timer);
  }, [open]);

  function closeAndReturnFocus() {
    setOpen(false);
    window.setTimeout(() => triggerRef.current?.focus(), 0);
  }

  function onMenuKeyDown(event: React.KeyboardEvent) {
    if (event.key === "Escape") {
      event.preventDefault();
      closeAndReturnFocus();
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    const items = Array.from(
      menuRef.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? [],
    );
    if (items.length === 0) return;
    event.preventDefault();
    const index = items.indexOf(document.activeElement as HTMLElement);
    let next = 0;
    if (event.key === "ArrowDown") next = index < 0 ? 0 : (index + 1) % items.length;
    else if (event.key === "ArrowUp") next = index < 0 ? items.length - 1 : (index - 1 + items.length) % items.length;
    else if (event.key === "End") next = items.length - 1;
    items[next]?.focus();
  }

  function toggleDensity() {
    const next = density === "comfortable" ? "compact" : "comfortable";
    document.documentElement.setAttribute("data-density", next);
    try {
      localStorage.setItem("lk-density", next);
    } catch {
      /* storage may be unavailable */
    }
    setDensity(next);
    setOpen(false);
    // Persist to the account as well, so the choice follows the user to other
    // browsers. The local attribute is applied first so the toggle is instant.
    void apiClient("/users/me/preferences", {
      method: "PUT",
      body: JSON.stringify({ density: next }),
    }).catch(() => undefined);
  }

  async function logout() {
    setBusy(true);
    try {
      await fetch("/api/session/logout", { method: "POST", credentials: "same-origin" });
    } finally {
      router.push("/");
      router.refresh();
    }
  }

  return (
    <div className="relative" ref={ref}>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((value) => !value)}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            setOpen(true);
          }
        }}
        aria-expanded={open}
        aria-haspopup="menu"
        className="tap-target flex items-center gap-2 rounded-[6px] border border-transparent px-1 py-0.5 text-left transition-colors hover:border-line hover:bg-raised"
      >
        <span className="flex h-7 w-7 items-center justify-center">
          <Avatar name={name} src={avatarUrl} size={28} />
        </span>
        <span className="hidden min-w-0 sm:block">
          <span className="block max-w-[11rem] truncate text-[0.8125rem] font-semibold text-ink">{name}</span>
          <span className="block max-w-[11rem] truncate font-mono text-[0.75rem] text-faint">{email}</span>
        </span>
        <ChevronDown
          className={cn("h-3 w-3 text-faint transition-transform duration-200", open && "rotate-180")}
          aria-hidden="true"
        />
      </button>
      <AnimatePresence>
      {open ? (
        <motion.div
          ref={menuRef}
          role="menu"
          onKeyDown={onMenuKeyDown}
          initial={reduce ? { opacity: 0 } : { opacity: 0, y: -6, scale: 0.97 }}
          animate={reduce ? { opacity: 1 } : { opacity: 1, y: 0, scale: 1 }}
          exit={reduce ? { opacity: 0 } : { opacity: 0, y: -4, scale: 0.98 }}
          transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
          style={{ transformOrigin: "top right" }}
          className="glass-strong edge-light absolute right-0 top-full z-50 mt-1.5 w-64 overflow-hidden rounded-[10px] border border-line-strong shadow-pop"
        >
          <div className="border-b border-line px-3.5 py-3">
            <p className="truncate text-[0.8125rem] font-semibold text-ink">{name}</p>
            <p className="mt-0.5 truncate font-mono text-[0.75rem] text-faint">{email}</p>
          </div>
          <div className="p-1.5">
            <button
              type="button"
              role="menuitemcheckbox"
              aria-checked={density === "comfortable"}
              onClick={toggleDensity}
              className="tap-target flex w-full items-center gap-2 rounded px-2.5 py-2 text-left text-[0.8125rem] text-muted hover:bg-raised hover:text-ink"
            >
              <Rows3 className="h-3.5 w-3.5" aria-hidden="true" /> Comfortable rows
              {density === "comfortable" ? (
                <Check className="ml-auto h-3.5 w-3.5 text-accent" aria-hidden="true" />
              ) : null}
            </button>
            <Link
              href="/app/settings"
              role="menuitem"
              onClick={() => setOpen(false)}
              className="flex items-center gap-2 rounded px-2.5 py-2 text-[0.8125rem] text-muted hover:bg-raised hover:text-ink"
            >
              <Settings className="h-3.5 w-3.5" aria-hidden="true" /> Account settings
            </Link>
            <Link
              href="/app/settings#workspace"
              role="menuitem"
              onClick={() => setOpen(false)}
              className="flex items-center gap-2 rounded px-2.5 py-2 text-[0.8125rem] text-muted hover:bg-raised hover:text-ink"
            >
              <UserRound className="h-3.5 w-3.5" aria-hidden="true" /> Workspace &amp; members
            </Link>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                window.dispatchEvent(new Event("lk-shortcuts"));
              }}
              className="flex w-full items-center gap-2 rounded px-2.5 py-2 text-left text-[0.8125rem] text-muted hover:bg-raised hover:text-ink"
            >
              <Keyboard className="h-3.5 w-3.5" aria-hidden="true" /> Keyboard shortcuts
              <kbd className="kbd ml-auto">?</kbd>
            </button>
            <div className="my-1 h-px bg-line" aria-hidden="true" />
            <button
              type="button"
              role="menuitem"
              onClick={logout}
              disabled={busy}
              className="flex w-full items-center gap-2 rounded px-2.5 py-2 text-left text-[0.8125rem] text-danger hover:bg-danger/10 disabled:opacity-60"
            >
              <LogOut className="h-3.5 w-3.5" aria-hidden="true" /> {busy ? "Signing out…" : "Sign out"}
            </button>
          </div>
        </motion.div>
      ) : null}
      </AnimatePresence>
    </div>
  );
}
