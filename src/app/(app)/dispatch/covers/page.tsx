import Link from "next/link";
import { format } from "date-fns";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { auth } from "@/lib/auth";
import { getWorkspaceContext } from "@/lib/data";
import { addDays, driversByIds, getCovers, todayPacific } from "@/lib/dispatch/data";
import { LeadsSearch } from "@/components/app/leads-search";
import { Pagination } from "@/components/app/pagination";
import { CoverFormDialog } from "@/components/app/dispatch/cover-form-dialog";

export const dynamic = "force-dynamic";

const STATUS_TONE: Record<string, string> = {
  open: "bg-amber-100 text-amber-900 dark:bg-amber-500/15 dark:text-amber-300",
  covered: "bg-emerald-100 text-emerald-900 dark:bg-emerald-500/15 dark:text-emerald-300",
  uncovered: "bg-red-100 text-red-900 dark:bg-red-500/15 dark:text-red-300",
};
const STATUS_LABEL: Record<string, string> = { open: "Needs rescue", covered: "Covered", uncovered: "Not covered" };

const PERIODS = [
  { key: "upcoming", label: "Today & ahead" },
  { key: "30d", label: "Last 30 days" },
  { key: "all", label: "All" },
];

const day = (d: string) => format(new Date(`${d}T12:00:00Z`), "MMM d, yyyy");

