"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { AnimatePresence, motion } from "framer-motion";
import { AlertTriangle, HelpCircle } from "lucide-react";

import { Button } from "@/components/ui/button";
import { useReducedMotionSafe } from "@/lib/use-reduced-motion";

export interface ConfirmOptions {
  title: string;
  description?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  /** "danger" paints the confirm action as destructive. */
  tone?: "default" | "danger";
}

type ConfirmFn = (options: ConfirmOptions) => Promise<boolean>;

const ConfirmContext = createContext<ConfirmFn | null>(null);

/**
 * In-app confirmation that replaces window.confirm.
 *
 * Resolves to true when confirmed. Escape, the overlay and the cancel button
 * resolve to false. Focus is trapped inside the dialog and restored to the
 * element that opened it when it closes.
 */
export function useConfirm(): ConfirmFn {
  const context = useContext(ConfirmContext);
  if (!context) {
    throw new Error("useConfirm must be used inside <ConfirmProvider>");
  }
  return context;
}

interface PendingConfirm extends ConfirmOptions {
  id: number;
}

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState<PendingConfirm | null>(null);
  const resolver = useRef<((value: boolean) => void) | null>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const nextID = useRef(0);
  const reduce = useReducedMotionSafe();

  const confirm = useCallback<ConfirmFn>((options) => {
    nextID.current += 1;
    return new Promise<boolean>((resolve) => {
      resolver.current = resolve;
      setPending({ ...options, id: nextID.current });
    });
  }, []);

  const settle = useCallback((value: boolean) => {
    const resolve = resolver.current;
    resolver.current = null;
    setPending(null);
    if (resolve) resolve(value);
    const node = returnFocus.current;
    returnFocus.current = null;
    if (node && typeof node.focus === "function") {
      window.setTimeout(() => node.focus(), 0);
    }
  }, []);

  useEffect(() => {
    if (!pending) return;
    returnFocus.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const timer = window.setTimeout(() => {
      panelRef.current
        ?.querySelector<HTMLElement>(`#confirm-action-${pending.id}`)
        ?.focus();
    }, 20);
    return () => window.clearTimeout(timer);
  }, [pending]);

  useEffect(() => {
    if (!pending) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        settle(false);
        return;
      }
      if (event.key !== "Tab" || !panelRef.current) return;
      const focusable = panelRef.current.querySelectorAll<HTMLElement>(
        'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
      );
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!first || !last) return;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [pending, settle]);

  const danger = pending?.tone === "danger";
  const Icon = danger ? AlertTriangle : HelpCircle;
  const titleID = pending ? `confirm-title-${pending.id}` : undefined;
  const descriptionID = pending?.description ? `confirm-desc-${pending.id}` : undefined;

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      <AnimatePresence>
        {pending ? (
          <div className="fixed inset-0 z-[70] grid place-items-center px-4">
            <motion.div
              className="absolute inset-0 bg-black/65"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.16 }}
              onClick={() => settle(false)}
              aria-hidden="true"
            />
            <motion.div
              ref={panelRef}
              role="alertdialog"
              aria-modal="true"
              aria-labelledby={titleID}
              aria-describedby={descriptionID}
              initial={reduce ? { opacity: 0 } : { opacity: 0, y: 10, scale: 0.985 }}
              animate={reduce ? { opacity: 1 } : { opacity: 1, y: 0, scale: 1 }}
              exit={reduce ? { opacity: 0 } : { opacity: 0, y: 6, scale: 0.99 }}
              transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
              className="relative w-full max-w-md overflow-hidden rounded-[12px] border border-line-strong bg-surface shadow-pop"
            >
              <div className="flex items-start gap-3.5 px-5 py-4">
                <span
                  className={`mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-[8px] border ${
                    danger
                      ? "border-danger/35 bg-danger/10 text-danger"
                      : "border-line bg-shell text-accent"
                  }`}
                  aria-hidden="true"
                >
                  <Icon className="h-4 w-4" />
                </span>
                <div className="min-w-0 flex-1">
                  <h2 id={titleID} className="text-[0.9375rem] font-semibold leading-snug text-ink">
                    {pending.title}
                  </h2>
                  {pending.description ? (
                    <p
                      id={descriptionID}
                      className="mt-1.5 text-[0.8125rem] leading-relaxed text-muted"
                    >
                      {pending.description}
                    </p>
                  ) : null}
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line bg-shell/40 px-5 py-3">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => settle(false)}
                >
                  {pending.cancelLabel ?? "Cancel"}
                </Button>
                <Button
                  id={`confirm-action-${pending.id}`}
                  type="button"
                  variant={danger ? "danger" : "primary"}
                  size="sm"
                  onClick={() => settle(true)}
                >
                  {pending.confirmLabel ?? "Confirm"}
                </Button>
              </div>
            </motion.div>
          </div>
        ) : null}
      </AnimatePresence>
    </ConfirmContext.Provider>
  );
}
