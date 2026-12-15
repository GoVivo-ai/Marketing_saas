"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { CalendarDays, Car, Clock, Eye, EyeOff, ExternalLink, Loader2, MapPin, Route, UserRound } from "lucide-react";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { PortalLookupView, PortalRunStop, PortalRunTrip } from "@/lib/db/schema";
import { TripStatusBadge } from "@/components/app/dispatch/badges";
import { CallDriverButton } from "@/components/app/dispatch/call-driver-button";
import { lookUpRun, readRunLookup } from "@/lib/actions/dispatch";

export interface RunDetail {
  id: string;
  vehicleRunId: number;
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
const minutes = (t: string | null) => (t ? Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5)) : null);
/** "2026-12-15" → "12/15/26", as the portal writes it. */
const shortDate = (d: string) => `${d.slice(5, 7)}/${d.slice(8, 10)}/${d.slice(2, 4)}`;
/** "Curb2Curb" → "Curb 2 Curb" */
const spaced = (s: string) => s.replace(/([a-z])(\d|[A-Z])/g, "$1 $2");

function Card({ title, action, children, className }: { title: string; action?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <section className={cn("rounded-lg border bg-card p-4 shadow-xs", className)}>
      <div className="mb-3 flex items-center justify-between gap-2">
        <h3 className="text-[11px] font-medium tracking-[0.12em] text-muted-foreground uppercase">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}

function Provides({ title, items }: { title: string; items: string[] }) {
  return (
    <div className="space-y-0.5">
      <p className="text-sm font-medium">{title}</p>
      {items.length ? (
        items.map((i) => (
          <p key={i} className="text-sm text-muted-foreground">
            {spaced(i)}
          </p>
        ))
      ) : (
        <p className="text-sm text-muted-foreground">Nothing</p>
      )}
    </div>
  );
}

type Reveal =
  | { state: "idle" }
  | { state: "asking"; picked: boolean }
  | { state: "shown"; view: PortalLookupView }
  | { state: "error"; message: string };

/** Asks the connector for this run in full and holds the answer only in this screen's memory. */
function useReveal(runId: string) {
  const [reveal, setReveal] = useState<Reveal>({ state: "idle" });
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const ask = async () => {
    setReveal({ state: "asking", picked: false });
    const r = await lookUpRun(runId);
    if (!r.ok) return setReveal({ state: "error", message: r.message });
    const started = Date.now();
    const check = async () => {
      const s = await readRunLookup(r.id);
      if (s.status === "done") return setReveal({ state: "shown", view: s.view });
      if (s.status === "error") return setReveal({ state: "error", message: s.message });
      if (Date.now() - started > 3.5 * 60_000) return setReveal({ state: "error", message: "The portal took too long to answer. Try again." });
      setReveal({ state: "asking", picked: s.picked });
      timer.current = setTimeout(check, 2000);
    };
    timer.current = setTimeout(check, 1500);
  };
  const hide = () => {
    if (timer.current) clearTimeout(timer.current);
    setReveal({ state: "idle" });
  };
  return { reveal, ask, hide };
}

function RunBody({ run }: { run: RunDetail }) {
  const { reveal, ask, hide } = useReveal(run.id);
  const live = reveal.state === "shown" ? reveal.view : null;
  const liveStop = new Map(live?.stops.map((s) => [s.order, s]) ?? []);

  const first = run.stops[0]?.time ?? null;
  const last = run.stops.at(-1)?.time ?? null;
  const span = minutes(first) != null && minutes(last) != null ? minutes(last)! - minutes(first)! : null;
  const monitor = run.riders.some((r) => r.monitor);
  const driverProvides = [...(monitor ? ["Monitor"] : []), ...run.equipment.map((e) => `${e.count > 1 ? `${e.count}× ` : ""}${e.name}`)];
  const byNumber = new Map(run.riders.map((r) => [r.number, r]));

  const where = (s: PortalRunStop) => {
    const l = liveStop.get(s.order);
    if (l?.address) return l.address;
    const area = [s.city, [s.state, s.zip].filter(Boolean).join(" ")].filter(Boolean).join(", ");
    if (s.name) return [s.address, area].filter(Boolean).join(", ") || "—";
    return area ? `Rider's home · ${area}` : "Rider's home";
  };
  const who = (s: PortalRunStop, kind: "pickUp" | "dropOff") => {
    const l = liveStop.get(s.order);
    if (l) return l[kind];
    const nums = kind === "pickUp" ? s.pickups : s.dropoffs;
    return (nums ?? []).map((n) => {
      const t = byNumber.get(n);
      return `Trip ${n}${t?.serviceLevel ? ` · ${spaced(t.serviceLevel)}` : ""}`;
    });
  };

  return (
    <div className="space-y-4 px-4 pb-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2 rounded-full border bg-muted/40 py-1 pr-3 pl-1 text-sm">
          <span className="flex size-6 items-center justify-center rounded-full bg-background">
            <UserRound className="h-3.5 w-3.5 text-muted-foreground" />
          </span>
          {run.driverId ? (
            <Link href={`/dispatch/drivers/${run.driverId}`} className="truncate font-medium hover:underline">
              {run.driverName}
            </Link>
          ) : (
            <span className="truncate font-medium">{run.driverName ?? "No driver"}</span>
          )}
          {run.substitute && (
            <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-medium text-amber-900 dark:bg-amber-500/15 dark:text-amber-300">
              Substitute
            </span>
          )}
          <span className="hidden items-center gap-1.5 text-xs text-muted-foreground sm:inline-flex">
            {[run.driverMdd ? `MDD ${run.driverMdd}` : null, run.driverCode ? `ID ${run.driverCode}` : null].filter(Boolean).join(" · ")}
            {run.plate && (
              <span className="inline-flex items-center gap-1">
                <Car className="h-3 w-3" /> {run.plate}
              </span>
            )}
          </span>
        </div>
        <div className="flex items-center gap-2">
          {run.driverId && <CallDriverButton driverId={run.driverId} phone={run.driverPhone} size="sm" variant="outline" />}
          <Button
            size="sm"
            variant="outline"
            render={<a href={`https://sp.everdriven.com/vehicleRun/${run.vehicleRunId}`} target="_blank" rel="noreferrer" />}
          >
            <ExternalLink className="h-3.5 w-3.5" /> EverDriven
          </Button>
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] md:items-start">
        <div className="space-y-4">
          <Card title="Overview">
            <ul className="space-y-2.5 text-sm">
              <li className="flex items-center gap-2.5">
                <CalendarDays className="h-4 w-4 text-muted-foreground" /> {shortDate(run.runDate)}
              </li>
              <li className="flex items-center gap-2.5">
                <Clock className="h-4 w-4 text-muted-foreground" />
                {ampm(first)} – {ampm(last)}
                {span != null && span >= 0 && <span className="text-muted-foreground">({span}m)</span>}
              </li>
              <li className="flex items-center gap-2.5">
                <Route className="h-4 w-4 text-muted-foreground" /> {run.miles ? `${run.miles} Miles` : "—"}
              </li>
            </ul>
          </Card>

          <Card title="Equipment">
            <div className="space-y-3">
              <Provides title="Driver Provides" items={driverProvides} />
              <Provides title="Passengers Provides" items={run.requirements} />
            </div>
          </Card>

          <Card title="Passengers">
            {live ? (
              <ul className="space-y-1.5 text-sm">
                {live.passengers.map((p) => (
                  <li key={p} className="flex items-center gap-2">
                    <UserRound className="h-4 w-4 text-muted-foreground" /> {p}
                  </li>
                ))}
              </ul>
            ) : run.riders.length ? (
              <ul className="divide-y text-sm">
                {run.riders.map((r, i) => {
                  const extra = [...new Set([...r.requirements, ...r.equipment])];
                  return (
                    <li key={r.number ?? i} className="py-2 first:pt-0 last:pb-0">
                      <div className="flex items-center justify-between gap-2">
                        <span className="flex items-center gap-2">
                          <UserRound className="h-4 w-4 text-muted-foreground" />
                          Trip {r.number ?? i + 1}
                          {r.serviceLevel && <span className="text-muted-foreground">· {spaced(r.serviceLevel)}</span>}
                        </span>
                        {r.state && <TripStatusBadge status={r.state} />}
                      </div>
                      {(extra.length > 0 || r.monitor) && (
                        <p className="mt-1 pl-6 text-xs text-muted-foreground">
                          {[...(r.monitor ? ["Monitor"] : []), ...extra.map(spaced)].join(" · ")}
                        </p>
                      )}
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">No riders listed.</p>
            )}
          </Card>
        </div>

        <Card
          title="Trip"
          action={
            reveal.state === "shown" ? (
              <Button size="sm" variant="ghost" onClick={hide}>
                <EyeOff className="h-3.5 w-3.5" /> Hide
              </Button>
            ) : (
              <Button size="sm" variant="outline" onClick={ask} disabled={reveal.state === "asking"}>
                {reveal.state === "asking" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Eye className="h-3.5 w-3.5" />}
                Show addresses &amp; names
              </Button>
            )
          }
        >
          {reveal.state === "asking" && (
            <p className="mb-3 rounded-md bg-muted/60 px-3 py-2 text-xs text-muted-foreground">
              {reveal.picked ? "Reading this run from the portal…" : "Waiting for the connector to ask the portal…"} Usually under a minute.
            </p>
          )}
          {reveal.state === "error" && (
            <p className="mb-3 rounded-md bg-destructive/10 px-3 py-2 text-xs text-destructive">{reveal.message}</p>
          )}
          {live && (
            <p className="mb-3 rounded-md bg-sky-50 px-3 py-2 text-xs text-sky-900 dark:bg-sky-500/10 dark:text-sky-200">
              From the portal just now. Shown only on this screen — Martech doesn&apos;t keep riders&apos; names or home addresses.
            </p>
          )}

          <ol>
            {run.stops.map((s, i) => {
              const up = who(s, "pickUp");
              const off = who(s, "dropOff");
              const both = up.length > 0 && off.length > 0;
              const label = both ? "Pick-Up and Drop-Off" : up.length || s.kind === "pickup" ? "Pick-Up" : off.length || s.kind === "dropoff" ? "Drop-Off" : "Stop";
              const group = (title: string, list: string[]) =>
                list.length > 0 && (
                  <div className="space-y-1">
                    {both && <p className="text-[10px] font-medium tracking-[0.12em] text-muted-foreground uppercase">{title}</p>}
                    {list.map((p, k) => (
                      <p key={`${p}-${k}`} className="flex items-center gap-2 text-sm">
                        <UserRound className="h-4 w-4 text-muted-foreground" /> {p}
                      </p>
                    ))}
                  </div>
                );
              return (
                <li key={s.order} className="relative flex gap-3 pb-6 last:pb-0">
                  {i < run.stops.length - 1 && <span className="absolute top-6 bottom-0 left-[9px] w-px bg-border" aria-hidden />}
                  <MapPin className="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground" />
                  <div className="min-w-0 flex-1 space-y-2">
                    <div>
                      <div className="flex items-baseline justify-between gap-3">
                        <p className="font-medium">{label}</p>
                        <p className="shrink-0 text-sm tabular-nums">{ampm(s.time)}</p>
                      </div>
                      {s.name && <p className="text-sm">{s.name}</p>}
                      <p className="text-sm text-muted-foreground">{where(s)}</p>
                    </div>
                    {group("Pick-Up", up)}
                    {group("Drop-Off", off)}
                  </div>
                </li>
              );
            })}
          </ol>
        </Card>
      </div>

      <p className="text-[11px] text-muted-foreground">
        From the EverDriven portal · updated {run.updatedLabel}. Riders&apos; names and home addresses aren&apos;t stored in
        Martech: &ldquo;Show addresses &amp; names&rdquo; asks the portal for this one run and shows them only here.
      </p>
    </div>
  );
}

export function RunDetailSheet({ run }: { run: RunDetail | null }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const close = () => {
    const q = new URLSearchParams(params.toString());
    q.delete("run");
    router.push(q.size ? `${pathname}?${q}` : pathname, { scroll: false });
  };

  return (
    <Sheet open={!!run} onOpenChange={(o) => !o && close()}>
      <SheetContent className="w-full overflow-y-auto bg-muted data-[side=right]:w-full data-[side=right]:sm:max-w-4xl">
        {run && (
          <>
            <SheetHeader>
              <p className="text-[11px] font-medium tracking-[0.12em] text-muted-foreground uppercase">Run</p>
              <SheetTitle className="pr-6 text-xl">{run.routeName}</SheetTitle>
              <SheetDescription className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span>Vehicle Run {run.vehicleRunId}</span>
                {run.runState && <TripStatusBadge status={run.runState} />}
              </SheetDescription>
            </SheetHeader>
            <RunBody key={run.id} run={run} />
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}
