"use client";

import { useState } from "react";

import { cn, initials } from "@/lib/format";

/**
 * Avatar renders the account's stored image when it is a safe absolute https
 * URL, and falls back to initials on a missing or broken image. It never
 * proxies or uploads the file: the URL is rendered directly by the browser.
 */
export function Avatar({
  name,
  src,
  size = 24,
  className,
}: {
  name: string;
  src?: string | null;
  size?: number;
  className?: string;
}) {
  const [broken, setBroken] = useState(false);
  const usable = typeof src === "string" && /^https:\/\//i.test(src.trim());
  const dimension = { width: size, height: size };

  if (usable && !broken) {
    return (
      // A plain img keeps the CSP and privacy story simple: no remote code, no
      // next/image optimisation proxy storing the file on this server.
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={src!.trim()}
        alt=""
        aria-hidden="true"
        width={size}
        height={size}
        loading="lazy"
        decoding="async"
        referrerPolicy="no-referrer"
        onError={() => setBroken(true)}
        style={dimension}
        className={cn("shrink-0 rounded-[6px] border border-line object-cover", className)}
      />
    );
  }

  return (
    <span
      style={{ ...dimension, fontSize: Math.max(10, Math.round(size * 0.38)) }}
      className={cn(
        "grid shrink-0 place-items-center rounded-[6px] border border-accent/25 bg-accent/15 font-mono font-medium leading-none text-accent",
        className,
      )}
      aria-hidden="true"
    >
      {initials(name)}
    </span>
  );
}
