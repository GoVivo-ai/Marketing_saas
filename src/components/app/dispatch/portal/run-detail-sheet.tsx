"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Accessibility, ArrowDownToLine, ArrowUpFromLine, Car, Home, School, ShieldAlert } from "lucide-react";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import type { PortalRunStop, PortalRunTrip } from "@/lib/db/schema";
import { TripStatusBadge } from "@/components/app/dispatch/badges";
import { CallDriverButton } from "@/components/app/dispatch/call-driver-button";
import { RunMap } from "./run-map";

export interface RunDetail {
  id: string;
  routeName: string;
  runDate: string;
  runState: string | null;
  miles: string | null;
  passengers: number | null;
  driverId: string | null;
  driverName: string | null;
  driverCode: string | null;
  driverMdd: string | null;
  driverPhone: string | null;
  substitute: boolean;
  plate: string | null;
  stops: PortalRunStop[];
  riders: PortalRunTrip[];
  requirements: string[];
  equipment: { name: string; count: number }[];
  /** When the portal last showed it, in the workspace's time zone. */
  updatedLabel: string;
}

/** "13:05" → "1:05 PM" */
function ampm(t: string | null) {
  if (!t) return "—";
  const [h, m] = t.split(":").map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

const KIND = {
  pickup: { label: "Pick up", icon: ArrowUpFromLine, tone: "text-sky-600 dark:text-sky-400" },
  dropoff: { label: "Drop off", icon: ArrowDownToLine, tone: "text-emerald-600 dark:text-emerald-400" },
  both: { label: "Pick up & drop off", icon: ArrowUpFromLine, tone: "text-sky-600 dark:text-sky-400" },
  stop: { label: "Stop", icon: ArrowUpFromLine, tone: "text-muted-foreground" },
} as const;

export function RunDetailSheet({ run }: { run: RunDetail | null }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const close = () => {
    const q = new URLSearchParams(params.toString());
    q.delete("run");
    router.push(q.size ? `${pathname}?${q}` : pathname, { scroll: false });
  };
  const needs = [
    ...(run?.riders.some((r) => r.monitor) ? ["Monitor on board"] : []),
    ...(run?.requirements ?? []),
    ...(run?.equipment.map((e) => `${e.count > 1 ? `${e.count}× ` : ""}${e.name}`) ?? []),
    ...new Set(run?.riders.flatMap((r) => [...r.requirements, ...r.equipment]) ?? []),
  ];

  return (
    <Sheet open={!!run} onOpenChange={(o) => !o && close()}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-md">
        {run && (
          <>
            <SheetHeader>
              <SheetTitle className="pr-6">{run.routeName}</SheetTitle>
              <SheetDescription className="flex flex-wrap items-center gap-x-2 gap-y-1">
                {run.runState && <TripStatusBadge status={run.runState} />}
                <span>
                  {[run.miles ? `${run.miles} mi` : null, run.passengers != null ? `${run.passengers} rider${run.passengers === 1 ? "" : "s"}` : null]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </SheetDescription>
            </SheetHeader>

            <div className="space-y-5 px-4 pb-6">
              <div className="flex items-center justify-between gap-3 rounded-lg border p-3">
                <div className="min-w-0 text-sm">
                  {run.driverId ? (
                    <Link href={`/dispatch/drivers/${run.driverId}`} className="font-medium hover:underline">
                      {run.driverName}
                    </Link>
                  ) : (
                    <span className="font-medium">{run.driverName ?? "No driver"}</span>
                  )}
                  {run.substitute && (
                    <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-medium text-amber-900 dark:bg-amber-500/15 dark:text-amber-300">
                      Substitute
                    </span>
                  )}
                  <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    {[run.driverMdd ? `MDD ${run.driverMdd}` : null, run.driverCode ? `ID ${run.driverCode}` : null].filter(Boolean).join(" · ")}
                    {run.plate && (
                      <span className="inline-flex items-center gap-1">
                        <Car className="h-3 w-3" /> {run.plate}
                      </span>
                    )}
                  </p>
                </div>
                {run.driverId && <CallDriverButton driverId={run.driverId} phone={run.driverPhone} size="sm" variant="outline" />}
              </div>

              <RunMap key={run.id} runId={run.id} />

              <ol className="relative space-y-4 before:absolute before:top-2 before:bottom-2 before:left-[13px] before:w-px before:bg-border">
                {run.stops.map((s) => {
                  const k = KIND[s.kind as keyof typeof KIND] ?? KIND.stop;
                  const Icon = k.icon;
                  const home = !s.name;
                  return (
                    <li key={s.order} className="relative flex gap-3">
                      <span className={cn("z-10 mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full border bg-background", k.tone)}>
                        <Icon className="h-3.5 w-3.5" />
                      </span>
                      <div className="min-w-0 flex-1 text-sm">
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="font-medium tabular-nums">{ampm(s.time)}</span>
                          <span className="text-xs text-muted-foreground">{k.label}</span>
                        </div>
                        <p className="flex items-center gap-1.5 text-muted-foreground">
                          {home ? <Home className="h-3.5 w-3.5 shrink-0" /> : <School className="h-3.5 w-3.5 shrink-0" />}
                          <span className="truncate">{home ? "Rider's home" : s.name}</span>
                          {s.city && <span className="shrink-0 text-xs">· {s.city}</span>}
                        </p>
                      </div>
                    </li>
                  );
                })}
              </ol>

              {run.riders.length > 0 && (
                <div className="space-y-2">
                  <p className="text-xs font-medium text-muted-foreground">Riders</p>
                  <ul className="divide-y rounded-lg border text-sm">
                    {run.riders.map((r, i) => (
                      <li key={r.number ?? i} className="flex items-center justify-between gap-2 px-3 py-2">
                        <span className="text-muted-foreground">
                          Trip {r.number ?? i + 1}
                          {r.serviceLevel ? ` · ${r.serviceLevel.replace(/([a-z])(\d|[A-Z])/g, "$1 $2")}` : ""}
                        </span>
                        {r.state && <TripStatusBadge status={r.state} />}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {needs.length > 0 && (
                <div className="space-y-2">
                  <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                    <ShieldAlert className="h-3.5 w-3.5" /> Requirements
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {[...new Set(needs)].map((n) => (
                      <span key={n} className="inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs">
                        {/seat|wheel|chair/i.test(n) && <Accessibility className="h-3 w-3" />}
                        {n}
                      </span>
                    ))}
                  </div>
                </div>
              )}


              <p className="text-[11px] text-muted-foreground">
                From the EverDriven portal · updated {run.updatedLabel}. Riders&apos;
                names, addresses and stop notes stay in the portal; homes are mapped only by ZIP code or town.
              </p>
            </div>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}
