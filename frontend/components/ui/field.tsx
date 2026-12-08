import {
  Children,
  cloneElement,
  isValidElement,
  type InputHTMLAttributes,
  type LabelHTMLAttributes,
  type ReactElement,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from "react";

import { cn } from "@/lib/format";

const fieldBase =
  "w-full rounded-[7px] border border-line bg-surface px-3 text-[0.875rem] text-ink placeholder:text-faint transition-[border-color,box-shadow] duration-150 ease-smooth shadow-[inset_0_1px_2px_rgb(0_0_0/0.08)] hover:border-line-strong focus:border-accent/80 focus:bg-canvas/40 focus:outline-none focus:ring-[3px] focus:ring-accent/15 disabled:cursor-not-allowed disabled:opacity-60";

export function Input({ className, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={cn(fieldBase, "h-10", className)} {...props} />;
}

export function Textarea({ className, ...props }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <textarea
      className={cn(fieldBase, "min-h-28 resize-y py-2.5 leading-relaxed", className)}
      {...props}
    />
  );
}

export function Select({ className, children, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select className={cn(fieldBase, "h-10 cursor-pointer pr-8", className)} {...props}>
      {children}
    </select>
  );
}

export function Label({ className, children, ...props }: LabelHTMLAttributes<HTMLLabelElement>) {
  return (
    <label
      className={cn("mb-1.5 block text-[0.8125rem] font-medium tracking-[-0.005em] text-ink", className)}
      {...props}
    >
      {children}
    </label>
  );
}

export function Field({
  label,
  hint,
  error,
  htmlFor,
  children,
  className,
}: {
  label: string;
  hint?: string;
  error?: string;
  htmlFor?: string;
  children: ReactNode;
  className?: string;
}) {
  const hintID = hint && !error && htmlFor ? `${htmlFor}-hint` : undefined;
  const errorID = error && htmlFor ? `${htmlFor}-error` : undefined;
  const describedBy = [hintID, errorID].filter(Boolean).join(" ") || undefined;

  /* Attach the hint/error to the control so assistive tech reports why a field
     is invalid, without forcing every call site to wire the ids by hand. */
  let control = children;
  if (describedBy && Children.count(children) === 1 && isValidElement(children)) {
    const element = children as ReactElement<Record<string, unknown>>;
    control = cloneElement(element, {
      "aria-describedby": describedBy,
      "aria-invalid": error ? true : undefined,
    });
  }

  return (
    <div className={className}>
      <Label htmlFor={htmlFor}>{label}</Label>
      {control}
      {hint && !error ? (
        <p id={hintID} className="mt-2 text-[0.8125rem] leading-relaxed text-faint">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={errorID} role="alert" className="mt-2 text-[0.8125rem] font-medium text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
