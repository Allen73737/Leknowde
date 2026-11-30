"use client";

import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { useReducedMotionSafe } from "@/lib/use-reduced-motion";
import { Moon, Sun } from "lucide-react";

import { centerOf, currentTheme, toggleTheme, type Theme } from "@/lib/theme";

export function ThemeToggle({ className = "" }: { className?: string }) {
  const [theme, setTheme] = useState<Theme>("dark");
  const reduce = useReducedMotionSafe();
  const ref = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    setTheme(currentTheme());
    /* The palette and shortcuts can switch theme too; stay in sync. */
    const onChange = (event: Event) => setTheme((event as CustomEvent<Theme>).detail);
    window.addEventListener("lk-theme", onChange);
    return () => window.removeEventListener("lk-theme", onChange);
  }, []);

  return (
    <button
      ref={ref}
      type="button"
      onClick={() => setTheme(toggleTheme(centerOf(ref.current)))}
      aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} theme`}
      title={`Switch to ${theme === "dark" ? "light" : "dark"} theme`}
      className={`press relative inline-flex h-8 w-8 items-center justify-center overflow-hidden rounded-[6px] border border-transparent text-muted transition-colors duration-150 ease-smooth hover:bg-raised hover:text-ink ${className}`}
    >
      <AnimatePresence initial={false} mode="wait">
        <motion.span
          key={theme}
          initial={reduce ? false : { opacity: 0, rotate: -90, scale: 0.6 }}
          animate={{ opacity: 1, rotate: 0, scale: 1 }}
          exit={reduce ? undefined : { opacity: 0, rotate: 90, scale: 0.6 }}
          transition={{ duration: 0.26, ease: [0.16, 1, 0.3, 1] }}
          className="flex items-center justify-center"
        >
          {theme === "dark" ? (
            <Sun className="h-[1.125rem] w-[1.125rem]" aria-hidden="true" />
          ) : (
            <Moon className="h-[1.125rem] w-[1.125rem]" aria-hidden="true" />
          )}
        </motion.span>
      </AnimatePresence>
    </button>
  );
}
