import Link from "next/link";
import { formatDistanceToNowStrict } from "date-fns";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { LeadsSearch } from "@/components/app/leads-search";
import { LeadsFilter } from "@/components/app/leads-filter";
import { Pagination } from "@/components/app/pagination";
import { ExportMenu } from "@/components/app/export-menu";
import { CallDriverButton } from "@/components/app/dispatch/call-driver-button";
import { DriverFormDialog } from "@/components/app/dispatch/driver-form-dialog";
import { EligibilityBadge, StatusBadge } from "@/components/app/dispatch/badges";
import { getWorkspaceContext } from "@/lib/data";
import { exportAccess } from "@/lib/permissions";
import { getDispatchStats, getDriverAreas, getDriverDirectory } from "@/lib/dispatch/data";
import { ACTIVE_LEAD_SOURCES, LEAD_SOURCE_LABELS } from "@/lib/lead-source";
import { getDriverCampaigns } from "@/lib/dispatch/lead-link";

export const dynamic = "force-dynamic";

function Stat({ label, value, hint, href, tone }: { label: string; value: React.ReactNode; hint?: string; href?: string; tone?: "warn" }) {
  const body = (
    <div className="rounded-lg border bg-card px-3.5 py-3 transition-colors hover:bg-accent/40">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className={`mt-1 truncate font-semibold tabular-nums ${typeof value === "string" ? "text-lg leading-8" : "text-2xl"} ${tone === "warn" ? "text-amber-600 dark:text-amber-400" : ""}`}>{value}</div>
      {hint && <div className="mt-0.5 truncate text-xs text-muted-foreground">{hint}</div>}
    </div>
  );
  return href ? <Link href={href}>{body}</Link> : body;
}

