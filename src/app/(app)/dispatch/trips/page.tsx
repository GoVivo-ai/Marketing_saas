import Link from "next/link";
import { format, formatDistanceToNowStrict } from "date-fns";
import { AlertTriangle } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { getWorkspaceContext } from "@/lib/data";
import { getDispatchStats, getTripDays, getTripsForDay, todayPacific } from "@/lib/dispatch/data";
import { type TripBucket } from "@/lib/dispatch/trips";
import { CallDriverButton } from "@/components/app/dispatch/call-driver-button";
import { TripStatusBadge } from "@/components/app/dispatch/badges";
import { PortalRefresh } from "@/components/app/dispatch/portal-refresh";
import { getConnectorState } from "@/lib/dispatch/connector-data";
import { getPortalRun, getPortalRunsForDay, matchRun } from "@/lib/dispatch/portal-views";
import { RunDetailSheet, type RunDetail } from "@/components/app/dispatch/portal/run-detail-sheet";

export const dynamic = "force-dynamic";

type Trip = Awaited<ReturnType<typeof getTripsForDay>>[number];

const FILTERS: { key: string; label: string; buckets: TripBucket[] | null }[] = [
  { key: "all", label: "All", buckets: null },
  { key: "attention", label: "Needs attention", buckets: ["not_accepted", "declined"] },
  { key: "in_progress", label: "Accepted / on the road", buckets: ["in_progress"] },
  { key: "closed", label: "Closed", buckets: ["closed"] },
];

