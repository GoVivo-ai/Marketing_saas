"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

const ITEMS = [
  { href: "/dispatch/automations", label: "Built-in", hint: "The 8 standard automations" },
  { href: "/dispatch/automations/flows", label: "Custom flows", hint: "Your own: trigger, conditions, actions" },
];

/** Built-in automations and custom flows side by side. */
export function AutomationsNav() {
  const pathname = usePathname();
  return (
    <nav aria-label="Automations" className="inline-flex rounded-lg border bg-muted/40 p-0.5">
      {ITEMS.map((i) => {
        const active = i.href === "/dispatch/automations" ? pathname === i.href : pathname.startsWith(i.href);
        return (
          <Link
            key={i.href}
            href={i.href}
            title={i.hint}
            aria-current={active ? "page" : undefined}
            className={cn(
              "rounded-md px-3 py-1.5 text-sm font-medium transition-colors",
              active ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {i.label}
          </Link>
        );
      })}
    </nav>
  );
}
