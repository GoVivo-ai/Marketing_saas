"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, useSyncExternalStore } from "react";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import {
  ChevronDown,
  Menu,
  LayoutDashboard,
  Megaphone,
  Target,
  Inbox,
  Columns3,
  PhoneOutgoing,
  Sparkles,
  FileBarChart,
  Bus,
  Headset,
  PhoneCall,
  Settings,
  TerminalSquare,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { SupportDialog } from "./support-dialog";
import { LegalLinks } from "./legal-links";
import { WorkspaceSwitcher } from "./workspace-switcher";
import { VivoLogo } from "./vivo-logo";
import type { WorkspaceInfo } from "@/lib/data";

type NavItem = { href: string; label: string; icon: typeof LayoutDashboard };
type NavGroup = { label: string; items: NavItem[] };

// The rail is organised by module. Marketing is the campaign side, Contact is
// where leads get worked, Reports is read-only analysis, Operations is the
// dispatch team's world. Roles see whole modules, not scattered links.
const NAV_GROUPS: NavGroup[] = [
  {
    label: "Marketing",
    items: [
      { href: "/dashboard", label: "Overview", icon: LayoutDashboard },
      { href: "/planner", label: "Planner", icon: Target },
      { href: "/campaigns", label: "Campaigns", icon: Megaphone },
    ],
  },
  {
    label: "Contact",
    items: [
      { href: "/leads", label: "Leads", icon: Inbox },
      { href: "/leads/queue", label: "Contact Queue", icon: PhoneOutgoing },
      { href: "/leads/pipeline", label: "Pipeline", icon: Columns3 },
    ],
  },
  {
    label: "Reports",
    items: [
      { href: "/insights", label: "AI Insights", icon: Sparkles },
      { href: "/reports", label: "Funnel", icon: FileBarChart },
      { href: "/reports/agents", label: "Agent Activity", icon: Headset },
      { href: "/reports/calls", label: "Daily Calls", icon: PhoneCall },
    ],
  },
  {
    label: "Operations",
    items: [{ href: "/dispatch", label: "Dispatch", icon: Bus }],
  },
];

