"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";

import { useConfirm } from "@/components/ui/confirm";

type Guard = () => Promise<boolean>;

/**
 * Guards are registered per mounted editor. Programmatic navigation (the
 * command palette calls router.push) has no click event to intercept, so it
 * asks this registry first. With no editor mounted, navigation is immediate.
 */
const guards = new Set<Guard>();

/** Resolve true when every active editor agrees that leaving is safe. */
export async function confirmPendingNavigation(): Promise<boolean> {
  for (const guard of Array.from(guards)) {
    if (!(await guard())) return false;
  }
  return true;
}

/**
 * Protects unsaved editor state on in-app navigation and browser unload.
 *
 * Link clicks are intercepted in the capture phase, so Next's <Link> handler
 * never runs when the user cancels. Browser reloads, tab closes and externally
 * initiated navigations rely on the native beforeunload prompt. Back/forward
 * navigation inside the SPA cannot be blocked reliably without a framework
 * router event, so the guard intentionally does not pretend to cover it.
 */
export function useUnsavedChangesGuard(
  dirty: boolean,
  options: {
    title: string;
    description?: string;
    confirmLabel?: string;
    cancelLabel?: string;
  },
) {
  const confirm = useConfirm();
  const router = useRouter();
  const asking = useRef(false);
  const bypass = useRef(false);
  const { title, description, confirmLabel, cancelLabel } = options;

  useEffect(() => {
    if (!dirty) {
      bypass.current = false;
      asking.current = false;
      return;
    }

    const guard: Guard = async () => {
      if (bypass.current) return true;
      if (asking.current) return false;
      asking.current = true;
      try {
        const approved = await confirm({
          title,
          description,
          confirmLabel: confirmLabel ?? "Discard and leave",
          cancelLabel,
          tone: "danger",
        });
        if (approved) bypass.current = true;
        return approved;
      } finally {
        asking.current = false;
      }
    };
    guards.add(guard);

    function onBeforeUnload(event: BeforeUnloadEvent) {
      if (bypass.current) return;
      event.preventDefault();
      event.returnValue = "";
    }

    function onClick(event: MouseEvent) {
      if (bypass.current || asking.current) return;
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      ) {
        return;
      }
      const target = event.target instanceof Element ? event.target : null;
      const anchor = target?.closest<HTMLAnchorElement>("a[href]");
      if (!anchor) return;
      if (anchor.target && anchor.target !== "_self") return;
      if (anchor.hasAttribute("download") || anchor.getAttribute("href")?.startsWith("#")) return;

      const url = new URL(anchor.href, window.location.href);
      if (url.origin !== window.location.origin) return;
      if (url.pathname === window.location.pathname && url.search === window.location.search) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();
      asking.current = true;
      void confirm({
        title,
        description,
        confirmLabel: confirmLabel ?? "Discard and leave",
        cancelLabel,
        tone: "danger",
      }).then((approved) => {
        asking.current = false;
        if (!approved) return;
        bypass.current = true;
        router.push(`${url.pathname}${url.search}${url.hash}`);
      });
    }

    window.addEventListener("beforeunload", onBeforeUnload);
    document.addEventListener("click", onClick, true);
    return () => {
      guards.delete(guard);
      window.removeEventListener("beforeunload", onBeforeUnload);
      document.removeEventListener("click", onClick, true);
    };
  }, [dirty, confirm, router, title, description, confirmLabel, cancelLabel]);
}