export default async function DriversPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; area?: string; status?: string; language?: string; source?: string; campaign?: string; page?: string }>;
}) {
  const { active } = await getWorkspaceContext();
  if (!active) return null;
  const sp = await searchParams;
  const q = sp.q?.trim() || null;
  const [stats, dir, areas, exportMode, campaigns] = await Promise.all([
    getDispatchStats(active.id),
    getDriverDirectory(active.id, {
      q,
      area: sp.area ?? null,
      status: sp.status ?? null,
      language: sp.language ?? null,
      source: sp.source ?? null,
      campaign: sp.campaign ?? null,
      page: Math.max(1, Number(sp.page) || 1),
    }),
    getDriverAreas(active.id),
    exportAccess(active.id),
    getDriverCampaigns(active.id),
  ]);
  const campaignName = sp.campaign ? (campaigns.find((c) => c.id === sp.campaign)?.name ?? "this campaign") : null;

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Stat label="Active drivers" value={stats.drivers.active} hint={`${stats.drivers.noRoutes} without routes`} href="/dispatch?status=active" />
        <Stat label="Onboarding" value={stats.drivers.onboarding} hint="Hired, not driving yet" href="/dispatch?status=onboarding" />
        <Stat label="Runs today" value={stats.trips.total} hint={`${stats.trips.inProgress} in progress`} href="/dispatch/trips" />
        <Stat label="Not accepted today" value={stats.trips.notAccepted} hint={`${stats.trips.declined} declined`} href="/dispatch/trips?show=attention" tone={stats.trips.notAccepted + stats.trips.declined > 0 ? "warn" : undefined} />
        <Stat label="Absences ahead" value={stats.covers.upcoming} hint={`${stats.covers.open} still need a rescue`} href="/dispatch/covers?status=open" tone={stats.covers.open > 0 ? "warn" : undefined} />
        <Stat
          label="Portal sync"
          value={stats.lastUpload ? formatDistanceToNowStrict(stats.lastUpload.at, { addSuffix: true }) : "Never"}
          
          hint={stats.lastUpload ? `${stats.lastUpload.rows} runs in the last file` : "Waiting for the EverDriven connector"}
        />
      </div>

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <CardTitle>Drivers</CardTitle>
              <CardDescription>
                {dir.total} {dir.total === 1 ? "driver" : "drivers"}
                {q ? ` matching “${q}”` : ""}
                {campaignName ? ` from ${campaignName}` : ""}
              </CardDescription>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <LeadsFilter
                param="status"
                icon="stage"
                title="Status"
                allLabel="All statuses"
                activeValue={sp.status ?? null}
                options={[
                  { value: "active", label: "Active" },
                  { value: "no_routes", label: "Active — no routes" },
                  { value: "onboarding", label: "Onboarding" },
                  { value: "on_hold", label: "On hold" },
                  { value: "inactive", label: "Inactive" },
                ]}
              />
              <LeadsFilter
                param="area"
                icon="city"
                title="Area"
                allLabel="All areas"
                activeValue={sp.area ?? null}
                options={areas.map((a) => ({ value: a, label: a }))}
              />
              <LeadsFilter
                param="language"
                icon="source"
                title="Language"
                allLabel="Any language"
                activeValue={sp.language ?? null}
                options={[
                  { value: "es", label: "Spanish" },
                  { value: "en", label: "English" },
                  { value: "pt", label: "Portuguese" },
                ]}
              />
              <LeadsFilter
                param="source"
                icon="source"
                title="Source"
                allLabel="Any source"
                activeValue={sp.source ?? null}
                options={[
                  ...ACTIVE_LEAD_SOURCES.map((s) => ({ value: s, label: LEAD_SOURCE_LABELS[s] })),
                  { value: "unlinked", label: "Not linked to a lead" },
                ]}
              />
              {campaigns.length > 0 && (
                <LeadsFilter
                  param="campaign"
                  icon="adset"
                  title="Campaign"
                  allLabel="Any campaign"
                  activeValue={sp.campaign ?? null}
                  options={campaigns.map((c) => ({ value: c.id, label: `${c.name} (${c.drivers})` }))}
                />
              )}
              <ExportMenu dataset="dispatch" access={exportMode} />
              <DriverFormDialog />
              <div className="w-full sm:w-64">
                <LeadsSearch initialValue={q ?? ""} />
              </div>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Driver</TableHead>
                <TableHead>MDD</TableHead>
                <TableHead>Area</TableHead>
                <TableHead>Eligibility</TableHead>
                <TableHead className="text-right">Runs today</TableHead>
                <TableHead className="text-right" title="Absences in the last 30 days">Absences</TableHead>
                <TableHead className="text-right" title="Declined runs in the last 30 days">Declined</TableHead>
                <TableHead>Last touch</TableHead>
                <TableHead className="w-0" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {dir.drivers.map((d) => (
                <TableRow key={d.id}>
                  <TableCell>
                    <Link href={`/dispatch/drivers/${d.id}`} className="font-medium hover:text-primary hover:underline">
                      {d.name}
                    </Link>
                    <div className="mt-0.5 flex items-center gap-1.5">
                      <StatusBadge status={d.status} hasRoutes={d.hasRoutes} />
                      {d.language && (
                        <Badge variant="outline" className="h-4 px-1.5 text-[10px] uppercase">
                          {d.language}
                        </Badge>
                      )}
                    </div>
                    {d.campaign && <div className="mt-0.5 max-w-64 truncate text-xs text-muted-foreground" title={d.campaign}>{d.campaign}</div>}
                  </TableCell>
                  <TableCell className="font-mono text-xs">{d.mdd ?? "—"}</TableCell>
                  <TableCell className="text-sm">{d.area ?? "—"}</TableCell>
                  <TableCell>
                    <EligibilityBadge value={d.eligibility} />
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{d.tripsToday || "—"}</TableCell>
                  <TableCell className="text-right tabular-nums">{d.absences30d || "—"}</TableCell>
                  <TableCell className={`text-right tabular-nums ${d.declined30d > 0 ? "font-medium text-red-600 dark:text-red-400" : ""}`}>
                    {d.declined30d || "—"}
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground">
                    {d.lastTouchAt ? formatDistanceToNowStrict(d.lastTouchAt, { addSuffix: true }) : "—"}
                  </TableCell>
                  <TableCell>
                    <CallDriverButton driverId={d.id} phone={d.phone} size="icon-sm" variant="ghost" />
                  </TableCell>
                </TableRow>
              ))}
              {dir.drivers.length === 0 && (
                <TableRow>
                  <TableCell colSpan={9} className="py-10 text-center text-sm text-muted-foreground">
                    {q || sp.area || sp.status || sp.language || sp.source || sp.campaign ? "No drivers match." : "No drivers yet. Add one, or import the roster."}
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
          <Pagination page={dir.page} totalPages={dir.totalPages} />
        </CardContent>
      </Card>
    </div>
  );
}
