"use client";

import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Keyboard, X } from "lucide-react";

import { startRouteProgress } from "@/components/motion/route-progress";
import { useReducedMotionSafe } from "@/lib/use-reduced-motion";
import { repoNavPrimary } from "@/lib/nav";

const leaderTargets: { key: string; label: string; href: string }[] = [
  { key: "d", label: "Dashboard", href: "/app" },
  { key: "r", label: "Repositories", href: "/app/repositories" },
  { key: "w", label: "Workspaces", href: "/app/workspaces" },
  { key: "n", label: "Notifications", href: "/app/notifications" },
  { key: "i", label: "Integrations", href: "/app/integrations" },
  { key: "a", label: "Audit log", href: "/app/audit" },
  { key: "s", label: "Settings", href: "/app/settings" },
];

function isTyping(target: EventTarget | null) {
  const node = target as HTMLElement | null;
  if (!node) return false;
  if (node.isContentEditable) return true;
  const tag = node.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || Boolean(node.closest?.(".monaco-editor"));
}

function Keys({ keys }: { keys: string[] }) {
  return (
    <span className="flex shrink-0 items-center gap-1">
      {keys.map((key, index) => (
        <span key={`${key}-${index}`} className="flex items-center gap-1">
          {index > 0 ? <span className="text-[0.75rem] text-faint">then</span> : null}
          <kbd className="kbd min-w-[1.5rem] px-1.5">{key}</kbd>
        </span>
      ))}
    </span>
  );
}

/**
 * Global keyboard layer. Every shortcut is ignored while typing, and every
 * one has a visible equivalent elsewhere in the UI — the keyboard is a
 * faster path, never the only one.
 */
