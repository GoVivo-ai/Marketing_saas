import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Building blocks shared by every Settings page, so they all read the same:
 * a page header, sections (title + one line, then one surface split by
 * hairlines) and rows (what it is on the left, the control on the right).
 */

export function SettingsPageHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0 space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        {description && (
          <p className="max-w-2xl text-sm text-muted-foreground">{description}</p>
        )}
      </div>
      {actions}
    </header>
  );
}

export function SettingsSection({
  id,
  title,
  description,
  aside,
  children,
  bare = false,
}: {
  id?: string;
  title: string;
  description?: ReactNode;
  /** Small thing at the right of the title: a status, a count, a link. */
  aside?: ReactNode;
  children: ReactNode;
  /** Children bring their own surface (e.g. a table card). */
  bare?: boolean;
}) {
  return (
    <section id={id} className="scroll-mt-6 space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div className="min-w-0 space-y-0.5">
          <h2 className="font-heading text-base font-semibold">{title}</h2>
          {description && (
            <p className="max-w-2xl text-sm text-muted-foreground">{description}</p>
          )}
        </div>
        {aside}
      </div>
      {bare ? (
        children
      ) : (
        <div className="divide-y overflow-hidden rounded-xl bg-card ring-1 ring-foreground/10">
          {children}
        </div>
      )}
    </section>
  );
}

/** One setting: label and help text on the left, its control on the right. */
export function SettingsRow({
  label,
  description,
  children,
  stack = false,
  className,
}: {
  label: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  /** Put the control under the label (wide forms, lists). */
  stack?: boolean;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "gap-x-8 gap-y-3 px-5 py-4",
        stack
          ? "grid"
          : "grid md:grid-cols-[minmax(0,15rem)_minmax(0,1fr)] md:items-start",
        className,
      )}
    >
      <div className="min-w-0 space-y-0.5">
        <div className="text-sm font-medium">{label}</div>
        {description && (
          <div className="text-[13px] leading-relaxed text-muted-foreground">{description}</div>
        )}
      </div>
      {children !== undefined && <div className="min-w-0">{children}</div>}
    </div>
  );
}

export type StatusTone = "ok" | "off" | "warn" | "error";

const TONE: Record<StatusTone, { pill: string; dot: string }> = {
  ok: { pill: "bg-success/10 text-success", dot: "bg-success" },
  off: { pill: "bg-muted text-muted-foreground", dot: "bg-muted-foreground/45" },
  warn: {
    pill: "bg-amber-500/10 text-amber-700 dark:text-amber-300",
    dot: "bg-amber-500",
  },
  error: { pill: "bg-destructive/10 text-destructive", dot: "bg-destructive" },
};

/** "Connected", "Not set up", "Needs attention" — readable at a glance. */
export function StatusPill({
  tone,
  children,
  className,
}: {
  tone: StatusTone;
  children: ReactNode;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium",
        TONE[tone].pill,
        className,
      )}
    >
      <span className={cn("size-1.5 rounded-full", TONE[tone].dot)} aria-hidden />
      {children}
    </span>
  );
}

/**
 * Header row of an integration: mark, name, one line of what it does, its
 * status, and the main action. Detail rows go below it inside the section.
 */
export function IntegrationHeader({
  icon: Icon,
  name,
  description,
  status,
  action,
}: {
  icon: LucideIcon;
  name: string;
  description?: ReactNode;
  status?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-start gap-x-4 gap-y-3 px-5 py-4">
      <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-primary/8 text-primary ring-1 ring-primary/10">
        <Icon className="size-4" />
      </span>
      <div className="min-w-0 flex-1 basis-56 space-y-0.5">
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-sm font-semibold">{name}</p>
          {status}
        </div>
        {description && (
          <p className="text-[13px] leading-relaxed text-muted-foreground">{description}</p>
        )}
      </div>
      {action && <div className="flex shrink-0 flex-wrap items-center gap-2">{action}</div>}
    </div>
  );
}

/** Masked secret, e.g. "••••3f9a", set in mono so the tail lines up. */
export function SecretPreview({ value }: { value: string }) {
  return (
    <span className="rounded-md bg-muted px-2 py-0.5 font-mono text-xs text-muted-foreground">
      {value}
    </span>
  );
}
