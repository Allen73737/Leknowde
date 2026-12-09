"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { ChevronDown } from "lucide-react";

import { useReducedMotionSafe } from "@/lib/use-reduced-motion";
import { cn } from "@/lib/format";
import { repoNavGroups, repoNavPrimary } from "@/lib/nav";

/**
 * RepoNav — five permanent tabs plus a grouped overflow menu.
 *
 * Seventeen sections do not belong in one scrolling ribbon. On wide screens the
 * five surfaces people use constantly stay visible and everything else lives in
 * a labelled three-column menu. Below `sm` the ribbon is replaced by a single
 * labelled control that opens the same menu, so no section is hidden behind an
 * invisible horizontal scroll.
 */
export function RepoNav({ repositoryID }: { repositoryID: string }) {
  const pathname = usePathname();
  const base = `/app/repositories/${repositoryID}`;
  const reduce = useReducedMotionSafe();
  const wrap = useRef<HTMLDivElement>(null);
  const activeRef = useRef<HTMLAnchorElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const pendingFocus = useRef<number | null>(null);
  const [open, setOpen] = useState(false);
  const [hovered, setHovered] = useState<string | null>(null);
  const [menuIndex, setMenuIndex] = useState(0);

  const hrefFor = (segment: string) => (segment ? `${base}/${segment}` : base);

  const activePrimary = repoNavPrimary.find((item) => {
    const href = hrefFor(item.segment);
    return item.segment === "" ? pathname === base : pathname === href || pathname.startsWith(`${href}/`);
  });

  const secondary = repoNavGroups.flatMap((group) => group.items);
  const activeSecondary = secondary.find((item) => {
    const href = hrefFor(item.segment);
    return pathname === href || pathname.startsWith(`${href}/`);
  });

  const allSections = [...repoNavPrimary, ...secondary];
  const activeSection = activePrimary ?? activeSecondary;
  const activeIndex = activeSection
    ? allSections.findIndex((item) => item.segment === activeSection.segment)
    : -1;
  const ActiveIcon = activeSection?.icon;
  const activeMenuIndex = activeSecondary
    ? secondary.findIndex((item) => item.segment === activeSecondary.segment)
    : 0;

  function menuLinks(): HTMLAnchorElement[] {
    return Array.from(
      menuRef.current?.querySelectorAll<HTMLAnchorElement>("[data-repo-menu-item]") ?? [],
    );
  }

  function focusMenuItem(index: number) {
    const links = menuLinks();
    if (links.length === 0) return;
    const bounded = ((index % links.length) + links.length) % links.length;
    setMenuIndex(bounded);
    links[bounded]?.focus();
  }

  function openFromTrigger(
    event: ReactKeyboardEvent<HTMLButtonElement> | { currentTarget: HTMLButtonElement },
    focusTarget: number | null,
  ) {
    triggerRef.current = event.currentTarget;
    if (open) {
      if (focusTarget !== null) focusMenuItem(focusTarget);
      return;
    }
    if (focusTarget === null) setMenuIndex(activeMenuIndex >= 0 ? activeMenuIndex : 0);
    pendingFocus.current = focusTarget;
    setOpen(true);
  }

  function onTriggerKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>) {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const start =
      activeMenuIndex >= 0
        ? activeMenuIndex
        : event.key === "ArrowDown"
          ? 0
          : Math.max(0, secondary.length - 1);
    openFromTrigger(event, start);
  }

  function onMenuKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    const links = menuLinks();
    if (links.length === 0) return;
    const current = links.indexOf(document.activeElement as HTMLAnchorElement);
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        focusMenuItem((current < 0 ? menuIndex : current) + 1);
        break;
      case "ArrowUp":
        event.preventDefault();
        focusMenuItem((current < 0 ? menuIndex : current) - 1);
        break;
      case "Home":
        event.preventDefault();
        focusMenuItem(0);
        break;
      case "End":
        event.preventDefault();
        focusMenuItem(links.length - 1);
        break;
      case "Escape":
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
        break;
      case "Tab":
        setOpen(false);
        break;
      default:
        break;
    }
  }

  useEffect(() => {
    setOpen(false);
  }, [pathname]);

  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [pathname]);

  useEffect(() => {
    if (!open || pendingFocus.current === null) return;
    const index = pendingFocus.current;
    pendingFocus.current = null;
    const handle = window.requestAnimationFrame(() => focusMenuItem(index));
    return () => window.cancelAnimationFrame(handle);
    // focusMenuItem reads the live menu DOM through a ref.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: MouseEvent) => {
      if (!wrap.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={wrap} className="relative">
      {/* Mobile: one labelled control opens the full grouped menu. */}
      <div className="flex items-stretch border-b border-line sm:hidden">
        <button
          type="button"
          onClick={(event) => {
            if (open) setOpen(false);
            else openFromTrigger(event, null);
          }}
          onKeyDown={onTriggerKeyDown}
          aria-expanded={open}
          aria-controls="repo-section-menu"
          aria-label="Repository sections"
          className="flex min-w-0 flex-1 items-center gap-2 px-3 py-2.5 text-left text-[0.8125rem] font-medium text-ink"
        >
          {ActiveIcon ? <ActiveIcon className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" /> : null}
          <span className="min-w-0 truncate">{activeSection?.label ?? "Sections"}</span>
          {activeIndex >= 0 ? (
            <span className="shrink-0 font-mono text-[0.75rem] text-faint">
              {String(activeIndex + 1).padStart(2, "0")}/{String(allSections.length).padStart(2, "0")}
            </span>
          ) : null}
          <span className="ml-auto flex shrink-0 items-center gap-1 text-[0.75rem] text-faint">
            All sections
            <ChevronDown
              className={cn("h-3.5 w-3.5 transition-transform duration-200", open && "rotate-180")}
              aria-hidden="true"
            />
          </span>
        </button>
      </div>

      <nav aria-label="Repository sections" className="hidden items-stretch border-b border-line sm:flex">
        <div
          className="no-scrollbar -mb-px flex flex-1 items-stretch gap-0.5 overflow-x-auto"
          onMouseLeave={() => setHovered(null)}
        >
          {repoNavPrimary.map((item, index) => {
            const href = hrefFor(item.segment);
            const active = activePrimary?.segment === item.segment;
            return (
              <Link
                key={item.segment || "overview"}
                href={href}
                ref={active ? activeRef : undefined}
                title={`${item.description} · press ${index + 1}`}
                aria-current={active ? "page" : undefined}
                onMouseEnter={() => setHovered(item.segment || "overview")}
                onFocus={() => setHovered(item.segment || "overview")}
                className={cn(
                  "group relative flex shrink-0 items-center gap-2 px-3 pb-2.5 pt-2 text-[0.8125rem] font-medium transition-colors duration-150",
                  active ? "text-ink" : "text-muted hover:text-ink",
                )}
              >
                {hovered === (item.segment || "overview") ? (
                  <motion.span
                    layoutId={reduce ? undefined : "repo-nav-hover"}
                    transition={{ type: "spring", stiffness: 520, damping: 42 }}
                    className="absolute inset-x-0.5 bottom-1.5 top-1 rounded-[6px] bg-raised/60"
                    aria-hidden="true"
                  />
                ) : null}
                <item.icon
                  className={cn(
                    "relative h-3.5 w-3.5 shrink-0 transition-colors duration-150",
                    active ? "text-accent" : "text-faint group-hover:text-muted",
                  )}
                  aria-hidden="true"
                />
                <span className="relative whitespace-nowrap">{item.label}</span>
                <kbd
                  aria-hidden="true"
                  className="relative hidden h-4 min-w-[1rem] items-center justify-center rounded-[3px] border border-line px-1 font-mono text-[0.75rem] leading-none text-faint opacity-0 transition-opacity duration-150 group-hover:opacity-100 xl:inline-flex"
                >
                  {index + 1}
                </kbd>
                {active ? (
                  <motion.span
                    layoutId={reduce ? undefined : "repo-nav-underline"}
                    transition={{ type: "spring", stiffness: 520, damping: 44 }}
                    className="absolute inset-x-1 -bottom-px h-[2px] rounded-full bg-accent"
                    aria-hidden="true"
                  />
                ) : null}
              </Link>
            );
          })}
        </div>

        <div className="relative z-10 -mb-px flex shrink-0 items-stretch border-l border-line pl-1">
          <button
            type="button"
            onClick={(event) => {
              if (open) setOpen(false);
              else openFromTrigger(event, null);
            }}
            onKeyDown={onTriggerKeyDown}
            aria-expanded={open}
            aria-controls="repo-section-menu"
            className={cn(
              "group relative flex items-center gap-1.5 rounded-t-[6px] px-3 pb-2.5 pt-2 text-[0.8125rem] font-medium transition-colors duration-150",
              activeSecondary || open ? "text-ink" : "text-muted hover:bg-raised/40 hover:text-ink",
            )}
          >
            <span className="whitespace-nowrap">{activeSecondary?.label ?? "More"}</span>
            <ChevronDown
              className={cn(
                "h-3.5 w-3.5 shrink-0 text-faint transition-transform duration-200",
                open && "rotate-180",
              )}
              aria-hidden="true"
            />
            {activeSecondary ? (
              <motion.span
                layoutId={reduce ? undefined : "repo-nav-underline"}
                transition={{ type: "spring", stiffness: 520, damping: 44 }}
                className="absolute inset-x-1 -bottom-px h-[2px] rounded-full bg-accent"
                aria-hidden="true"
              />
            ) : null}
          </button>
        </div>
      </nav>

      <AnimatePresence>
        {open ? (
          <motion.div
            ref={menuRef}
            id="repo-section-menu"
            onKeyDown={onMenuKeyDown}
            initial={reduce ? { opacity: 0 } : { opacity: 0, y: -6, scale: 0.985 }}
            animate={reduce ? { opacity: 1 } : { opacity: 1, y: 0, scale: 1 }}
            exit={reduce ? { opacity: 0 } : { opacity: 0, y: -4, scale: 0.99 }}
            transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
            style={{ transformOrigin: "top right" }}
            className="glass-strong edge-light absolute right-0 top-full z-50 mt-1.5 w-[min(52rem,calc(100vw-2rem))] overflow-hidden rounded-[12px] border border-line-strong shadow-pop"
            role="group"
            aria-label="Repository sections"
          >
            <div className="flex items-center justify-between border-b border-line bg-shell/60 px-4 py-2">
              <p className="meta-label">All surfaces</p>
              <p className="hidden font-mono text-[0.75rem] text-faint sm:block">
                arrow keys move · Esc closes
              </p>
              <p className="font-mono text-[0.75rem] text-faint">{allSections.length} views</p>
            </div>
            <div className="stagger grid max-h-[min(70vh,calc(100dvh-9rem))] gap-x-2 gap-y-1 overflow-y-auto p-2 sm:grid-cols-2 xl:grid-cols-3">
              {repoNavGroups.map((group, groupIndex) => (
                <div key={group.label} className="min-w-0 p-1">
                  <p className="flex items-baseline gap-2 px-2 pb-1.5 pt-1">
                    <span className="font-mono text-[0.75rem] text-faint">
                      {String(groupIndex + 1).padStart(2, "0")}
                    </span>
                    <span className="meta-label">{group.label}</span>
                  </p>
                  <div className="space-y-0.5">
                    {group.items.map((item) => {
                      const href = hrefFor(item.segment);
                      const active = activeSecondary?.segment === item.segment;
                      const flatIndex = secondary.findIndex((entry) => entry.segment === item.segment);
                      const Icon = item.icon;
                      return (
                        <Link
                          key={item.segment}
                          href={href}
                          data-repo-menu-item
                          tabIndex={flatIndex === menuIndex ? 0 : -1}
                          onFocus={() => setMenuIndex(flatIndex)}
                          aria-current={active ? "page" : undefined}
                          onClick={() => setOpen(false)}
                          className={cn(
                            "group flex items-start gap-2 rounded-[6px] border px-2 py-1.5 transition-colors duration-150",
                            active
                              ? "border-line bg-raised text-ink"
                              : "border-transparent text-muted hover:bg-raised/55 hover:text-ink",
                          )}
                        >
                          <span
                            className={cn(
                              "mt-px grid h-6 w-6 shrink-0 place-items-center rounded-[5px] border transition-colors duration-150",
                              active
                                ? "border-accent/30 bg-accent/10"
                                : "border-line bg-shell group-hover:border-line-strong",
                            )}
                          >
                            <Icon
                              className={cn(
                                "h-3.5 w-3.5",
                                active ? "text-accent" : "text-faint group-hover:text-accent",
                              )}
                              aria-hidden="true"
                            />
                          </span>
                          <span className="min-w-0">
                            <span className="block truncate text-[0.8125rem] font-medium">
                              {item.label}
                            </span>
                            <span className="mt-0.5 block truncate text-[0.75rem] leading-snug text-faint">
                              {item.description}
                            </span>
                          </span>
                        </Link>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