export function KeyboardLayer({
  onPalette,
  onToggleSidebar,
}: {
  onPalette: () => void;
  onToggleSidebar: () => void;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const reduce = useReducedMotionSafe();
  const [leader, setLeader] = useState(false);
  const [help, setHelp] = useState(false);
  const leaderTimer = useRef<number | undefined>(undefined);

  const repoMatch = pathname.match(/^\/app\/repositories\/([^/]+)/);
  const repositoryID = repoMatch?.[1];

  const navigate = useCallback(
    (href: string) => {
      setLeader(false);
      if (href === pathname) return;
      startRouteProgress();
      router.push(href);
    },
    [pathname, router],
  );

  useEffect(() => {
    const onOpenHelp = () => setHelp(true);
    window.addEventListener("lk-shortcuts", onOpenHelp);
    return () => window.removeEventListener("lk-shortcuts", onOpenHelp);
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      if (isTyping(event.target)) return;
      if (
        document.querySelector(
          '[role="dialog"][aria-modal="true"]:not([data-keyboard-layer]), [role="alertdialog"][aria-modal="true"]',
        )
      )
        return;

      const key = event.key;

      if (leader) {
        event.preventDefault();
        window.clearTimeout(leaderTimer.current);
        const target = leaderTargets.find((item) => item.key === key.toLowerCase());
        if (target) navigate(target.href);
        else setLeader(false);
        return;
      }

      if (key === "Escape" && help) {
        setHelp(false);
        return;
      }
      if (key === "?" || (key === "/" && event.shiftKey)) {
        event.preventDefault();
        setHelp((value) => !value);
        return;
      }
      if (key === "/") {
        event.preventDefault();
        onPalette();
        return;
      }
      if (key === "[") {
        event.preventDefault();
        onToggleSidebar();
        return;
      }
      if (key === "g" || key === "G") {
        event.preventDefault();
        setLeader(true);
        window.clearTimeout(leaderTimer.current);
        leaderTimer.current = window.setTimeout(() => setLeader(false), 1600);
        return;
      }
      if (repositoryID && /^[1-5]$/.test(key)) {
        const item = repoNavPrimary[Number(key) - 1];
        if (!item) return;
        event.preventDefault();
        navigate(`/app/repositories/${repositoryID}${item.segment ? `/${item.segment}` : ""}`);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [help, leader, navigate, onPalette, onToggleSidebar, repositoryID]);

  useEffect(() => () => window.clearTimeout(leaderTimer.current), []);

  const sections: { title: string; rows: { label: string; keys: string[] }[] }[] = [
    {
      title: "General",
      rows: [
        { label: "Open command palette", keys: ["⌘K"] },
        { label: "Quick search", keys: ["/"] },
        { label: "Collapse or expand sidebar", keys: ["["] },
        { label: "Show this sheet", keys: ["?"] },
      ],
    },
    {
      title: "Go to",
      rows: leaderTargets.map((item) => ({ label: item.label, keys: ["g", item.key] })),
    },
    {
      title: "Inside a repository",
      rows: repoNavPrimary.map((item, index) => ({ label: item.label, keys: [String(index + 1)] })),
    },
  ];

  return (
    <>
      <AnimatePresence>
        {leader ? (
          <motion.div
            initial={reduce ? { opacity: 0 } : { opacity: 0, y: 12, scale: 0.98 }}
            animate={reduce ? { opacity: 1 } : { opacity: 1, y: 0, scale: 1 }}
            exit={reduce ? { opacity: 0 } : { opacity: 0, y: 8, scale: 0.98 }}
            transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
            className="glass-strong fixed bottom-5 left-1/2 z-[75] flex max-w-[calc(100vw-2rem)] -translate-x-1/2 flex-wrap items-center justify-center gap-x-3 gap-y-1.5 rounded-[10px] border border-line-strong px-3.5 py-2.5 shadow-pop"
            role="status"
            aria-live="polite"
          >
            <span className="flex items-center gap-1.5 font-mono text-[0.75rem] text-accent">
              <kbd className="kbd border-accent/40 text-accent">g</kbd>
              go to
            </span>
            <span aria-hidden="true" className="h-4 w-px bg-line" />
            {leaderTargets.map((item) => (
              <span key={item.key} className="flex items-center gap-1.5 text-[0.75rem] text-muted">
                <kbd className="kbd">{item.key}</kbd>
                {item.label}
              </span>
            ))}
          </motion.div>
        ) : null}
      </AnimatePresence>

      <AnimatePresence>
        {help ? (
          <div className="fixed inset-0 z-[70] flex items-start justify-center px-3 pt-[10vh]">
            <motion.div
              className="absolute inset-0 bg-black/65"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.18 }}
              onClick={() => setHelp(false)}
              aria-hidden="true"
            />
            <motion.div
              role="dialog"
              aria-modal="true"
              aria-label="Keyboard shortcuts"
              data-keyboard-layer
              initial={reduce ? { opacity: 0 } : { opacity: 0, y: -10, scale: 0.985 }}
              animate={reduce ? { opacity: 1 } : { opacity: 1, y: 0, scale: 1 }}
              exit={reduce ? { opacity: 0 } : { opacity: 0, y: -6, scale: 0.99 }}
              transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
              className="edge-light relative w-full max-w-3xl overflow-hidden rounded-card border border-line-strong bg-surface shadow-pop"
            >
              <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-2.5">
                <div className="flex items-center gap-2.5">
                  <span className="grid h-7 w-7 place-items-center rounded-[6px] border border-line bg-shell text-accent">
                    <Keyboard className="h-4 w-4" aria-hidden="true" />
                  </span>
                  <div>
                    <p className="text-[0.9375rem] font-semibold tracking-[-0.015em] text-ink">Keyboard shortcuts</p>
                    <p className="text-[0.75rem] text-faint">Ignored while you are typing in a field or editor.</p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setHelp(false)}
                  aria-label="Close keyboard shortcuts"
                  className="press inline-flex h-8 w-8 items-center justify-center rounded-[6px] text-faint transition-colors hover:bg-raised hover:text-ink"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="grid gap-px bg-line md:grid-cols-3">
                {sections.map((section) => (
                  <section key={section.title} className="bg-surface px-4 py-3">
                    <p className="meta-label mb-2.5">{section.title}</p>
                    <ul className="space-y-2">
                      {section.rows.map((row) => (
                        <li key={row.label} className="flex items-center justify-between gap-3 text-[0.8125rem] text-muted">
                          <span className="truncate">{row.label}</span>
                          <Keys keys={row.keys} />
                        </li>
                      ))}
                    </ul>
                  </section>
                ))}
              </div>
              <p className="border-t border-line bg-shell px-5 py-2.5 font-mono text-[0.75rem] text-faint">
                Press <kbd className="kbd">esc</kbd> to close
              </p>
            </motion.div>
          </div>
        ) : null}
      </AnimatePresence>
    </>
  );
}
