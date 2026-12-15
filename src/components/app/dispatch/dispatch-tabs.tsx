"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Users, CalendarClock, LifeBuoy, PlugZap, MessagesSquare, Megaphone, Workflow, Route, Braces, Magnet } from "lucide-react";
import { cn } from "@/lib/utils";

const TABS = [
  { href: "/dispatch", label: "Drivers", icon: Users, match: (p: string) => p === "/dispatch" || p.startsWith("/dispatch/drivers") },
  { href: "/dispatch/trips", label: "Trips", icon: CalendarClock, match: (p: string) => p.startsWith("/dispatch/trips") },
  { href: "/dispatch/covers", label: "Absences & covers", icon: LifeBuoy, match: (p: string) => p.startsWith("/dispatch/covers") },
  { href: "/dispatch/routes", label: "Routes", icon: Route, match: (p: string) => p.startsWith("/dispatch/routes") },
  { href: "/dispatch/sources", label: "Sources", icon: Magnet, match: (p: string) => p.startsWith("/dispatch/sources") },
  { href: "/dispatch/messages", label: "Messages", icon: MessagesSquare, match: (p: string) => p.startsWith("/dispatch/messages") },
  { href: "/dispatch/broadcasts", label: "Broadcasts", icon: Megaphone, match: (p: string) => p.startsWith("/dispatch/broadcasts") },
  { href: "/dispatch/automations", label: "Automations", icon: Workflow, match: (p: string) => p.startsWith("/dispatch/automations") },
  { href: "/dispatch/api", label: "API", icon: Braces, match: (p: string) => p.startsWith("/dispatch/api") },
  { href: "/dispatch/connector", label: "Portal connector", icon: PlugZap, match: (p: string) => p.startsWith("/dispatch/connector") },
];

export function DispatchTabs() {
  const pathname = usePathname();
  return (
    <nav className="flex gap-1 overflow-x-auto overflow-y-hidden border-b [scrollbar-width:none]" aria-label="Dispatch">
      {TABS.map((t) => {
        const active = t.match(pathname);
        return (
          <Link
            key={t.href}
            href={t.href}
            aria-current={active ? "page" : undefined}
            className={cn(
              "-mb-px inline-flex items-center gap-1.5 border-b-2 px-3 py-2 text-sm font-medium transition-colors",
              active
                ? "border-primary text-foreground"
                : "border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            <t.icon className="h-4 w-4" />
            {t.label}
          </Link>
        );
      })}
    </nav>
  );
}