function TripsTable({
  trips,
  showSince,
  detail,
}: {
  trips: Trip[];
  showSince?: boolean;
  /** Trip id → link to its portal detail, when the portal has it. */
  detail: Map<string, string>;
}) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Time</TableHead>
          <TableHead>Run</TableHead>
          <TableHead>Driver</TableHead>
          <TableHead>Status</TableHead>
          {showSince && <TableHead>For</TableHead>}
          <TableHead className="text-right">Stops · pax · mi</TableHead>
          <TableHead className="w-0" />
        </TableRow>
      </TableHeader>
      <TableBody>
        {trips.map((t) => (
          <TableRow key={t.id}>
            <TableCell className="text-xs whitespace-nowrap tabular-nums">
              {t.start}
              {t.end ? <span className="text-muted-foreground">–{t.end}</span> : null}
            </TableCell>
            <TableCell className="max-w-72 truncate text-sm" title={t.run}>
              {detail.get(t.id) ? (
                <Link href={detail.get(t.id)!} scroll={false} className="underline-offset-2 hover:text-primary hover:underline">
                  {t.run}
                </Link>
              ) : (
                t.run
              )}
            </TableCell>
            <TableCell className="text-sm">
              {t.driverId ? (
                <Link href={`/dispatch/drivers/${t.driverId}`} className="font-medium hover:text-primary hover:underline">
                  {t.driverName}
                </Link>
              ) : (
                <span title="Not on the roster — check the MDD">{t.driverName ?? "—"}</span>
              )}
              <div className="text-xs text-muted-foreground">
                {[t.driverMdd, t.driverArea, t.driverLanguage?.toUpperCase()].filter(Boolean).join(" · ")}
              </div>
            </TableCell>
            <TableCell>
              <TripStatusBadge status={t.status} />
            </TableCell>
            {showSince && (
              <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
                {formatDistanceToNowStrict(t.statusChangedAt)}
              </TableCell>
            )}
            <TableCell className="text-right text-xs text-muted-foreground tabular-nums">
              {[t.stops ?? "—", t.passengers ?? "—", t.miles ?? "—"].join(" · ")}
            </TableCell>
            <TableCell>
              {t.driverId && <CallDriverButton driverId={t.driverId} phone={t.driverPhone} size="icon-sm" variant="ghost" />}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

export default async function TripsPage({
  searchParams,
}: {
  searchParams: Promise<{ day?: string; show?: string; run?: string }>;
}) {
  const { active } = await getWorkspaceContext();
  if (!active) return null;
  const sp = await searchParams;
  const today = todayPacific();
  const day = sp.day && /^\d{4}-\d{2}-\d{2}$/.test(sp.day) ? sp.day : today;
  const filter = FILTERS.find((f) => f.key === sp.show) ?? FILTERS[0];

  const [days, all, stats, connector, portalRuns, opened] = await Promise.all([
    getTripDays(active.id),
    getTripsForDay(active.id, day),
    getDispatchStats(active.id),
    getConnectorState(active.id),
    getPortalRunsForDay(active.id, day),
    sp.run && /^[0-9a-f-]{36}$/.test(sp.run) ? getPortalRun(active.id, sp.run) : Promise.resolve(null),
  ]);
  const dayList = [...new Set([...days, today])].sort();
  const attention = all.filter((t) => t.bucket === "not_accepted" || t.bucket === "declined");
  const shown = filter.buckets ? all.filter((t) => filter.buckets!.includes(t.bucket)) : all;
  const counts = Object.fromEntries(
    FILTERS.map((f) => [f.key, f.buckets ? all.filter((t) => f.buckets!.includes(t.bucket)).length : all.length]),
  );
  const unmatched = all.filter((t) => !t.driverId).length;
  const href = (params: Record<string, string>) => {
    const q = new URLSearchParams({ ...(day !== today ? { day } : {}), ...(filter.key !== "all" ? { show: filter.key } : {}), ...params });
    for (const [k, v] of [...q.entries()]) if (!v) q.delete(k);
    const s = q.toString();
    return s ? `/dispatch/trips?${s}` : "/dispatch/trips";
  };

  const detail = new Map<string, string>();
  for (const t of all) {
    const id = matchRun(portalRuns, t.run, t.start);
    if (id) detail.set(t.id, href({ run: id }));
  }
  const runDetail: RunDetail | null = opened
    ? {
        ...opened.run,
        driverMdd: opened.driverMdd,
        driverPhone: opened.driverPhone,
        updatedLabel: opened.run.lastSeenAt.toLocaleTimeString("en-US", {
          hour: "numeric",
          minute: "2-digit",
          timeZone: connector?.timezone ?? "America/Los_Angeles",
        }),
      }
    : null;

  return (
    <div className="space-y-5">
      <RunDetailSheet run={runDetail} />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1">
          {dayList.map((d) => (
            <Link
              key={d}
              href={href({ day: d === today ? "" : d })}
              className={cn(
                "rounded-md border px-2.5 py-1 text-sm",
                d === day ? "border-primary bg-primary text-primary-foreground" : "hover:bg-accent",
              )}
            >
              {d === today ? "Today" : format(new Date(`${d}T12:00:00Z`), "EEE MMM d")}
            </Link>
          ))}
        </div>
        <PortalRefresh
          state={{
            configured: !!connector,
            enabled: connector?.enabled ?? false,
            online: connector?.online ?? false,
            agentState: connector?.agentState ?? null,
            lastCheckedAt: (connector?.lastCheckedAt ?? stats.lastUpload?.at ?? null)?.toISOString() ?? null,
            inFlightId: connector?.inFlightId ?? null,
          }}
        />
      </div>

      {day === today && attention.length > 0 && filter.key === "all" && (
        <Card className="border-amber-300 dark:border-amber-500/40">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <AlertTriangle className="h-4 w-4 text-amber-500" />
              Needs attention · {attention.length}
            </CardTitle>
            <CardDescription>
              Runs not accepted yet, or declined. Call the drivers who haven&apos;t answered the reminder.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <TripsTable trips={attention} showSince detail={detail} />
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <CardTitle>{day === today ? "Today's runs" : format(new Date(`${day}T12:00:00Z`), "EEEE, MMMM d")}</CardTitle>
              <CardDescription>
                {all.length} runs
                {unmatched ? ` · ${unmatched} with a driver not on the roster` : ""}
              </CardDescription>
            </div>
            <div className="flex flex-wrap gap-1">
              {FILTERS.map((f) => (
                <Link
                  key={f.key}
                  href={href({ show: f.key === "all" ? "" : f.key })}
                  className={cn(
                    "rounded-full border px-2.5 py-0.5 text-xs",
                    f.key === filter.key ? "border-foreground bg-foreground text-background" : "text-muted-foreground hover:bg-accent",
                  )}
                >
                  {f.label} <span className="tabular-nums">{counts[f.key]}</span>
                </Link>
              ))}
            </div>
          </div>
        </CardHeader>
        <CardContent>
          {shown.length ? (
            <TripsTable trips={shown} showSince={filter.key === "attention"} detail={detail} />
          ) : (
            <p className="py-8 text-center text-sm text-muted-foreground">
              {all.length ? "No runs in this view." : "No runs for this day yet."}
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
