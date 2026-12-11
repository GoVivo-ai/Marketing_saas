"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Building2,
  FileText,
  Plug,
  UserRound,
  Users,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";

export type SettingsNavKey = "account" | "workspace" | "templates" | "integrations" | "team";

const ICONS: Record<SettingsNavKey, LucideIcon> = {
  account: UserRound,
  workspace: Building2,
  templates: FileText,
  integrations: Plug,
  team: Users,
};

export type SettingsNavGroup = {
  label: string;
  items: { key: SettingsNavKey; href: string; label: string }[];
};

/**
 * Section list of Settings: a column beside the page on wide screens, a row
 * of chips that scrolls sideways on narrow ones. Background-only feedback,
 * no movement — it is clicked many times a session.
 */
export function SettingsNav({ groups }: { groups: SettingsNavGroup[] }) {
  const pathname = usePathname();
  const isActive = (href: string) => pathname === href;

  return (
    <>
      {/* Narrow: one scrolling row, no group labels. */}
      <nav
        aria-label="Settings sections"
        className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-1 lg:hidden [scrollbar-width:none]"
      >
        {groups.flatMap((g) => g.items).map((item) => {
          const Icon = ICONS[item.key];
          const active = isActive(item.href);
          return (
            <Link
              key={item.href}
              href={item.href}
              aria-current={active ? "page" : undefined}
              className={cn(
                "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full px-3 text-sm font-medium transition-colors duration-150 outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
                active
                  ? "bg-foreground text-background"
                  : "text-muted-foreground ring-1 ring-foreground/10 hover:bg-muted hover:text-foreground",
              )}
            >
              <Icon className="size-3.5" />
              {item.label}
            </Link>
          );
        })}
      </nav>

      {/* Wide: a quiet column that stays put while the page scrolls. */}
      <nav aria-label="Settings sections" className="sticky top-6 hidden space-y-5 lg:block">
        {groups.map((g) => (
          <div key={g.label} className="space-y-1">
            <p className="truncate px-3 text-xs font-medium text-muted-foreground/80">{g.label}</p>
            {g.items.map((item) => {
              const Icon = ICONS[item.key];
              const active = isActive(item.href);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "flex items-center gap-2.5 rounded-lg px-3 py-1.5 text-sm transition-colors duration-150 outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
                    active
                      ? "bg-card font-medium text-foreground shadow-xs ring-1 ring-foreground/10"
                      : "text-muted-foreground hover:bg-foreground/5 hover:text-foreground",
                  )}
                >
                  <Icon className={cn("size-4", active ? "text-primary" : "")} />
                  {item.label}
                </Link>
              );
            })}
          </div>
        ))}
      </nav>
    </>
  );
}
