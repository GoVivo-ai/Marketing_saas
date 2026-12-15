import Link from "next/link";
import { cn } from "@/lib/utils";

export interface Pill {
  key: string;
  label: string;
  href: string;
  count?: number;
  /** Amber when it holds something that needs a person. */
  warn?: boolean;
}

/**
 * The one way Dispatch narrows a list: a row of link pills, the current one
 * filled. Trips, Absences and Messages all use it, so a filter looks and
 * behaves the same everywhere.
 */
export function FilterPills({ pills, active, label }: { pills: Pill[]; active: string; label: string }) {
  return (
    <nav aria-label={label} className="flex flex-wrap items-center gap-1">
      {pills.map((p) => {
        const on = p.key === active;
        return (
          <Link
            key={p.key}
            href={p.href}
            scroll={false}
            aria-current={on ? "true" : undefined}
            className={cn(
              "inline-flex h-7 items-center gap-1.5 rounded-full border px-3 text-xs transition-colors",
              on
                ? "border-foreground bg-foreground text-background"
                : p.warn && p.count
                  ? "border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-200"
                  : "text-muted-foreground hover:bg-accent hover:text-foreground",
            )}
          >
            {p.label}
            {p.count !== undefined && <span className="tabular-nums opacity-80">{p.count}</span>}
          </Link>
        );
      })}
    </nav>
  );
}

/** A thin divider between two pill groups. */
export function PillDivider() {
  return <span aria-hidden className="mx-1 h-4 w-px bg-border" />;
}
