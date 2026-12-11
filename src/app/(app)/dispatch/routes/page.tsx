import Link from "next/link";
import { formatDistanceToNowStrict } from "date-fns";
import { Sparkles } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { getWorkspaceContext } from "@/lib/data";
import { getConnectorState } from "@/lib/dispatch/connector-data";
import { getRoutes, weeklyPay, type PortalRoute } from "@/lib/dispatch/portal-views";

export const dynamic = "force-dynamic";

const money = (n: number | null) => (n == null ? "—" : `$${n.toLocaleString("en-US", { maximumFractionDigits: 0 })}`);

function times(r: PortalRoute) {
  const s = r.schedules[0];
  if (!s) return "—";
  return `${s.firstPickup?.time ?? "—"}–${s.lastDropoff?.time ?? "—"}`;
}

function place(r: PortalRoute) {
  const s = r.schedules[0];
  return s?.firstPickup?.name ?? s?.lastDropoff?.name ?? s?.firstPickup?.city ?? "";
}

function RoutesTable({ rows, offers }: { rows: Awaited<ReturnType<typeof getRoutes>>; offers?: boolean }) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Route</TableHead>
          {!offers && <TableHead>Driver</TableHead>}
          <TableHead>Days</TableHead>
          <TableHead>Times</TableHead>
          <TableHead>Dates</TableHead>
          <TableHead className="text-right">Est. / week</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map(({ route: r, driverMdd }) => (
          <TableRow key={r.id}>
            <TableCell className="max-w-72 text-sm">
              <div className="truncate" title={r.routeName ?? ""}>
                {r.routeName}
              </div>
              <div className="truncate text-xs text-muted-foreground">
                {[place(r), r.pickupAmPm.join("/"), r.requirements.length ? r.requirements.join(", ") : null].filter(Boolean).join(" · ")}
              </div>
            </TableCell>
            {!offers && (
              <TableCell className="text-sm">
                {r.driverId ? (
                  <Link href={`/dispatch/drivers/${r.driverId}`} className="font-medium hover:text-primary hover:underline">
                    {r.driverName}
                  </Link>
                ) : r.driverName ? (
                  <span title="Not on the roster">{r.driverName}</span>
                ) : (
                  <span className="text-amber-700 dark:text-amber-400">No driver</span>
                )}
                <div className="text-xs text-muted-foreground">
                  {[driverMdd ? `MDD ${driverMdd}` : null, r.substitutes.length ? `${r.substitutes.length} sub${r.substitutes.length === 1 ? "" : "s"}` : null]
                    .filter(Boolean)
                    .join(" · ")}
                </div>
              </TableCell>
            )}
            <TableCell className="text-xs">{r.tripDays.join(" ") || r.schedules[0]?.day || "—"}</TableCell>
            <TableCell className="text-xs whitespace-nowrap tabular-nums">{times(r)}</TableCell>
            <TableCell className="text-xs whitespace-nowrap text-muted-foreground tabular-nums">
              {r.startDate ?? "—"}
              {r.endDate ? ` → ${r.endDate}` : ""}
            </TableCell>
            <TableCell className="text-right text-sm tabular-nums">{money(weeklyPay(r))}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

export default async function RoutesPage({ searchParams }: { searchParams: Promise<{ q?: string; show?: string }> }) {
  const { active } = await getWorkspaceContext();
  if (!active) return null;
  const sp = await searchParams;
  const q = sp.q?.trim() || null;
  const unassigned = sp.show === "unassigned";
  const [offers, routes, allRoutes, connector] = await Promise.all([
    getRoutes(active.id, { status: "open" }),
    getRoutes(active.id, { status: "accepted", q, unassigned }),
    getRoutes(active.id, { status: "accepted" }),
    getConnectorState(active.id),
  ]);
  const noDriver = allRoutes.filter((r) => !r.route.driverCode).length;
  const weekly = allRoutes.reduce((s, r) => s + (weeklyPay(r.route) ?? 0), 0);
  const delivered = connector?.datasets?.routes?.deliveredAt;

  return (
    <div className="space-y-5">
      <Card className={cn(offers.length > 0 && "border-emerald-300 dark:border-emerald-500/40")}>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Sparkles className={cn("h-4 w-4", offers.length ? "text-emerald-500" : "text-muted-foreground")} />
            Open offers · {offers.length}
          </CardTitle>
          <CardDescription>
            Routes EverDriven is offering right now. Accept them in the portal — this list checks every 30 minutes.
          </CardDescription>
        </CardHeader>
        {offers.length > 0 && (
          <CardContent>
            <RoutesTable rows={offers} offers />
          </CardContent>
        )}
      </Card>

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <CardTitle>Standing routes</CardTitle>
              <CardDescription>
                {allRoutes.length} routes · {money(weekly)} a week estimated
                {noDriver ? ` · ${noDriver} without a driver` : ""}
                {delivered ? ` · updated ${formatDistanceToNowStrict(new Date(delivered), { addSuffix: true })}` : ""}
              </CardDescription>
            </div>
            <form className="flex items-center gap-2">
              <Input name="q" defaultValue={q ?? ""} placeholder="Route or driver" className="h-8 w-48" aria-label="Search routes" />
              {unassigned && <input type="hidden" name="show" value="unassigned" />}
            </form>
          </div>
          <div className="flex gap-1 pt-1">
            {[
              { key: "", label: "All" },
              { key: "unassigned", label: `No driver · ${noDriver}` },
            ].map((f) => (
              <Link
                key={f.key}
                href={`/dispatch/routes?${new URLSearchParams({ ...(q ? { q } : {}), ...(f.key ? { show: f.key } : {}) })}`}
                className={cn(
                  "rounded-full border px-2.5 py-0.5 text-xs",
                  (f.key === "unassigned") === unassigned ? "border-foreground bg-foreground text-background" : "text-muted-foreground hover:bg-accent",
                )}
              >
                {f.label}
              </Link>
            ))}
          </div>
        </CardHeader>
        <CardContent>
          {routes.length ? (
            <RoutesTable rows={routes} />
          ) : (
            <p className="py-8 text-center text-sm text-muted-foreground">
              {allRoutes.length ? "No routes match." : "No routes yet — they arrive with the next read from the portal."}
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
