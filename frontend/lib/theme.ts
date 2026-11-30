"use client";

export type Theme = "dark" | "light";

type ViewTransitionDocument = Document & {
  startViewTransition?: (update: () => void) => { ready: Promise<void> };
};

export function currentTheme(): Theme {
  return document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark";
}

function commit(theme: Theme) {
  document.documentElement.setAttribute("data-theme", theme);
  try {
    localStorage.setItem("lk-theme", theme);
  } catch {
    /* storage may be unavailable */
  }
  window.dispatchEvent(new CustomEvent("lk-theme", { detail: theme }));
}

/**
 * Switch theme with a circular reveal that grows from `origin` (usually the
 * control that was pressed). Browsers without the View Transitions API, and
 * visitors who prefer reduced motion, get an instant swap instead.
 */
export function applyTheme(theme: Theme, origin?: { x: number; y: number }) {
  const doc = document as ViewTransitionDocument;
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (!doc.startViewTransition || reduce) {
    commit(theme);
    return;
  }

  const x = origin?.x ?? window.innerWidth - 80;
  const y = origin?.y ?? 28;
  const radius = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y));

  document.documentElement.classList.add("theme-transition");
  const transition = doc.startViewTransition(() => commit(theme));
  transition.ready
    .then(() => {
      document.documentElement.animate(
        {
          clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`],
        },
        {
          duration: 560,
          easing: "cubic-bezier(0.22, 1, 0.36, 1)",
          pseudoElement: "::view-transition-new(root)",
        },
      );
    })
    .catch(() => undefined)
    .finally(() => {
      window.setTimeout(() => document.documentElement.classList.remove("theme-transition"), 600);
    });
}

export function toggleTheme(origin?: { x: number; y: number }): Theme {
  const next: Theme = currentTheme() === "light" ? "dark" : "light";
  applyTheme(next, origin);
  return next;
}

export function centerOf(element: Element | null): { x: number; y: number } | undefined {
  if (!element) return undefined;
  const rect = element.getBoundingClientRect();
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
}
