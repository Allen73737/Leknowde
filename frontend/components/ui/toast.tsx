"use client";

import Link from "next/link";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { AlertTriangle, CheckCircle2, Info, X } from "lucide-react";

import { cn } from "@/lib/format";
import { useReducedMotionSafe } from "@/lib/use-reduced-motion";

type ToastTone = "success" | "danger" | "neutral";

export interface ToastInput {
  tone?: ToastTone;
  title: string;
  description?: string;
  link?: { label: string; href: string };
  /** Milliseconds before auto-dismiss. Errors linger longer by default. */
  duration?: number;
}

interface Toast extends ToastInput {
  id: number;
}

interface ToastApi {
  push: (toast: ToastInput) => void;
}

const noopApi: ToastApi = { push: () => undefined };
const ToastContext = createContext<ToastApi>(noopApi);

/** Safe outside a provider: pages still render, they simply do not announce. */
export function useToast(): ToastApi {
  return useContext(ToastContext);
}

const toneMeta: Record<ToastTone, { icon: typeof Info; bar: string; iconClass: string; ring: string }> = {
  success: { icon: CheckCircle2, bar: "bg-success", iconClass: "text-success", ring: "border-success/30 bg-success/10" },
  danger: { icon: AlertTriangle, bar: "bg-danger", iconClass: "text-danger", ring: "border-danger/30 bg-danger/10" },
  neutral: { icon: Info, bar: "bg-accent", iconClass: "text-accent", ring: "border-accent/30 bg-accent/10" },
};

function ToastCard({ toast, onDismiss }: { toast: Toast; onDismiss: (id: number) => void }) {
  const tone = toast.tone ?? "neutral";
  const meta = toneMeta[tone];
  const Icon = meta.icon;
  const total = toast.duration ?? (tone === "danger" ? 8000 : 5600);
  const [paused, setPaused] = useState(false);
  const remaining = useRef(total);
  const startedAt = useRef(0);

  /* A paused toast keeps its remaining time; reading never races the clock. */
  useEffect(() => {
    if (paused) return;
    startedAt.current = performance.now();
    const timer = window.setTimeout(() => onDismiss(toast.id), remaining.current);
    return () => {
      window.clearTimeout(timer);
      remaining.current -= performance.now() - startedAt.current;
    };
  }, [paused, onDismiss, toast.id]);

  return (
    <div
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
      className="glass-strong edge-light pointer-events-auto relative flex items-start gap-3 overflow-hidden rounded-[9px] border border-line-strong px-3.5 py-3 shadow-pop"
    >
      <span className={cn("mt-px grid h-6 w-6 shrink-0 place-items-center rounded-[6px] border", meta.ring)}>
        <Icon className={cn("h-3.5 w-3.5", meta.iconClass)} aria-hidden="true" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-[0.8125rem] font-semibold leading-snug text-ink">{toast.title}</p>
        {toast.description ? (
          <p className="mt-0.5 break-words text-[0.75rem] leading-relaxed text-muted">{toast.description}</p>
        ) : null}
        {toast.link ? (
          <Link
            href={toast.link.href}
            className="mt-1.5 inline-flex items-center gap-1 text-[0.75rem] font-medium text-accent hover:underline"
          >
            {toast.link.label}
          </Link>
        ) : null}
      </div>
      <button
        type="button"
        onClick={() => onDismiss(toast.id)}
        aria-label="Dismiss notification"
        className="tap-target -mr-1 -mt-1 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[4px] text-faint transition-colors hover:bg-raised hover:text-ink"
      >
        <X className="h-3.5 w-3.5" />
      </button>
      <span aria-hidden="true" className="absolute inset-x-0 bottom-0 h-[2px] bg-line/40">
        <span
          className={cn("block h-full origin-left opacity-70", meta.bar)}
          style={{
            animation: `toast-countdown ${total}ms linear forwards`,
            animationPlayState: paused ? "paused" : "running",
          }}
        />
      </span>
    </div>
  );
}

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const nextID = useRef(0);
  const reduce = useReducedMotionSafe();

  const dismiss = useCallback((id: number) => {
    setToasts((current) => current.filter((toast) => toast.id !== id));
  }, []);

  const push = useCallback((input: ToastInput) => {
    nextID.current += 1;
    const id = nextID.current;
    setToasts((current) => [...current.slice(-3), { ...input, id }]);
  }, []);

  const api = useMemo(() => ({ push }), [push]);

  return (
    <ToastContext.Provider value={api}>
      {children}
      <div
        aria-live="polite"
        aria-atomic="false"
        className="pointer-events-none fixed bottom-4 right-4 z-[80] flex w-[min(24rem,calc(100vw-2rem))] flex-col gap-2"
      >
        <AnimatePresence initial={false}>
          {toasts.map((toast) => (
            <motion.div
              key={toast.id}
              layout={!reduce}
              initial={reduce ? { opacity: 0 } : { opacity: 0, y: 18, scale: 0.96 }}
              animate={reduce ? { opacity: 1 } : { opacity: 1, y: 0, scale: 1 }}
              exit={reduce ? { opacity: 0 } : { opacity: 0, x: 40, scale: 0.97, transition: { duration: 0.18 } }}
              transition={{ type: "spring", stiffness: 420, damping: 34 }}
            >
              <ToastCard toast={toast} onDismiss={dismiss} />
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
    </ToastContext.Provider>
  );
}
