"use client";

import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { useReducedMotionSafe } from "@/lib/use-reduced-motion";
import {
  ArrowRight,
  Bookmark,
  BookmarkPlus,
  Braces,
  CheckCheck,
  Clock3,
  Copy,
  FileCode2,
  FolderGit2,
  Keyboard,
  LayoutDashboard,
  PanelLeft,
  Moon,
  RefreshCw,
  Rows3,
  ScanSearch,
  Search,
  Settings2,
  Terminal,
  Trash2,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";

import { LogoLoader } from "@/components/brand/logo-loader";
import { startRouteProgress } from "@/components/motion/route-progress";
import { useToast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/confirm";
import { apiClient, apiDelete, apiPost } from "@/lib/client-api";
import { cn } from "@/lib/format";
import { currentTheme, toggleTheme } from "@/lib/theme";
import { confirmPendingNavigation } from "@/lib/use-unsaved-guard";
import { accountNav, repoNav, workspaceNav } from "@/lib/nav";
import type {
  DashboardResponse,
  Repository,
  SavedSearch,
  SavedSearchesResponse,
  SearchResponse,
  SymbolSearchResponse,
  Workspace,
} from "@/lib/types";

type Group =
  | "Recent"
  | "Commands"
  | "Navigate"
  | "This repository"
  | "Saved searches"
  | "Repositories"
  | "Files"
  | "Symbols"
  | "Symbols · organization";

type Item = {
  id: string;
  label: string;
  hint?: string;
  icon: LucideIcon;
  group: Group;
  href?: string;
  run?: () => void | Promise<void>;
  /** Keep the palette open after the action, e.g. to fill the query. */
  keepOpen?: boolean;
  shortcut?: string;
};

const RECENT_KEY = "lk-recent";

interface RecentEntry {
  label: string;
  href: string;
}

const staticItems: Item[] = [
  ...workspaceNav.map((item) => ({
    id: `nav-${item.href}`,
    label: item.href === "/app/repositories" ? "All repositories" : item.label,
    icon: item.icon,
    group: "Navigate" as const,
    href: item.href,
  })),
  ...accountNav.map((item) => ({
    id: `nav-${item.href}`,
    label: item.label,
    icon: item.icon,
    group: "Navigate" as const,
    href: item.href,
  })),
];

/**
 * Subsequence match with bonuses for word starts and consecutive runs, so
 * "rpo" finds "Repositories" and "gh api" finds "github/api-server".
 * Returns null when the term cannot be matched in order.
 */
export function fuzzy(text: string, term: string): { score: number; indices: number[] } | null {
  if (!term) return { score: 0, indices: [] };
  const haystack = text.toLowerCase();
  const needle = term.toLowerCase().replace(/\s+/g, "");
  const direct = haystack.indexOf(needle);
  if (direct >= 0) {
    const indices = Array.from({ length: needle.length }, (_, index) => direct + index);
    const boundary = direct === 0 || /[\s/_\-.]/.test(haystack[direct - 1] ?? "");
    return { score: 100 - direct + (boundary ? 40 : 0), indices };
  }
  const indices: number[] = [];
  let score = 0;
  let from = 0;
  let previous = -2;
  for (const char of needle) {
    const at = haystack.indexOf(char, from);
    if (at < 0) return null;
    const boundary = at === 0 || /[\s/_\-.]/.test(haystack[at - 1] ?? "");
    score += at === previous + 1 ? 6 : boundary ? 4 : 1;
    indices.push(at);
    previous = at;
    from = at + 1;
  }
  return { score: score - (indices[0] ?? 0) * 0.2, indices };
}

function Highlight({ text, term }: { text: string; term: string }) {
  const match = term ? fuzzy(text, term) : null;
  if (!match || match.indices.length === 0) return <>{text}</>;
  const marks = new Set(match.indices);
  return (
    <>
      {Array.from(text).map((char, index) =>
        marks.has(index) ? (
          <mark key={index} className="rounded-[2px] bg-transparent font-semibold text-accent">
            {char}
          </mark>
        ) : (
          <span key={index}>{char}</span>
        ),
      )}
    </>
  );
}

function readRecent(): RecentEntry[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as RecentEntry[];
    return Array.isArray(parsed) ? parsed.filter((entry) => entry?.href && entry?.label).slice(0, 6) : [];
  } catch {
    return [];
  }
}

export function CommandPalette({
  workspaces,
  open,
  onOpenChange,
}: {
  workspaces: Workspace[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const reduce = useReducedMotionSafe();
  const toast = useToast();
  const confirm = useConfirm();
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);

  const [query, setQuery] = useState("");
  const [repos, setRepos] = useState<Repository[]>([]);
  const [recent, setRecent] = useState<RecentEntry[]>([]);
  const [loadingRepos, setLoadingRepos] = useState(false);
  const [searching, setSearching] = useState(false);
  const [remote, setRemote] = useState<Item[]>([]);
  const [active, setActive] = useState(0);
  const [running, setRunning] = useState(false);
  const [saved, setSaved] = useState<SavedSearch[]>([]);

  const repoMatch = pathname.match(/^\/app\/repositories\/([^/]+)/);
  const repositoryID = repoMatch?.[1];
  const commandMode = query.trimStart().startsWith(">");
  const term = (commandMode ? query.trimStart().slice(1) : query).trim().toLowerCase();

  const close = useCallback(() => onOpenChange(false), [onOpenChange]);

  /* Load the repositories the account can see, once per open. */
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoadingRepos(true);
    (async () => {
      try {
        if (workspaces.length > 0) {
          const bundles = await Promise.all(
            workspaces.map((workspace) =>
              apiClient<{ repositories: Repository[] }>(
                `/workspaces/${workspace.id}/repositories`,
              ).then((response) => response.repositories ?? []),
            ),
          );
          if (!cancelled) setRepos(bundles.flat());
        } else {
          const dashboard = await apiClient<DashboardResponse>("/dashboard");
          if (!cancelled) setRepos(dashboard.recent_repositories ?? []);
        }
      } catch {
        /* Navigation still works when the list cannot be loaded. */
      } finally {
        if (!cancelled) setLoadingRepos(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, workspaces]);

  /* Saved searches are per person. Reloaded on open so a save from another
     tab shows up without a refresh. */
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    apiClient<SavedSearchesResponse>("/search/saved")
      .then((response) => {
        if (!cancelled) setSaved(response.searches ?? []);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [open]);

  /* Focus the field, reset the query and read recents each time it opens. */
  useEffect(() => {
    if (!open) return;
    returnFocus.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setQuery("");
    setActive(0);
    setRecent(readRecent());
    const timer = window.setTimeout(() => inputRef.current?.focus(), 40);
    return () => {
      window.clearTimeout(timer);
      const node = returnFocus.current;
      if (node && typeof node.focus === "function") {
        window.setTimeout(() => node.focus(), 0);
      }
    };
  }, [open]);

  /*
   * Debounced search. Inside a repository we ask for files and symbols in that
   * repository; everywhere we also ask the organization-wide symbol index, so a
   * function can be found without first navigating into the right repo. Each
   * side fails independently so one slow endpoint cannot blank the palette.
   */
  useEffect(() => {
    if (!open || commandMode || term.length < 2) {
      setRemote([]);
      setSearching(false);
      return;
    }
    let cancelled = false;
    setSearching(true);
    const timer = window.setTimeout(async () => {
      const [repoResult, orgResult] = await Promise.all([
        repositoryID
          ? apiClient<SearchResponse>(
              `/repositories/${repositoryID}/search?q=${encodeURIComponent(term)}`,
            ).catch(() => null)
          : Promise.resolve(null),
        apiClient<SymbolSearchResponse>(
          `/search/symbols?q=${encodeURIComponent(term)}&limit=12`,
        ).catch(() => null),
      ]);
      if (cancelled) return;
      try {
        const files: Item[] = (repoResult?.files ?? []).slice(0, 6).map((file) => ({
          id: `file-${file.path}`,
          label: file.path,
          hint: file.line ? `line ${file.line}` : `${file.matches} matches`,
          icon: FileCode2,
          group: "Files",
          href: `/app/repositories/${repositoryID}/explorer?path=${encodeURIComponent(file.path)}`,
        }));
        const localSymbols: Item[] = (repoResult?.symbols ?? []).slice(0, 6).map((symbol) => ({
          id: `symbol-${symbol.id}`,
          label: symbol.name,
          hint: `${symbol.kind} · ${symbol.file_path}`,
          icon: Braces,
          group: "Symbols",
          href: `/app/repositories/${repositoryID}/explain?path=${encodeURIComponent(symbol.file_path)}&symbol=${encodeURIComponent(symbol.name)}`,
        }));
        const localIDs = new Set((repoResult?.symbols ?? []).map((symbol) => symbol.id));
        const orgSymbols: Item[] = (orgResult?.symbols ?? [])
          .filter((symbol) => !localIDs.has(symbol.id))
          .slice(0, 8)
          .map((symbol) => ({
            id: `org-symbol-${symbol.id}`,
            label: symbol.name,
            hint: `${symbol.kind} · ${symbol.repository_name} · ${symbol.file_path}`,
            icon: Braces,
            group: "Symbols · organization",
            href: `/app/repositories/${symbol.repository_id}/explain?path=${encodeURIComponent(symbol.file_path)}&symbol=${encodeURIComponent(symbol.name)}`,
          }));
        setRemote([...files, ...localSymbols, ...orgSymbols]);
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, term, repositoryID, commandMode]);

  const remember = useCallback((label: string, href: string) => {
    try {
      const current = readRecent().filter((entry) => entry.href !== href);
      localStorage.setItem(
        RECENT_KEY,
        JSON.stringify([{ label, href }, ...current].slice(0, 6)),
      );
    } catch {
      /* Recents are a convenience, never required. */
    }
  }, []);

  const go = useCallback(
    (href: string, label: string) => {
      remember(label, href);
      close();
      const target = new URL(href, window.location.origin);
      const sameView =
        target.pathname === window.location.pathname && target.search === window.location.search;
      void (async () => {
        /* Command selection bypasses anchor clicks, so ask any dirty editor
           before the router replaces the page. */
        if (!sameView && !(await confirmPendingNavigation())) return;
        if (target.pathname !== window.location.pathname) startRouteProgress();
        router.push(href);
      })();
    },
    [close, remember, router],
  );

  const commands = useMemo<Item[]>(() => {
    const items: Item[] = [
      {
        id: "cmd-theme",
        label: "Toggle light or dark theme",
        hint: "applies to this browser",
        icon: Moon,
        group: "Commands",
        shortcut: "theme",
        run: () => {
          /* Let the palette close first so the reveal is not hidden behind it. */
          const next = currentTheme() === "light" ? "dark" : "light";
          window.setTimeout(() => toggleTheme(), 140);
          toast.push({ title: `${next === "light" ? "Light" : "Dark"} theme applied` });
        },
      },
      {
        id: "cmd-sidebar",
        label: "Collapse or expand the sidebar",
        hint: "shortcut [",
        icon: PanelLeft,
        group: "Commands",
        run: () => {
          window.setTimeout(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "[" })), 160);
        },
      },
      {
        id: "cmd-shortcuts",
        label: "Show keyboard shortcuts",
        hint: "shortcut ?",
        icon: Keyboard,
        group: "Commands",
        run: () => {
          window.setTimeout(() => window.dispatchEvent(new Event("lk-shortcuts")), 160);
        },
      },
      {
        id: "cmd-density",
        label: "Toggle row density",
        hint: "compact or comfortable, never type size",
        icon: Rows3,
        group: "Commands",
        shortcut: "density",
        run: () => {
          const current = document.documentElement.getAttribute("data-density");
          const next = current === "comfortable" ? "compact" : "comfortable";
          document.documentElement.setAttribute("data-density", next);
          try {
            localStorage.setItem("lk-density", next);
          } catch {
            /* storage may be unavailable */
          }
          toast.push({ title: `${next === "comfortable" ? "Comfortable" : "Compact"} rows applied` });
        },
      },
      {
        id: "cmd-mark-read",
        label: "Mark all notifications read",
        hint: "records the action server-side",
        icon: CheckCheck,
        group: "Commands",
        run: async () => {
          await apiPost("/notifications/read", {});
          toast.push({ tone: "success", title: "Notifications marked read" });
          router.refresh();
        },
      },
      {
        id: "cmd-copy-path",
        label: "Copy current path",
        hint: pathname,
        icon: Copy,
        group: "Commands",
        run: async () => {
          await navigator.clipboard.writeText(pathname);
          toast.push({ title: "Path copied", description: pathname });
        },
      },
      {
        id: "cmd-workspaces",
        label: "Create or manage workspaces",
        icon: FolderGit2,
        group: "Commands",
        href: "/app/workspaces",
      },
      {
        id: "cmd-integrations",
        label: "Connect a provider token",
        icon: Settings2,
        group: "Commands",
        href: "/app/integrations",
      },
      {
        id: "cmd-audit",
        label: "Open the audit log",
        icon: Terminal,
        group: "Commands",
        href: "/app/audit",
      },
    ];

    if (repositoryID) {
      items.splice(3, 0, {
        id: "cmd-reindex",
        label: "Re-index this repository",
        hint: "queues a job; progress appears in the repo header",
        icon: RefreshCw,
        group: "Commands",
        run: async () => {
          await apiPost(`/repositories/${repositoryID}/index`, {});
          toast.push({
            tone: "success",
            title: "Indexing queued",
            description: "Progress streams from the job endpoint in the repository header.",
            link: { label: "Open repository", href: `/app/repositories/${repositoryID}` },
          });
          router.refresh();
        },
      });
      items.splice(4, 0, {
        id: "cmd-explain",
        label: "Explain a file or symbol",
        hint: "deterministic structure, dependencies and review leads",
        icon: ScanSearch,
        group: "Commands",
        href: `/app/repositories/${repositoryID}/explain`,
      });
    }

    return items;
  }, [pathname, repositoryID, router, toast]);

  const items = useMemo(() => {
    const rank = <T,>(list: T[], text: (item: T) => string) =>
      term
        ? list
            .map((item) => ({ item, match: fuzzy(text(item), term) }))
            .filter((entry): entry is { item: T; match: { score: number; indices: number[] } } => entry.match !== null)
            .sort((a, b) => b.match.score - a.match.score)
            .map((entry) => entry.item)
        : list;
    const navigate = rank(staticItems, (item) => item.label);
    const repositories = rank(repos, (repo) => repo.full_name)
      .slice(0, term ? 8 : 5)
      .map<Item>((repo) => ({
        id: `repo-${repo.id}`,
        label: repo.full_name,
        hint: repo.status === "ready" ? "indexed" : repo.status,
        icon: FolderGit2,
        group: "Repositories",
        href: `/app/repositories/${repo.id}`,
      }));
    const commandItems = rank(commands, (item) => `${item.label} ${item.hint ?? ""}`);
    return {
      navigate: navigate.slice(0, term ? 5 : staticItems.length),
      repositories,
      commands: commandItems,
    };
  }, [commands, term, repos]);

  const repoItems = useMemo(
    () =>
      repoNav.map<Item>((item) => ({
        id: `repo-nav-${item.segment}`,
        label: item.label,
        hint: item.description,
        icon: item.icon,
        group: "This repository",
        href: `/app/repositories/${repositoryID}${item.segment ? `/${item.segment}` : ""}`,
      })),
    [repositoryID],
  );

  const savedQuery = query.trim();

  /* Saved searches reuse the palette itself as the search surface: running one
     fills the field with the stored term without closing the dialog. */
  const savedItems = useMemo<Item[]>(
    () =>
      saved
        .filter(
          (entry) => !repositoryID || entry.repository_id === "" || entry.repository_id === repositoryID,
        )
        .map<Item>((entry) => ({
          id: `saved-${entry.id}`,
          label: entry.name,
          hint: entry.query,
          icon: Bookmark,
          group: "Saved searches",
          keepOpen: true,
          run: () => {
            setQuery(entry.query);
            setActive(0);
          },
        })),
    [repositoryID, saved],
  );

  /* Deleting a saved search is a palette command too, so the list does not grow
     forever with no way to prune it. It is search-only to keep the empty state
     quiet. */
  const savedDeleteItems = useMemo<Item[]>(
    () =>
      saved
        .filter(
          (entry) => !repositoryID || entry.repository_id === "" || entry.repository_id === repositoryID,
        )
        .map<Item>((entry) => ({
          id: `saved-delete-${entry.id}`,
          label: `Delete saved search “${entry.name}”`,
          hint: entry.query,
          icon: Trash2,
          group: "Saved searches",
          run: async () => {
            const approved = await confirm({
              title: "Delete this saved search?",
              description: `“${entry.name}” will be removed from your list. The repository itself is unchanged.`,
              confirmLabel: "Delete",
              tone: "danger",
            });
            if (!approved) return;
            await apiDelete(`/search/saved/${entry.id}`);
            setSaved((current) => current.filter((item) => item.id !== entry.id));
            toast.push({ tone: "neutral", title: "Saved search deleted" });
          },
        })),
    [confirm, repositoryID, saved, toast],
  );

  const saveSearch = useMemo<Item | null>(() => {
    if (!repositoryID || commandMode || savedQuery.length < 2) return null;
    const exists = saved.some(
      (entry) =>
        entry.repository_id === repositoryID &&
        entry.query.toLowerCase() === savedQuery.toLowerCase(),
    );
    if (exists) return null;
    return {
      id: "save-search",
      label: `Save “${savedQuery}”`,
      hint: "keep this search for later",
      icon: BookmarkPlus,
      group: "Saved searches",
      keepOpen: true,
      run: async () => {
        await apiPost("/search/saved", {
          repository_id: repositoryID,
          name: savedQuery.slice(0, 120),
          query: savedQuery,
        });
        const response = await apiClient<SavedSearchesResponse>("/search/saved");
        setSaved(response.searches ?? []);
        toast.push({ tone: "success", title: "Search saved", description: savedQuery });
      },
    };
  }, [commandMode, repositoryID, saved, savedQuery, toast]);

  const visible = useMemo<Item[]>(() => {
    if (commandMode) {
      return items.commands;
    }
    if (!term) {
      const recentItems: Item[] = recent.map((entry) => ({
        id: `recent-${entry.href}`,
        label: entry.label,
        hint: entry.href,
        icon: Clock3,
        group: "Recent",
        href: entry.href,
      }));
      const shortcut: Item | null = repositoryID
        ? {
            id: "repo-dashboard",
            label: "Repository overview",
            hint: "current repository",
            icon: LayoutDashboard,
            group: "This repository",
            href: `/app/repositories/${repositoryID}`,
          }
        : null;
      const repoSurfaceItems = repositoryID ? repoItems.filter((item) => item.id !== "repo-nav-") : [];
      return [
        ...recentItems,
        ...(shortcut ? [shortcut] : []),
        ...repoSurfaceItems,
        ...savedItems,
        ...items.navigate,
        ...items.repositories,
      ];
    }
    const matchingSaved = savedItems.filter(
      (item) => fuzzy(item.label, term) !== null || fuzzy(item.hint ?? "", term) !== null,
    );
    const matchingSavedDeletes = savedDeleteItems.filter(
      (item) => fuzzy(item.label, term) !== null || fuzzy(item.hint ?? "", term) !== null,
    );
    return [
      ...(saveSearch ? [saveSearch] : []),
      ...matchingSaved,
      ...matchingSavedDeletes,
      ...items.navigate,
      ...items.repositories,
      ...(repositoryID ? repoItems.filter((item) => fuzzy(item.label, term) !== null) : []),
      ...remote,
    ];
  }, [commandMode, items, recent, remote, repoItems, repositoryID, saveSearch, savedDeleteItems, savedItems, term]);

  useEffect(() => {
    setActive(0);
  }, [query]);

  useEffect(() => {
    const node = listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`);
    node?.scrollIntoView({ block: "nearest" });
  }, [active]);

  async function activate(item: Item) {
    if (item.href) {
      go(item.href, item.label);
      return;
    }
    if (!item.run) return;
    if (running) return;
    setRunning(true);
    try {
      await item.run();
      if (!item.keepOpen) close();
    } catch (cause) {
      toast.push({
        tone: "danger",
        title: "Command failed",
        description: cause instanceof Error ? cause.message : "The request was rejected.",
      });
    } finally {
      setRunning(false);
    }
  }

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((value) => (visible.length === 0 ? 0 : (value + 1) % visible.length));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((value) => (visible.length === 0 ? 0 : (value - 1 + visible.length) % visible.length));
    } else if (event.key === "Enter") {
      event.preventDefault();
      const item = visible[active];
      if (item) void activate(item);
    } else if (event.key === "Escape") {
      event.preventDefault();
      close();
    }
  };

  /* Keep Tab inside the modal; the palette declares aria-modal. */
  const onDialogKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      close();
      return;
    }
    if (event.key !== "Tab" || !dialogRef.current) return;
    const focusable = dialogRef.current.querySelectorAll<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])',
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
  };

  const groups = useMemo(() => {
    const order: Group[] = [
      "Recent",
      "This repository",
      "Saved searches",
      "Navigate",
      "Commands",
      "Repositories",
      "Files",
      "Symbols",
      "Symbols · organization",
    ];
    return order
      .map((group) => ({ group, entries: visible.filter((item) => item.group === group) }))
      .filter((entry) => entry.entries.length > 0);
  }, [visible]);

  let runningIndex = -1;

  return (
    <AnimatePresence>
      {open ? (
        <div className="fixed inset-0 z-[60]">
          <motion.div
            className="absolute inset-0 bg-black/65"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
            onClick={close}
            aria-hidden="true"
          />
          <motion.div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-label="Command palette"
            onKeyDown={onDialogKeyDown}
            initial={reduce ? { opacity: 0 } : { opacity: 0, y: -12, scale: 0.985 }}
            animate={reduce ? { opacity: 1 } : { opacity: 1, y: 0, scale: 1 }}
            exit={reduce ? { opacity: 0 } : { opacity: 0, y: -8, scale: 0.99 }}
            transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
            className="edge-light absolute inset-x-3 top-[8vh] mx-auto w-auto max-w-2xl overflow-hidden rounded-[12px] border border-line-strong bg-surface shadow-pop ring-1 ring-black/5 sm:inset-x-6"
          >
            <div className="flex items-center gap-3 border-b border-line px-4 py-3.5">
              {commandMode ? (
                <Terminal className="h-[1.125rem] w-[1.125rem] shrink-0 text-accent" aria-hidden="true" />
              ) : (
                <Search className="h-[1.125rem] w-[1.125rem] shrink-0 text-faint" aria-hidden="true" />
              )}
              <input
                ref={inputRef}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={onKeyDown}
                placeholder={
                  commandMode
                    ? "Run a command…"
                    : repositoryID
                      ? "Search this repository, jump to a surface, or type > for commands…"
                      : "Jump to a repository, workspace or surface, or type > for commands…"
                }
                role="combobox"
                aria-expanded="true"
                aria-controls="palette-results"
                aria-autocomplete="list"
                aria-label="Search or command"
                className="w-full bg-transparent text-base text-ink placeholder:text-faint focus:outline-none"
                autoComplete="off"
                spellCheck={false}
              />
              {searching || loadingRepos || running ? (
                <LogoLoader size={16} decorative className="shrink-0" />
              ) : (
                <span className="hidden shrink-0 rounded-md border border-line bg-canvas px-1.5 py-0.5 font-mono text-[0.75rem] text-faint sm:block">
                  esc
                </span>
              )}
            </div>

            {commandMode ? (
              <p className="border-b border-line bg-shell/60 px-4 py-1.5 font-mono text-[0.75rem] text-faint">
                {commands.length} commands · actions call the same API the UI does
              </p>
            ) : null}

            <div
              ref={listRef}
              id="palette-results"
              role="listbox"
              aria-label="Results"
              className="max-h-[60vh] overflow-y-auto py-2"
            >
              {visible.length === 0 ? (
                <div className="px-4 py-10 text-center">
                  <p className="text-base text-muted">
                    {searching
                      ? "Searching files and symbols…"
                      : loadingRepos
                        ? "Loading repositories…"
                        : commandMode
                          ? "No command matches that description."
                          : term.length < 2 && repositoryID
                            ? "Type at least two characters to search files and symbols."
                            : "No matches in this workspace."}
                  </p>
                  {!repositoryID && !commandMode ? (
                    <p className="mt-1.5 text-[0.8125rem] text-faint">
                      Open a repository to search its files and symbols here.
                    </p>
                  ) : null}
                </div>
              ) : (
                groups.map((group) => (
                  <div key={group.group} className="mb-1">
                    <p className="flex items-center gap-2 px-4 pb-1.5 pt-2.5 text-[0.75rem] font-medium uppercase tracking-[0.1em] text-faint">
                      {group.group}
                      <span aria-hidden="true" className="h-px flex-1 bg-line/70" />
                      <span className="tabular font-mono normal-case tracking-normal">{group.entries.length}</span>
                    </p>
                    {group.entries.map((item) => {
                      runningIndex += 1;
                      const index = runningIndex;
                      const isActive = index === active;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          data-index={index}
                          role="option"
                          aria-selected={isActive}
                          onMouseEnter={() => setActive(index)}
                          onClick={() => void activate(item)}
                          className={cn(
                            "relative mx-1.5 flex w-[calc(100%-0.75rem)] items-center gap-3 rounded-[8px] px-2.5 py-2 text-left transition-colors duration-150",
                            isActive ? "text-ink" : "text-muted",
                          )}
                        >
                          {isActive ? (
                            <motion.span
                              layoutId={reduce ? undefined : "palette-active"}
                              transition={{ type: "spring", stiffness: 640, damping: 46 }}
                              aria-hidden="true"
                              className="absolute inset-0 rounded-[8px] border border-line bg-raised shadow-[inset_0_1px_0_rgb(255_255_255/0.04)]"
                            >
                              <span className="absolute left-0 top-1/2 h-4 w-[2px] -translate-y-1/2 rounded-r-full bg-accent" />
                            </motion.span>
                          ) : null}
                          <span
                            className={cn(
                              "relative grid h-7 w-7 shrink-0 place-items-center rounded-[6px] border transition-colors duration-150",
                              isActive ? "border-accent/30 bg-accent/10" : "border-line bg-shell",
                            )}
                          >
                            <item.icon
                              className={cn("h-3.5 w-3.5", isActive ? "text-accent" : "text-faint")}
                              aria-hidden="true"
                            />
                          </span>
                          <span className="relative min-w-0 flex-1">
                            <span className="block truncate text-[0.9375rem] font-medium">
                              <Highlight text={item.label} term={term} />
                            </span>
                            {item.hint ? (
                              <span className="mt-0.5 block truncate font-mono text-[0.75rem] text-faint">
                                {item.hint}
                              </span>
                            ) : null}
                          </span>
                          {item.run ? (
                            <span
                              className={cn(
                                "relative shrink-0 rounded-[4px] border border-line px-1.5 py-0.5 font-mono text-[0.75rem] transition-opacity",
                                isActive ? "text-accent opacity-100" : "text-faint opacity-0",
                              )}
                            >
                              run
                            </span>
                          ) : (
                            <ArrowRight
                              className={cn(
                                "relative h-4 w-4 shrink-0 transition-[opacity,transform] duration-200",
                                isActive ? "translate-x-0 text-accent opacity-100" : "-translate-x-1 opacity-0",
                              )}
                              aria-hidden="true"
                            />
                          )}
                        </button>
                      );
                    })}
                  </div>
                ))
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-line bg-shell px-4 py-2.5 font-mono text-[0.75rem] text-faint">
              <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="flex items-center gap-1"><kbd className="kbd">↑</kbd><kbd className="kbd">↓</kbd> navigate</span>
                <span className="flex items-center gap-1"><kbd className="kbd">↵</kbd> open</span>
                <span className="flex items-center gap-1 text-muted"><kbd className="kbd">&gt;</kbd> commands</span>
              </span>
              <span className="flex items-center gap-1.5">
                <FolderGit2 className="h-3.5 w-3.5" aria-hidden="true" />
                {repositoryID ? "repository scope" : "workspace scope"}
              </span>
            </div>
          </motion.div>
        </div>
      ) : null}
    </AnimatePresence>
  );
}

export function PaletteHint({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="group hidden items-center gap-2.5 rounded-lg border border-line bg-surface px-3 py-2 text-[0.8125rem] text-faint transition-colors duration-150 hover:border-line-strong hover:text-muted lg:flex"
    >
      <Search className="h-4 w-4" aria-hidden="true" />
      <span className="max-w-[9rem] truncate">Search</span>
      <span className="ml-auto flex items-center gap-0.5 rounded border border-line bg-canvas px-1.5 py-0.5 font-mono text-[0.75rem]">
        ⌘K
      </span>
    </button>
  );
}
