"use client";

import { useEffect, useRef, useState } from "react";

import { useReducedMotionSafe } from "@/lib/use-reduced-motion";

/**
 * Counts a pre-formatted figure up from zero the first time it scrolls into
 * view. The text keeps its original shape ("1,284", "42%", "3.2k"): only the
 * numeric run is interpolated, so formatting stays the server's decision.
 * Server render and screen readers always get the final value.
 */
export function AnimatedNumber({ value, duration = 900 }: { value: string; duration?: number }) {
  const reduce = useReducedMotionSafe();
  const ref = useRef<HTMLSpanElement>(null);
  const [display, setDisplay] = useState(value);

  const match = value.match(/^(\D*)(\d[\d,]*(?:\.\d+)?)(.*)$/);

  useEffect(() => {
    setDisplay(value);
    if (reduce || !match || !ref.current) return;
    const [, prefix = "", numeric = "", suffix = ""] = match;
    const target = Number(numeric.replace(/,/g, ""));
    if (!Number.isFinite(target) || target === 0) return;
    const decimals = numeric.includes(".") ? (numeric.split(".")[1] ?? "").length : 0;
    const grouped = numeric.includes(",");
    const pad = !grouped && !decimals && numeric.startsWith("0") ? numeric.length : 0;

    const render = (current: number) => {
      let text = decimals
        ? current.toFixed(decimals)
        : grouped
          ? Math.round(current).toLocaleString("en-US")
          : String(Math.round(current));
      if (pad) text = text.padStart(pad, "0");
      return `${prefix}${text}${suffix}`;
    };

    let frame = 0;
    let started = false;
    const node = ref.current;
    const observer = new IntersectionObserver(
      (entries) => {
        if (started || !entries.some((entry) => entry.isIntersecting)) return;
        started = true;
        observer.disconnect();
        const begin = performance.now();
        const tick = (now: number) => {
          const t = Math.min(1, (now - begin) / duration);
          const eased = 1 - Math.pow(1 - t, 4);
          setDisplay(render(target * eased));
          if (t < 1) frame = window.requestAnimationFrame(tick);
        };
        setDisplay(render(0));
        frame = window.requestAnimationFrame(tick);
      },
      { threshold: 0.4 },
    );
    observer.observe(node);
    return () => {
      observer.disconnect();
      window.cancelAnimationFrame(frame);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, reduce, duration]);

  return (
    <span ref={ref}>
      <span aria-hidden="true">{display}</span>
      <span className="sr-only">{value}</span>
    </span>
  );
}