export default async function CoversPage({
  searchParams,
}: {
  searchParams: Promise<{ period?: string; status?: string; q?: string; page?: string }>;
}) {
  const { active } = await getWorkspaceContext();
  if (!active) return null;
  const sp = await searchParams;
  const today = todayPacific();
  const period = PERIODS.find((p) => p.key === sp.period)?.key ?? (sp.status === "open" ? "upcoming" : "30d");
  const status = sp.status && STATUS_LABEL[sp.status] ? sp.status : null;
  const q = sp.q?.trim() || null;
  const range =
    period === "upcoming" ? { from: today, to: null } : period === "30d" ? { from: addDays(today, -30), to: null } : { from: null, to: null };

  const [{ covers, total, page, totalPages }, session] = await Promise.all([
    getCovers(active.id, { ...range, status, q, page: Math.max(1, Number(sp.page) || 1) }),
    auth(),
  ]);
  const linked = await driversByIds(
    [...new Set(covers.flatMap((c) => [c.driverId, c.rescueDriverId]).filter((x): x is string => !!x))],
  );
  const byId = new Map(linked.map((d) => [d.id, d]));
  const userName = session?.user?.name ?? "";

  const href = (patch: Record<string, string | null>) => {
    const p = new URLSearchParams();
    const merged = { period, status, q, ...patch };
    for (const [k, v] of Object.entries(merged)) if (v) p.set(k, v);
    const s = p.toString();
    return s ? `/dispatch/covers?${s}` : "/dispatch/covers";
  };

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <CardTitle>Absences & covers</CardTitle>
            <CardDescription>
              Drivers call instead of declining; every call lands here with its rescue driver and pay. {total}{" "}
              {total === 1 ? "record" : "records"}.
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="w-full sm:w-56">
              <LeadsSearch initialValue={q ?? ""} />
            </div>
            <CoverFormDialog today={today} userName={userName} />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1 pt-2">
          {PERIODS.map((p) => (
            <Link
              key={p.key}
              href={href({ period: p.key, page: null })}
              className={cn(
                "rounded-full border px-2.5 py-0.5 text-xs",
                p.key === period ? "border-foreground bg-foreground text-background" : "text-muted-foreground hover:bg-accent",
              )}
            >
              {p.label}
            </Link>
          ))}
          <span className="mx-1 h-4 w-px bg-border" />
          {[null, "open", "covered", "uncovered"].map((s) => (
            <Link
              key={s ?? "any"}
              href={href({ status: s, page: null })}
              className={cn(
                "rounded-full border px-2.5 py-0.5 text-xs",
                s === status ? "border-foreground bg-foreground text-background" : "text-muted-foreground hover:bg-accent",
              )}
            >
              {s ? STATUS_LABEL[s] : "Any status"}
            </Link>
          ))}
        </div>
      </CardHeader>
      <CardContent>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Day off</TableHead>
              <TableHead>Driver</TableHead>
              <TableHead>Reason</TableHead>
              <TableHead>Rescue driver</TableHead>
              <TableHead className="text-right">Pay</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Call taken</TableHead>
              <TableHead className="w-0" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {covers.map((c) => {
              const driver = c.driverId ? byId.get(c.driverId) : undefined;
              const rescue = c.rescueDriverId ? byId.get(c.rescueDriverId) : undefined;
              return (
                <TableRow key={c.id} className={c.affectedOn === today ? "bg-accent/40" : undefined}>
                  <TableCell className="text-sm whitespace-nowrap">
                    {c.affectedOn === today ? "Today" : day(c.affectedOn)}
                  </TableCell>
                  <TableCell className="text-sm">
                    {c.driverId ? (
                      <Link href={`/dispatch/drivers/${c.driverId}`} className="font-medium hover:underline">
                        {c.driverName}
                      </Link>
                    ) : (
                      c.driverName
                    )}
                    <div className="text-xs text-muted-foreground">
                      {[driver?.mdd, c.area].filter(Boolean).join(" · ")}
                    </div>
                  </TableCell>
                  <TableCell className="max-w-56 text-sm">
                    <div className="truncate" title={c.reason ?? ""}>{c.reason ?? "—"}</div>
                    {c.runs && <div className="truncate text-xs text-muted-foreground" title={c.runs}>{c.runs}</div>}
                  </TableCell>
                  <TableCell className="text-sm">
                    {c.rescueDriverId ? (
                      <Link href={`/dispatch/drivers/${c.rescueDriverId}`} className="hover:underline">
                        {c.rescueDriverName}
                      </Link>
                    ) : (
                      (c.rescueDriverName ?? <span className="text-muted-foreground">—</span>)
                    )}
                    <div className="text-xs text-muted-foreground">
                      {[rescue?.mdd ?? c.rescueMdd, c.changedInPortalBy ? `swapped by ${c.changedInPortalBy}` : null]
                        .filter(Boolean)
                        .join(" · ")}
                    </div>
                  </TableCell>
                  <TableCell className="text-right text-sm tabular-nums">
                    {c.payment ? `$${Number(c.payment).toFixed(0)}` : "—"}
                  </TableCell>
                  <TableCell>
                    <span className={cn("inline-flex h-5 items-center rounded px-1.5 text-[11px] font-medium", STATUS_TONE[c.status])}>
                      {STATUS_LABEL[c.status] ?? c.status}
                    </span>
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
                    {day(c.calledOn)}
                    {c.receivedBy ? <div>{c.receivedBy}</div> : null}
                  </TableCell>
                  <TableCell>
                    <CoverFormDialog
                      today={today}
                      userName={userName}
                      cover={{
                        id: c.id,
                        calledOn: c.calledOn,
                        affectedOn: c.affectedOn,
                        receivedBy: c.receivedBy,
                        driver: driver ? { id: driver.id, name: driver.name, mdd: driver.mdd, area: driver.area } : null,
                        driverName: c.driverName,
                        area: c.area,
                        reason: c.reason,
                        runs: c.runs,
                        rescue: rescue ? { id: rescue.id, name: rescue.name, mdd: rescue.mdd, area: rescue.area } : null,
                        rescueDriverName: c.rescueDriverName,
                        rescueMdd: c.rescueMdd,
                        changedInPortalBy: c.changedInPortalBy,
                        payment: c.payment,
                        comments: c.comments,
                        status: c.status,
                      }}
                    />
                  </TableCell>
                </TableRow>
              );
            })}
            {covers.length === 0 && (
              <TableRow>
                <TableCell colSpan={8} className="py-10 text-center text-sm text-muted-foreground">
                  No absences in this view.
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
        <Pagination page={page} totalPages={totalPages} />
      </CardContent>
    </Card>
  );
}
