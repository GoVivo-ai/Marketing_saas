"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ChevronDown, Settings2 } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

type Tab = { href: string; label: string; match: (p: string) => boolean };

/** The day-to-day work, in the order a dispatcher goes through it. */
const WORK: Tab[] = [
  { href: "/dispatch", label: "Today", match: (p) => p === "/dispatch" },
  { href: "/dispatch/drivers", label: "Drivers", match: (p) => p.startsWith("/dispatch/drivers") },
  { href: "/dispatch/trips", label: "Trips", match: (p) => p.startsWith("/dispatch/trips") },
  { href: "/dispatch/covers", label: "Absences", match: (p) => p.startsWith("/dispatch/covers") },
  { href: "/dispatch/routes", label: "Routes", match: (p) => p.startsWith("/dispatch/routes") },
  {
    href: "/dispatch/messages",
    label: "Messages",
    match: (p) => p.startsWith("/dispatch/messages") || p.startsWith("/dispatch/broadcasts"),
  },
  { href: "/dispatch/sources", label: "Sources", match: (p) => p.startsWith("/dispatch/sources") },
];

/** Set up once, visited rarely. */
const SETUP: Tab[] = [
  { href: "/dispatch/connector", label: "Portal connector", match: (p) => p.startsWith("/dispatch/connector") },
  { href: "/dispatch/api", label: "API", match: (p) => p.startsWith("/dispatch/api") },
];

const tabClass = (active: boolean) =>
  cn(
    "-mb-px inline-flex shrink-0 items-center gap-1.5 border-b-2 px-3 py-2 text-sm font-medium transition-colors",
    active ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
  );

export function DispatchTabs() {
  const pathname = usePathname();
  const automations = pathname.startsWith("/dispatch/automations");
  const setupActive = SETUP.find((t) => t.match(pathname));
  return (
    <nav className="flex items-end gap-1 overflow-x-auto overflow-y-hidden border-b [scrollbar-width:none]" aria-label="Dispatch">
      {WORK.map((t) => {
        const active = t.match(pathname);
        return (
          <Link key={t.href} href={t.href} aria-current={active ? "page" : undefined} className={tabClass(active)}>
            {t.label}
          </Link>
        );
      })}
      <span className="flex-1" />
      <Link href="/dispatch/automations" aria-current={automations ? "page" : undefined} className={tabClass(automations)}>
        Automations
      </Link>
      <DropdownMenu>
        <DropdownMenuTrigger className={cn(tabClass(!!setupActive), "outline-none focus-visible:text-foreground")}>
          <Settings2 className="h-4 w-4" />
          {setupActive?.label ?? "Setup"}
          <ChevronDown className="h-3.5 w-3.5 opacity-60" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-44">
          {SETUP.map((t) => (
            <DropdownMenuItem key={t.href} render={<Link href={t.href} />}>
              {t.label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </nav>
  );
}

/** Second-level switch inside a tab (Messages → Log / Broadcasts, Automations → …). */
export function SubTabs({ items }: { items: { href: string; label: string; exact?: boolean }[] }) {
  const pathname = usePathname();
  return (
    <div className="inline-flex rounded-lg border bg-muted/40 p-0.5" role="navigation">
      {items.map((it) => {
        const active = it.exact ? pathname === it.href : pathname.startsWith(it.href);
        return (
          <Link
            key={it.href}
            href={it.href}
            aria-current={active ? "page" : undefined}
            className={cn(
              "rounded-md px-3 py-1 text-sm transition-colors",
              active ? "bg-background font-medium text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {it.label}
          </Link>
        );
      })}
    </div>
  );
}
