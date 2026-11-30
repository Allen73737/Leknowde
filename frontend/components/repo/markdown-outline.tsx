"use client";

import { useEffect, useMemo, useState } from "react";
import { Clock3 } from "lucide-react";

import { slugify } from "@/lib/format";

interface OutlineItem {
  id: string;
  label: string;
  level: number;
}

function stripMarkdown(value: string): string {
  return value
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .trim();
}

function parseOutline(content: string): OutlineItem[] {
  const items: OutlineItem[] = [];
  let inFence = false;
  for (const line of content.split("\n")) {
    if (line.trimStart().startsWith("```")) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const match = /^(#{2,3})\s+(.+)$/.exec(line);
    if (!match) continue;
    const label = stripMarkdown(match[2] ?? "");
    const id = slugify(label);
    if (id && !items.some((item) => item.id === id)) {
      items.push({ id, label, level: (match[1] ?? "##").length });
    }
  }
  return items;
}

export function MarkdownOutline({ content }: { content: string }) {
  const headings = useMemo(() => parseOutline(content), [content]);
  const [active, setActive] = useState("");

  const reading = useMemo(() => {
    const words = content
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/[#>*_`|-]/g, " ")
      .split(/\s+/)
      .filter(Boolean).length;
    return Math.max(1, Math.round(words / 220));
  }, [content]);

  useEffect(() => {
    if (headings.length === 0) return;
    const nodes = headings
      .map((item) => document.getElementById(item.id))
      .filter((node): node is HTMLElement => Boolean(node));
    if (nodes.length === 0) return;
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((entry) => entry.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
        if (visible) setActive(visible.target.id);
      },
      { rootMargin: "-88px 0px -65% 0px", threshold: [0, 1] },
    );
    nodes.forEach((node) => observer.observe(node));
    return () => observer.disconnect();
  }, [headings]);

  return (
    <aside className="hidden min-w-0 xl:block">
      <div className="sticky top-24 max-h-[calc(100vh-8rem)] overflow-y-auto border-l border-line pl-4">
        <p className="flex items-center gap-1.5 text-[0.75rem] font-medium uppercase tracking-[0.12em] text-faint">
          <Clock3 className="h-3 w-3" aria-hidden="true" />
          {reading} min read
        </p>
        {headings.length > 0 ? (
          <nav aria-label="Document sections" className="mt-3 space-y-px">
            {headings.map((item) => (
              <a
                key={item.id}
                href={`#${item.id}`}
                data-active={active === item.id}
                className="doc-outline-link"
                style={{ paddingLeft: item.level === 3 ? "1.15rem" : undefined }}
              >
                {item.label}
              </a>
            ))}
          </nav>
        ) : (
          <p className="mt-2 text-[0.75rem] leading-relaxed text-faint">
            No section headings in this document.
          </p>
        )}
      </div>
    </aside>
  );
}
