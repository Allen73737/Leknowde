"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { useReducedMotionSafe } from "@/lib/use-reduced-motion";
import {
  Bell,
  ChevronRight,
  ChevronsUpDown,
  Command,
  Keyboard,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Search,
  X,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";

import { Logo } from "@/components/brand/logo";
import { ThemeToggle } from "@/components/theme-toggle";
import { CommandPalette } from "@/components/app/command-palette";
import { KeyboardLayer } from "@/components/app/keyboard-layer";
import { UserMenu } from "@/components/app/user-menu";
import { RouteProgress } from "@/components/motion/route-progress";
import { ConfirmProvider } from "@/components/ui/confirm";
import { StepUpProvider } from "@/components/ui/step-up";
import { ToastProvider } from "@/components/ui/toast";
import { accountNav, primaryNav } from "@/lib/nav";
import { cn, initials, plural } from "@/lib/format";
import type { MeResponse, MetaResponse, Workspace } from "@/lib/types";

const crumbLabels: Record<string, string> = {
  app: "Dashboard",
  workspaces: "Workspaces",
  repositories: "Repositories",
  notifications: "Notifications",
  integrations: "Integrations",
  settings: "Settings",
  audit: "Audit log",
  explorer: "Code viewer",
  explain: "Code explainer",
};

function Breadcrumbs({ pathname }: { pathname: string }) {
  const parts = pathname.split("/").filter(Boolean);
  const crumbs = parts.map((part, index) => {
    const href = `/${parts.slice(0, index + 1).join("/")}`;
    const label = crumbLabels[part] ?? (part.length > 22 ? "Repository" : part.replace(/-/g, " "));
    return { href, label };
  });

  return (
    <nav
      aria-label="Breadcrumb"
      className="hidden min-w-0 items-center gap-1 text-[0.8125rem] text-faint sm:flex"
    >
      {crumbs.map((crumb, index) => {
        const isLast = index === crumbs.length - 1;
        return (
          <span key={crumb.href} className="flex min-w-0 items-center gap-1">
            {index > 0 ? (
              <ChevronRight className="h-3 w-3 shrink-0 text-line-strong" aria-hidden="true" />
            ) : null}
            {isLast ? (
              <span className="truncate font-medium capitalize text-ink">{crumb.label}</span>
            ) : (
              <Link
                href={crumb.href}
                className="truncate capitalize transition-colors duration-150 hover:text-ink"
              >
                {crumb.label}
              </Link>
            )}
          </span>
        );
      })}
    </nav>
  );
}

function NavLink({
  href,
  label,
  icon: Icon,
  active,
  badge,
  layoutId,
}: {
  href: string;
  label: string;
  icon: LucideIcon;
  active: boolean;
  badge?: number;
  layoutId: string;
}) {
  const reduce = useReducedMotionSafe();
  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      data-tip={label}
      data-tip-side="right"
      className={cn(
        "rail-center tap-target group relative flex items-center justify-between gap-2 rounded-[6px] border px-2.5 py-2 text-[0.8125rem] font-medium transition-colors duration-150",
        active ? "text-ink" : "border-transparent text-muted hover:text-ink",
      )}
    >
      {active ? (
        <motion.span
          layoutId={reduce ? undefined : layoutId}
          transition={{ type: "spring", stiffness: 480, damping: 42 }}
          className="absolute inset-0 rounded-[6px] border border-line bg-raised shadow-[inset_0_1px_0_rgb(255_255_255/0.04)]"
          aria-hidden="true"
        >
          <span className="absolute left-0 top-1/2 h-4 w-[2px] -translate-y-1/2 rounded-r-full bg-accent" />
        </motion.span>
      ) : (
        <span
          aria-hidden="true"
          className="absolute inset-0 rounded-[6px] bg-raised/0 transition-colors duration-150 group-hover:bg-raised/55"
        />
      )}
      <span className="relative flex min-w-0 items-center gap-2.5">
        <Icon
          className={cn(
            "h-4 w-4 shrink-0 transition-colors duration-150",
            active ? "text-accent" : "text-faint group-hover:text-muted",
          )}
          aria-hidden="true"
        />
        <span className="rail-hide truncate">{label}</span>
      </span>
      {badge && badge > 0 ? (
        <>
          <span className="rail-hide relative shrink-0 rounded-[4px] border border-accent/35 bg-accent/10 px-1.5 py-0.5 tabular text-[0.75rem] font-medium leading-none text-accent">
            {badge}
          </span>
          <span
            aria-hidden="true"
            className="rail-only absolute right-2 top-1.5 h-1.5 w-1.5 rounded-full bg-accent ring-2 ring-shell"
          />
        </>
      ) : null}
    </Link>
  );
}

