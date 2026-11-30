"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";

/**
 * A thin accent bar that starts the moment an internal link is pressed and
 * completes when the new route commits. App Router has no navigation events,
 * so the start is inferred from clicks and the finish from the URL changing.
 */
export function RouteProgress() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [state, setState] = useState<{ progress: number; visible: boolean }>({
    progress: 0,
    visible: false,
  });
  const timer = useRef<number | undefined>(undefined);
  const safety = useRef<number | undefined>(undefined);
  const active = useRef(false);

  useEffect(() => {
    const clear = () => {
      window.clearInterval(timer.current);
      window.clearTimeout(safety.current);
    };

    const start = () => {
      if (active.current) return;
      active.current = true;
      clear();
      setState({ progress: 0.08, visible: true });
      /* Ease toward 90% and wait there; real completion comes from the URL. */
      timer.current = window.setInterval(() => {
        setState((value) => ({
          visible: true,
          progress: value.progress + (0.9 - value.progress) * 0.09,
        }));
      }, 120);
      /* Never leave a bar hanging if the navigation was cancelled. */
      safety.current = window.setTimeout(() => finish(), 12000);
    };

    const finish = () => {
      if (!active.current) return;
      active.current = false;
      clear();
      setState({ progress: 1, visible: true });
      window.setTimeout(() => setState({ progress: 1, visible: false }), 260);
      window.setTimeout(() => setState({ progress: 0, visible: false }), 560);
    };

    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const anchor = (event.target as Element | null)?.closest?.("a");
      if (!anchor || anchor.target === "_blank" || anchor.hasAttribute("download")) return;
      const href = anchor.getAttribute("href");
      if (!href || href.startsWith("#") || href.startsWith("mailto:")) return;
      const url = new URL(anchor.href, window.location.href);
      if (url.origin !== window.location.origin) return;
      if (url.pathname === window.location.pathname && url.search === window.location.search) return;
      start();
    };

    const onStart = () => start();
    const onFinish = () => finish();

    document.addEventListener("click", onClick, { capture: true });
    window.addEventListener("lk-route-start", onStart);
    window.addEventListener("lk-route-done", onFinish);
    return () => {
      document.removeEventListener("click", onClick, { capture: true });
      window.removeEventListener("lk-route-start", onStart);
      window.removeEventListener("lk-route-done", onFinish);
      clear();
    };
  }, []);

  useEffect(() => {
    window.dispatchEvent(new Event("lk-route-done"));
  }, [pathname, searchParams]);

  return (
    <div className="route-progress" aria-hidden="true">
      <span
        style={{
          transform: `scaleX(${state.progress})`,
          opacity: state.visible ? 1 : 0,
          transition:
            "transform 220ms cubic-bezier(0.22, 1, 0.36, 1), opacity 300ms ease",
        }}
      />
    </div>
  );
}

/** Programmatic navigations (router.push) can announce themselves. */
export function startRouteProgress() {
  window.dispatchEvent(new Event("lk-route-start"));
}