// The folded modules live in localStorage, exposed as a tiny external store
// so the rail renders the same on the server and on first paint (everything
// open) and then picks up the saved folds.
const COLLAPSED_KEY = "vivo.sidebar.collapsed";
const listeners = new Set<() => void>();
// In-memory copy so folding still works for the session when storage is
// blocked (private mode); it just won't survive a reload.
let memory: string | null = null;
function readCollapsed(): string {
  if (memory !== null) return memory;
  try {
    return localStorage.getItem(COLLAPSED_KEY) ?? "[]";
  } catch {
    return "[]";
  }
}
function writeCollapsed(labels: string[]) {
  memory = JSON.stringify(labels);
  try {
    localStorage.setItem(COLLAPSED_KEY, memory);
  } catch {
    // Storage blocked; the in-memory copy carries the session.
  }
  listeners.forEach((l) => l());
}
function subscribeCollapsed(cb: () => void) {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

// Agents only work their leads: the Contact module.
const AGENT_HREFS = new Set(["/leads", "/leads/queue", "/leads/pipeline"]);

// Modules still in development (see DEV_MODULES in lib/permissions): shown
// only to accounts on the preview list whose role can use them, with a "dev" tag.
const DEV_HREFS = new Set(["/dispatch"]);

// The dispatch team only works the Operations module.
const OPERATIONS_HREFS = new Set(["/dispatch"]);

export function AppSidebar({
  workspaces,
  activeWorkspaceId,
  role,
  isAgent,
  canDispatch,
}: {
  workspaces: WorkspaceInfo[];
  activeWorkspaceId: string | null;
  role?: string;
  isAgent?: boolean;
  /** Dispatch is its own grant: Vivo agents taking driver calls get it on top of Contact. */
  canDispatch?: boolean;
}) {
  const pathname = usePathname();
  const [mobileOpen, setMobileOpen] = useState(false);
  const active =
    workspaces.find((w) => w.id === activeWorkspaceId) ?? workspaces[0];
  const clientLogo = active?.logoUrl ?? null;

  const isOperations = role === "operations";
  const allowed = isOperations
    ? OPERATIONS_HREFS
    : isAgent
      ? AGENT_HREFS
      : null;
  // Filter inside each module, then drop the modules that end up empty so a
  // role never sees a heading with nothing under it.
  const visible = (href: string) =>
    href === "/dispatch" ? !!canDispatch : allowed ? allowed.has(href) : true;
  const groups = NAV_GROUPS.map((g) => ({
    ...g,
    items: g.items.filter((n) => visible(n.href)),
  })).filter((g) => g.items.length > 0);

  // Which modules the user has folded. Persisted per browser so the rail
  // opens the way they left it. Any module folds, including the one you are
  // in; landing on a page inside a folded module unfolds it (below).
  const collapsed = useSyncExternalStore(
    subscribeCollapsed,
    readCollapsed,
    () => "[]",
  );
  const folded = new Set(JSON.parse(collapsed) as string[]);
  const toggle = (label: string) => {
    if (folded.has(label)) folded.delete(label);
    else folded.add(label);
    writeCollapsed([...folded]);
  };
  // Arriving on a page whose module is folded (a link from inside a page, a
  // bookmark) opens that module so the active link is visible.
  const currentGroup = groups.find((g) =>
    g.items.some((n) => n.href === pathname),
  )?.label;
  useEffect(() => {
    if (!currentGroup) return;
    const now = new Set(JSON.parse(readCollapsed()) as string[]);
    if (!now.has(currentGroup)) return;
    now.delete(currentGroup);
    writeCollapsed([...now]);
  }, [pathname, currentGroup]);

  // One way into Settings: its own section nav (Account, Workspace,
  // Connections, Clients & team…) lives inside, gated per role there, so the
  // rail doesn't repeat those links.
  const bottomNav = [
    { href: "/settings/general", label: "Settings", icon: Settings, match: "/settings" },
    // Developers get their own dashboard: maintenance mode + system status.
    ...(role === "developer"
      ? [{ href: "/dev", label: "Developer", icon: TerminalSquare }]
      : []),
  ];

  // Support = open a ticket with the Vivo Assistant (Slack follow-up). Agency
  // users file from here; clients keep their own channels.
  const showSupport =
    role === "agency_admin" || role === "agency_member" || role === "developer";

  const item = (href: string, label: string, Icon: typeof LayoutDashboard, match?: string) => (
    <Link
      key={href}
      href={href}
      className={cn(
        "flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors",
        // Exact match only: /reports/agents must not light "Funnel" too.
        // A section entry (Settings) stays lit on every page under it.
        (match ? pathname === match || pathname.startsWith(`${match}/`) : pathname === href)
          ? "bg-primary/10 text-primary"
          : "text-muted-foreground hover:bg-muted hover:text-foreground",
      )}
    >
      <Icon className="h-4 w-4" />
      {label}
      {DEV_HREFS.has(href) && (
        <span
          title="In development: only visible to developers"
          className="ml-auto rounded border border-amber-400/40 bg-amber-400/10 px-1.5 py-px font-mono text-[10px] font-semibold uppercase leading-4 tracking-wide text-amber-300"
        >
          dev
        </span>
      )}
    </Link>
  );

  const body = (
    <>
      <div className="px-5 py-5">
        <div className="flex items-center gap-3">
          <VivoLogo className="h-7 w-auto shrink-0" />
          {clientLogo && (
            <>
              {/* Divider between the Vivo logo and the active client's logo. */}
              <span className="h-9 w-px shrink-0 bg-border" />
              {/* Forced white so any brand logo reads cleanly on the dark rail. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={clientLogo}
                alt={active?.name ?? "Client logo"}
                className="h-10 w-auto max-w-[140px] shrink-0 object-contain"
                style={{ filter: "brightness(0) invert(1)" }}
              />
            </>
          )}
        </div>
        <p className="mt-1.5 text-xs text-muted-foreground">MarTech Platform</p>
      </div>

      <div className="px-3 pb-2">
        <WorkspaceSwitcher workspaces={workspaces} activeId={activeWorkspaceId} />
      </div>

      <nav className="rail-scroll flex-1 space-y-2 overflow-y-auto px-3 py-2">
        {groups.map((g) => {
          const open = !folded.has(g.label);
          return (
            <div key={g.label}>
              {/* A heading only earns its place when there is more than one
                module to tell apart. */}
              {groups.length > 1 && (
                <button
                  type="button"
                  onClick={() => toggle(g.label)}
                  aria-expanded={open}
                  className="flex w-full items-center justify-between rounded-lg px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground/70 transition-colors hover:bg-muted/60 hover:text-foreground"
                >
                  {g.label}
                  <ChevronDown
                    className={cn(
                      "h-3.5 w-3.5 transition-transform duration-200",
                      !open && "-rotate-90",
                    )}
                  />
                </button>
              )}
              {/* Grid-rows trick: animates height between 0 and auto. */}
              <div
                className={cn(
                  "grid transition-[grid-template-rows] duration-200 ease-out",
                  open ? "grid-rows-[1fr]" : "grid-rows-[0fr]",
                )}
              >
                {/* `inert` keeps the clipped links out of clicks and tab order. */}
                <div className="min-h-0 overflow-hidden" inert={!open}>
                  <div className="space-y-1 pt-0.5">
                    {g.items.map((n) => item(n.href, n.label, n.icon))}
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </nav>

      <nav className="space-y-1 border-t px-3 py-3">
        {showSupport && <SupportDialog />}
        {bottomNav.map((n) => item(n.href, n.label, n.icon, "match" in n ? n.match : undefined))}
        <LegalLinks className="px-3 pt-2" />
      </nav>
    </>
  );

  return (
    <>
      {/* The `dark` class scopes the navy brand look to the rail: the sidebar
        keeps the VIVO identity while the content canvas stays light gray.
        From lg up it's a fixed rail; below that it slides in from a menu button. */}
      <aside className="dark hidden h-screen w-60 shrink-0 flex-col border-r bg-sidebar text-sidebar-foreground lg:flex">{body}</aside>
      <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
        <button
          type="button"
          onClick={() => setMobileOpen(true)}
          aria-label="Open menu"
          className="fixed top-2.5 left-3 z-40 flex size-9 items-center justify-center rounded-lg text-foreground hover:bg-muted lg:hidden"
        >
          <Menu className="h-5 w-5" />
        </button>
        <SheetContent
          side="left"
          showCloseButton={false}
          className="dark w-72 gap-0 border-r bg-sidebar p-0 text-sidebar-foreground data-[side=left]:w-72"
        >
          <SheetTitle className="sr-only">Menu</SheetTitle>
          {/* Following a link closes the menu. */}
          <div
            className="flex h-full flex-col"
            onClick={(e) => {
              if ((e.target as HTMLElement).closest("a")) setMobileOpen(false);
            }}
          >
            {body}
          </div>
        </SheetContent>
      </Sheet>
    </>
  );
}