function NavGroupLabel({ children, aside }: { children: string; aside?: string }) {
  return (
    <div className="rail-hide mb-1.5 flex items-baseline justify-between px-2.5">
      <p className="meta-label">{children}</p>
      {aside ? <span className="font-mono text-[0.75rem] text-faint">{aside}</span> : null}
    </div>
  );
}

function SidebarBody({
  me,
  workspaces,
  unread,
  pathname,
  meta,
  onNavigate,
  onClose,
  onOpenPalette,
  onToggleRail,
  layoutPrefix,
}: {
  me: MeResponse;
  workspaces: Workspace[];
  unread: number;
  pathname: string;
  meta?: MetaResponse | null;
  onNavigate?: () => void;
  onClose?: () => void;
  onOpenPalette: () => void;
  onToggleRail?: () => void;
  layoutPrefix: string;
}) {
  const org = "name" in me.organization ? me.organization.name : "Organization";
  const workspaceCount = workspaces.length;
  const repositoryCount = workspaces.reduce((total, workspace) => total + workspace.repository_count, 0);
  const workspaceLabel =
    workspaceCount === 0
      ? "No workspace"
      : workspaceCount === 1
        ? workspaces[0]?.name ?? "Workspace"
        : "All workspaces";
  const workspaceMeta =
    workspaceCount === 0
      ? "Create one to begin"
      : workspaceCount === 1
        ? plural(repositoryCount, "repository", "repositories")
        : `${plural(repositoryCount, "repository", "repositories")} · ${plural(workspaceCount, "workspace")}`;
  const orgLooksLikeEmail = org.includes("@");
  const apiOnline = Boolean(meta);
  const aiOnline = Boolean(meta?.ai_service?.status && meta.ai_service.status !== "unavailable");

  return (
    <div className="relative flex h-full flex-col overflow-hidden border-r border-line bg-shell">
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-px bg-accent/25"
      />
      <div className="rail-center relative flex h-16 shrink-0 items-center justify-between gap-2 border-b border-line px-4">
        <Link href="/app" aria-label="LeKnowde dashboard" className="focus-ring rounded-[6px]">
          <span className="rail-hide">
            <Logo size={24} />
          </span>
          <span className="rail-only">
            <Logo size={26} showWordmark={false} />
          </span>
        </Link>
        {onClose ? (
          <button
            type="button"
            onClick={onClose}
            className="tap-target inline-flex h-8 w-8 items-center justify-center rounded-[6px] text-faint transition-colors hover:bg-raised hover:text-ink lg:hidden"
            aria-label="Close navigation"
          >
            <X className="h-4 w-4" />
          </button>
        ) : onToggleRail ? (
          <button
            type="button"
            onClick={onToggleRail}
            aria-label="Collapse sidebar"
            title="Collapse sidebar ( [ )"
            className="rail-hide press inline-flex h-7 w-7 items-center justify-center rounded-[6px] text-faint transition-colors hover:bg-raised hover:text-ink"
          >
            <PanelLeftClose className="h-4 w-4" aria-hidden="true" />
          </button>
        ) : (
          <span className="chip">v1</span>
        )}
      </div>

      <div className="relative shrink-0 px-2.5 pt-2.5">
        <Link
          href="/app/workspaces"
          onClick={onNavigate}
          title={orgLooksLikeEmail ? workspaceLabel : org}
          className="rail-center tap-target group flex items-center gap-2.5 rounded-[8px] border border-line bg-canvas/80 px-2.5 py-2 shadow-[inset_0_1px_0_rgb(255_255_255/0.03)] transition-[border-color,box-shadow] duration-200 hover:border-line-strong hover:shadow-card"
        >
          <span className="grid h-8 w-8 shrink-0 place-items-center rounded-[6px] border border-accent/25 bg-accent/15 text-[0.75rem] font-semibold text-accent shadow-[inset_0_1px_0_rgb(255_255_255/0.08)]">
            {initials(workspaceLabel)}
          </span>
          <span className="rail-hide min-w-0 flex-1">
            <span className="block truncate text-[0.8125rem] font-semibold leading-tight text-ink">
              {workspaceLabel}
            </span>
            <span className="mt-0.5 block truncate text-[0.75rem] leading-tight text-muted">{workspaceMeta}</span>
          </span>
          <ChevronsUpDown className="rail-hide h-3.5 w-3.5 shrink-0 text-faint transition-colors group-hover:text-muted" aria-hidden="true" />
        </Link>
      </div>

      <nav className="no-scrollbar relative flex-1 overflow-y-auto px-2 py-3" aria-label="Main">
        <NavGroupLabel aside={String(workspaceCount).padStart(2, "0")}>Workspace</NavGroupLabel>
        <div className="space-y-0.5">
          {primaryNav.map((item) => {
            const active =
              item.href === "/app" ? pathname === "/app" : pathname.startsWith(item.href);
            return (
              <div key={item.href} onClick={onNavigate}>
                <NavLink
                  href={item.href}
                  label={item.label}
                  icon={item.icon}
                  active={active}
                  layoutId={`${layoutPrefix}-main`}
                />
              </div>
            );
          })}
        </div>

        <div className="rail-hide mt-5">
          <div className="mb-1.5 flex items-center justify-between px-2.5">
            <p className="meta-label">Spaces</p>
            <Link
              href="/app/workspaces"
              onClick={onNavigate}
              className="rounded-[4px] p-0.5 text-faint transition-colors hover:bg-raised hover:text-ink"
              aria-label="Create or manage workspaces"
            >
              <Plus className="h-3.5 w-3.5" />
            </Link>
          </div>
          <div className="space-y-0.5">
            {workspaces.slice(0, 4).map((workspace) => (
              <Link
                key={workspace.id}
                href={`/app/repositories?workspace=${workspace.id}`}
                onClick={onNavigate}
                className="tap-target group flex items-center justify-between gap-2 rounded-[6px] px-2.5 py-[5px] text-[0.8125rem] text-muted transition-colors duration-150 hover:bg-raised/55 hover:text-ink"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <span
                    aria-hidden="true"
                    className="h-1.5 w-1.5 shrink-0 rounded-[2px] bg-line-strong transition-colors group-hover:bg-accent"
                  />
                  <span className="truncate">{workspace.name}</span>
                </span>
                <span className="shrink-0 tabular font-mono text-[0.75rem] text-faint">
                  {workspace.repository_count}
                </span>
              </Link>
            ))}
            {workspaces.length === 0 ? (
              <p className="px-2.5 py-1 text-[0.8125rem] text-faint">No workspaces yet.</p>
            ) : (
              <Link
                href="/app/workspaces"
                onClick={onNavigate}
                className="flex items-center justify-between gap-2 rounded-[6px] px-2.5 py-1.5 text-[0.75rem] text-faint transition-colors duration-150 hover:bg-raised/55 hover:text-ink"
              >
                Manage workspaces
                <ChevronRight className="h-3 w-3" aria-hidden="true" />
              </Link>
            )}
          </div>
        </div>

        <div className="mt-5 border-t border-line pt-4">
          <NavGroupLabel>Account</NavGroupLabel>
          <div className="space-y-0.5">
            {accountNav.map((item) => {
              const active = pathname.startsWith(item.href);
              return (
                <div key={item.href} onClick={onNavigate}>
                  <NavLink
                    href={item.href}
                    label={item.label}
                    icon={item.icon}
                    active={active}
                    badge={item.href === "/app/notifications" ? unread : undefined}
                    layoutId={`${layoutPrefix}-account`}
                  />
                </div>
              );
            })}
          </div>
        </div>
      </nav>

      <div className="relative shrink-0 space-y-2 border-t border-line p-2.5">
        <button
          type="button"
          onClick={onOpenPalette}
          data-tip="Search  ⌘K"
          data-tip-side="right"
          className="rail-center group flex w-full items-center gap-2 rounded-[6px] border border-line bg-canvas/80 px-2.5 py-2 text-left transition-[border-color,box-shadow] duration-200 hover:border-line-strong hover:shadow-card"
        >
          <Command className="h-4 w-4 shrink-0 text-faint transition-colors group-hover:text-accent" aria-hidden="true" />
          <span className="rail-hide min-w-0 flex-1 truncate text-[0.8125rem] text-muted">Search everything</span>
          <span className="rail-hide kbd">⌘K</span>
        </button>
        {onToggleRail ? (
          <button
            type="button"
            onClick={onToggleRail}
            aria-label="Expand sidebar"
            data-tip="Expand  ["
            data-tip-side="right"
            className="rail-only press h-8 w-full items-center justify-center rounded-[6px] text-faint transition-colors hover:bg-raised hover:text-ink"
          >
            <PanelLeftOpen className="h-4 w-4" aria-hidden="true" />
          </button>
        ) : null}
        <div className="rail-center flex items-center justify-between px-1 font-mono text-[0.75rem] text-faint">
          <span className="inline-flex items-center gap-1.5" title={apiOnline ? "API online" : "API unreachable"}>
            <span
              aria-hidden="true"
              className={cn("h-1.5 w-1.5 rounded-full", apiOnline ? "live-dot bg-success" : "bg-danger")}
            />
            <span className="rail-hide">API</span>
          </span>
          <span className="rail-hide inline-flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className={cn("h-1.5 w-1.5 rounded-full", aiOnline ? "live-dot bg-success" : "bg-warning")}
            />
            {aiOnline ? "AI linked" : "AI offline"}
          </span>
          <button
            type="button"
            onClick={() => window.dispatchEvent(new Event("lk-shortcuts"))}
            aria-label="Keyboard shortcuts"
            title="Keyboard shortcuts ( ? )"
            className="rail-hide inline-flex h-5 w-5 items-center justify-center rounded-[4px] text-faint transition-colors hover:bg-raised hover:text-ink"
          >
            <Keyboard className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  );
}

