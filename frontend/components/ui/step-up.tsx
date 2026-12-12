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
import { KeyRound } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import { isApiError } from "@/lib/api-error";
import { apiPost } from "@/lib/client-api";
import { useReducedMotionSafe } from "@/lib/use-reduced-motion";

export interface StepUpOptions {
  /** Why the confirmation is being asked. Shown under the title. */
  reason?: string;
}

type StepUpFn = (options?: StepUpOptions) => Promise<boolean>;

const StepUpContext = createContext<StepUpFn | null>(null);

/**
 * Password confirmation for actions that cannot be undone.
 *
 * The server gates those actions behind a recent password proof and answers
 * 403 `reauth_required` otherwise. This dialog collects the password (and the
 * second factor when the account has one) and resolves to true once the server
 * accepts it. It is deliberately separate from `useConfirm`: confirming a
 * deletion is not the same thing as proving identity.
 */
export function useStepUp(): StepUpFn {
  const context = useContext(StepUpContext);
  if (!context) {
    throw new Error("useStepUp must be used inside <StepUpProvider>");
  }
  return context;
}

interface Pending {
  id: number;
  reason?: string;
}

export function StepUpProvider({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState<Pending | null>(null);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [totpRequired, setTotpRequired] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const resolver = useRef<((value: boolean) => void) | null>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const nextID = useRef(0);
  const reduce = useReducedMotionSafe();

  const request = useCallback<StepUpFn>((options) => {
    nextID.current += 1;
    setPassword("");
    setCode("");
    setTotpRequired(false);
    setError("");
    setBusy(false);
    return new Promise<boolean>((resolve) => {
      resolver.current = resolve;
      setPending({ id: nextID.current, reason: options?.reason });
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
      panelRef.current?.querySelector<HTMLElement>("input")?.focus();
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

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await apiPost("/auth/reauth", { password, code });
      settle(true);
    } catch (cause) {
      if (isApiError(cause) && cause.code === "totp_required") {
        setTotpRequired(true);
        setError("Enter the 6-digit code from your authenticator app.");
      } else if (isApiError(cause) && cause.code === "invalid_totp") {
        setError("That code is not valid. Try the next one from your app.");
      } else if (isApiError(cause) && cause.code === "invalid_credentials") {
        setError("That password is not correct.");
      } else {
        setError(cause instanceof Error ? cause.message : "Could not confirm your password.");
      }
    } finally {
      setBusy(false);
    }
  }

  const titleID = pending ? `stepup-title-${pending.id}` : undefined;
  const descriptionID = pending ? `stepup-desc-${pending.id}` : undefined;

  return (
    <StepUpContext.Provider value={request}>
      {children}
      <AnimatePresence>
        {pending ? (
          <div className="fixed inset-0 z-[80] grid place-items-center px-4">
            <motion.div
              className="absolute inset-0 bg-black/70"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.16 }}
              onClick={() => settle(false)}
              aria-hidden="true"
            />
            <motion.div
              ref={panelRef}
              role="dialog"
              aria-modal="true"
              aria-labelledby={titleID}
              aria-describedby={descriptionID}
              initial={reduce ? { opacity: 0 } : { opacity: 0, y: 10, scale: 0.985 }}
              animate={reduce ? { opacity: 1 } : { opacity: 1, y: 0, scale: 1 }}
              exit={reduce ? { opacity: 0 } : { opacity: 0, y: 6, scale: 0.99 }}
              transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
              className="relative w-full max-w-md overflow-hidden rounded-[12px] border border-line-strong bg-surface shadow-pop"
            >
              <form onSubmit={submit}>
                <div className="flex items-start gap-3.5 px-5 py-4">
                  <span
                    className="mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-[8px] border border-line bg-shell text-accent"
                    aria-hidden="true"
                  >
                    <KeyRound className="h-4 w-4" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <h2 id={titleID} className="text-[0.9375rem] font-semibold leading-snug text-ink">
                      Confirm your password
                    </h2>
                    <p id={descriptionID} className="mt-1.5 text-[0.8125rem] leading-relaxed text-muted">
                      {pending.reason ??
                        "This action cannot be undone from the interface. Confirm it is you before continuing."}
                    </p>
                  </div>
                </div>
                <div className="space-y-3 px-5 pb-4">
                  <Field label="Password" htmlFor={`stepup-password-${pending.id}`}>
                    <Input
                      id={`stepup-password-${pending.id}`}
                      type="password"
                      autoComplete="current-password"
                      value={password}
                      onChange={(event) => setPassword(event.target.value)}
                      required
                    />
                  </Field>
                  {totpRequired ? (
                    <Field
                      label="Authenticator code"
                      hint="Six digits from your authenticator app."
                      htmlFor={`stepup-code-${pending.id}`}
                    >
                      <Input
                        id={`stepup-code-${pending.id}`}
                        type="text"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        maxLength={6}
                        value={code}
                        onChange={(event) => setCode(event.target.value.replace(/\D/g, ""))}
                      />
                    </Field>
                  ) : null}
                  {error ? (
                    <p role="alert" className="text-[0.8125rem] leading-relaxed text-danger">
                      {error}
                    </p>
                  ) : null}
                </div>
                <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line bg-shell/40 px-5 py-3">
                  <Button type="button" variant="outline" size="sm" onClick={() => settle(false)}>
                    Cancel
                  </Button>
                  <Button type="submit" variant="primary" size="sm" disabled={busy || password.length === 0}>
                    {busy ? "Confirming…" : "Confirm"}
                  </Button>
                </div>
              </form>
            </motion.div>
          </div>
        ) : null}
      </AnimatePresence>
    </StepUpContext.Provider>
  );
}