export function AppShell({
  me,
  workspaces,
  unread,
  meta,
  children,
}: {
  me: MeResponse;
  workspaces: Workspace[];
  unread: number;
  meta?: MetaResponse | null;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const [pressure, setPressure] = useState<{ status: number; until: number } | null>(null);
  const drawerRef = useRef<HTMLElement>(null);
  const reduce = useReducedMotionSafe();

  const toggleRail = useCallback(() => {
    const root = document.documentElement;
    const collapsed = root.getAttribute("data-sidebar") === "collapsed";
    if (collapsed) root.removeAttribute("data-sidebar");
    else root.setAttribute("data-sidebar", "collapsed");
    try {
      localStorage.setItem("lk-sidebar", collapsed ? "expanded" : "collapsed");
    } catch {
      /* storage may be unavailable */
    }
  }, []);
  const openPalette = useCallback(() => setPaletteOpen(true), []);

  useEffect(() => {
    setMobileOpen(false);
  }, [pathname]);

  /*
   * A 429 or 503 from any widget is a workspace-wide condition. One strip
   * explains it and clears itself, instead of every card repeating an error.
   */
  useEffect(() => {
    const onPressure = (event: Event) => {
      const detail = (event as CustomEvent<{ status?: number }>).detail;
      const status = detail?.status === 503 ? 503 : 429;
      setPressure({ status, until: Date.now() + 12000 });
    };
    window.addEventListener("lk:service-pressure", onPressure);
    return () => window.removeEventListener("lk:service-pressure", onPressure);
  }, []);

  useEffect(() => {
    if (!pressure) return;
    const timer = window.setTimeout(() => setPressure(null), Math.max(0, pressure.until - Date.now()));
    return () => window.clearTimeout(timer);
  }, [pressure]);

  /*
   * Unify theme and density with the account. The inline boot script can only
   * read localStorage, so on a device that has never stored a choice the
   * account preference is applied here once and then persisted locally.
   */
  useEffect(() => {
    const root = document.documentElement;
    try {
      if (!localStorage.getItem("lk-theme")) {
        const preferred = me.preferences?.theme;
        if (preferred === "light" || preferred === "dark") {
          root.setAttribute("data-theme", preferred);
          localStorage.setItem("lk-theme", preferred);
        } else if (preferred === "system") {
          const resolved = window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
          root.setAttribute("data-theme", resolved);
        }
      }
      if (!localStorage.getItem("lk-density") && me.preferences?.density) {
        root.setAttribute("data-density", me.preferences.density);
        localStorage.setItem("lk-density", me.preferences.density);
      }
    } catch {
      /* storage may be unavailable */
    }
    // Runs once per mount; later changes are written by the settings form.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 4);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPaletteOpen((value) => !value);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    if (!mobileOpen) return;
    const previous = document.activeElement as HTMLElement | null;
    document.body.style.overflow = "hidden";

    const focusables = () =>
      Array.from(
        drawerRef.current?.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ) ?? [],
      );

    const first = focusables()[0];
    first?.focus();

    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMobileOpen(false);
        return;
      }
      if (event.key !== "Tab") return;
      const items = focusables();
      const firstItem = items[0];
      const lastItem = items[items.length - 1];
      if (!firstItem || !lastItem) return;
      if (event.shiftKey && document.activeElement === firstItem) {
        event.preventDefault();
        lastItem.focus();
      } else if (!event.shiftKey && document.activeElement === lastItem) {
        event.preventDefault();
        firstItem.focus();
      }
    };

    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = "";
      window.removeEventListener("keydown", onKey);
      previous?.focus();
    };
  }, [mobileOpen]);

  const workspaceLabel =
    workspaces.length === 0
      ? "No workspace"
      : workspaces.length === 1
        ? workspaces[0]?.name ?? "Workspace"
        : "All workspaces";

  return (
    <ToastProvider>
    <ConfirmProvider>
    <StepUpProvider>
    <div className="relative min-h-screen">
      <a
        href="#main"
        className="sr-only rounded-[6px] border border-line-strong bg-surface px-3 py-2 text-[0.8125rem] font-medium text-ink focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[70] focus:outline-none focus:ring-2 focus:ring-accent/40"
      >
        Skip to content
      </a>
      <Suspense fallback={null}>
        <RouteProgress />
      </Suspense>
      <KeyboardLayer onPalette={openPalette} onToggleSidebar={toggleRail} />
      <CommandPalette workspaces={workspaces} open={paletteOpen} onOpenChange={setPaletteOpen} />
      <aside className="rail rail-width fixed inset-y-0 left-0 z-40 hidden lg:block">
        <SidebarBody
          me={me}
          workspaces={workspaces}
          unread={unread}
          pathname={pathname}
          meta={meta}
          onOpenPalette={openPalette}
          onToggleRail={toggleRail}
          layoutPrefix="desktop"
        />
      </aside>

      <AnimatePresence>
        {mobileOpen ? (
          <div className="fixed inset-0 z-50 lg:hidden">
            <motion.div
              className="absolute inset-0 bg-black/65"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.2 }}
              onClick={() => setMobileOpen(false)}
              aria-hidden="true"
            />
            <motion.aside
              ref={drawerRef}
              className="absolute inset-y-0 left-0 w-[16.5rem]"
              initial={reduce ? { opacity: 1 } : { x: "-100%" }}
              animate={reduce ? { opacity: 1 } : { x: 0 }}
              exit={reduce ? { opacity: 0 } : { x: "-100%" }}
              transition={{ type: "spring", stiffness: 380, damping: 38 }}
              role="dialog"
              aria-modal="true"
              aria-label="Navigation"
            >
              <SidebarBody
                me={me}
                workspaces={workspaces}
                unread={unread}
                pathname={pathname}
                meta={meta}
                onNavigate={() => setMobileOpen(false)}
                onClose={() => setMobileOpen(false)}
                onOpenPalette={() => {
                  setMobileOpen(false);
                  setPaletteOpen(true);
                }}
                layoutPrefix="mobile"
              />
            </motion.aside>
          </div>
        ) : null}
      </AnimatePresence>

      <div className="rail-offset">
        <header
          className={cn(
            "glass sticky top-0 z-30 border-b transition-[border-color,box-shadow] duration-300",
            scrolled ? "border-line shadow-[0_10px_30px_-24px_rgb(0_0_0/0.6)]" : "border-line",
          )}
        >
          <div className="mx-auto flex h-16 w-full max-w-[112rem] items-center gap-3 px-4 sm:px-6 lg:px-8">
            <div className="flex min-w-0 items-center gap-2">
              <button
                type="button"
                onClick={() => setMobileOpen(true)}
                aria-label="Open navigation"
                className="tap-target inline-flex h-8 w-8 items-center justify-center rounded-[6px] border border-line text-muted transition-colors duration-150 hover:border-line-strong hover:text-ink lg:hidden"
              >
                <Menu className="h-4 w-4" />
              </button>
              <Link
                href="/app/workspaces"
                className="tap-target flex min-w-0 items-center gap-1.5 rounded-[6px] px-1 text-[0.8125rem] font-medium text-muted transition-colors hover:text-ink sm:hidden"
              >
                <span className="grid h-5 w-5 shrink-0 place-items-center rounded-[4px] border border-line bg-shell text-[0.75rem] font-semibold text-accent">
                  {initials(workspaceLabel)}
                </span>
                <span className="max-w-[8.5rem] truncate">{workspaceLabel}</span>
              </Link>
              <Breadcrumbs pathname={pathname} />
            </div>

            <div className="hidden flex-1 justify-center md:flex">
              <button
                type="button"
                onClick={() => setPaletteOpen(true)}
                className="group flex h-9 w-full max-w-lg items-center gap-2.5 rounded-[7px] border border-line bg-shell/70 px-3 text-left shadow-[inset_0_1px_0_rgb(255_255_255/0.03)] transition-[border-color,box-shadow,background-color] duration-200 hover:border-line-strong hover:bg-shell hover:shadow-card"
              >
                <Search className="h-4 w-4 shrink-0 text-faint transition-colors group-hover:text-accent" aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate text-[0.8125rem] text-muted">
                  Search, jump or run a command
                </span>
                <span className="kbd">⌘K</span>
              </button>
            </div>

            <div className="ml-auto flex items-center gap-0.5">
              <button
                type="button"
                onClick={() => setPaletteOpen(true)}
                aria-label="Search"
                className="tap-target inline-flex h-8 w-8 items-center justify-center rounded-[6px] text-muted transition-colors duration-150 hover:bg-raised hover:text-ink md:hidden"
              >
                <Search className="h-4 w-4" />
              </button>
              <Link
                href="/app/notifications"
                aria-label={`Notifications${unread ? `, ${unread} unread` : ""}`}
                className="tap-target relative inline-flex h-8 w-8 items-center justify-center rounded-[6px] text-muted transition-colors duration-150 hover:bg-raised hover:text-ink"
              >
                <Bell className="h-4 w-4" />
                {unread > 0 ? (
                  <span className="live-dot absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-accent ring-2 ring-canvas" />
                ) : null}
              </Link>
              <ThemeToggle />
              <div className="mx-1 hidden h-5 w-px bg-line sm:block" aria-hidden="true" />
              <UserMenu name={me.user.name} email={me.user.email} avatarUrl={me.user.avatar_url} />
            </div>
          </div>
        </header>

        {pressure ? (
          <div role="status" className="border-b border-line bg-raised">
            <div className="mx-auto flex w-full max-w-[112rem] flex-wrap items-center gap-x-2.5 gap-y-1 px-4 py-1.5 sm:px-6 lg:px-8">
              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" aria-hidden="true" />
              <p className="min-w-0 flex-1 text-[0.75rem] leading-relaxed text-muted">
                {pressure.status === 429
                  ? "The API is throttling requests right now. Wait a moment and retry; the page keeps what it already loaded."
                  : "The API is not answering reliably. Some actions may fail until it recovers."}
              </p>
              <button
                type="button"
                onClick={() => setPressure(null)}
                className="tap-target inline-flex h-6 items-center gap-1 rounded-[4px] border border-line bg-surface px-1.5 text-[0.75rem] text-muted transition-colors hover:border-line-strong hover:text-ink"
              >
                <X className="h-3 w-3" aria-hidden="true" />
                Dismiss
              </button>
            </div>
          </div>
        ) : null}

        <main id="main" className="mx-auto w-full max-w-[112rem] px-4 py-4 sm:px-6 lg:px-8 lg:py-5">
          {children}
        </main>
      </div>
    </div>
    </StepUpProvider>
    </ConfirmProvider>
    </ToastProvider>
  );
}
