import Link from "next/link";
import { format } from "date-fns";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { StatusBadge } from "@/components/app/dispatch/badges";
import { ConfirmLeadButton, MatchLeadsButton } from "@/components/app/dispatch/lead-matching";
import { getWorkspaceContext } from "@/lib/data";
import { DEFAULT_SPEND_PERIOD, getSourceReport, SPEND_PERIODS, type SpendPeriod } from "@/lib/dispatch/lead-link";

export const dynamic = "force-dynamic";

const usd = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : "—");

/**
 * Where the roster came from: every driver traced back to the lead that found
 * them — by channel, by Meta campaign (with what the campaign cost), and the
 * drivers still waiting for someone to confirm their lead.
 */
export default async function SourcesPage({ searchParams }: { searchParams: Promise<{ period?: string }> }) {
  const { active } = await getWorkspaceContext();
  if (!active) return null;
  const sp = await searchParams;
  const period: SpendPeriod = sp.period && sp.period in SPEND_PERIODS ? (sp.period as SpendPeriod) : DEFAULT_SPEND_PERIOD;
  const r = await getSourceReport(active.id, period);
  const periodLabel = SPEND_PERIODS[period].label.toLowerCase();
  const activeTotal = r.sources.reduce((s, x) => s + x.active, 0);
  const activeLinked = r.sources.filter((s) => s.source !== "unlinked").reduce((s, x) => s + x.active, 0);

  return (
    <div className="space-y-5">
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <CardTitle>Drivers by source</CardTitle>
              <CardDescription>
                {r.linked} of {r.total} drivers are linked to the lead they came from ({pct(r.linked, r.total)}); {activeLinked} of{" "}
                {activeTotal} active. Linked by phone or email automatically every night, and when a lead enters Contractor Compliance.
              </CardDescription>
            </div>
            <MatchLeadsButton />
          </div>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Source</TableHead>
                <TableHead className="text-right">Active</TableHead>
                <TableHead className="text-right">Share of active</TableHead>
                <TableHead className="text-right">Onboarding</TableHead>
                <TableHead className="text-right">On hold</TableHead>
                <TableHead className="text-right">Inactive</TableHead>
                <TableHead className="text-right">Total</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {r.sources.map((s) => (
                <TableRow key={s.source} className={s.source === "unlinked" ? "text-muted-foreground" : undefined}>
                  <TableCell>
                    <Link href={`/dispatch/drivers?source=${s.source}`} className="font-medium hover:text-primary hover:underline">
                      {s.label}
                    </Link>
                  </TableCell>
                  <TableCell className="text-right font-medium tabular-nums">{s.active}</TableCell>
                  <TableCell className="text-right tabular-nums">{pct(s.active, activeTotal)}</TableCell>
                  <TableCell className="text-right tabular-nums">{s.onboarding || "—"}</TableCell>
                  <TableCell className="text-right tabular-nums">{s.onHold || "—"}</TableCell>
                  <TableCell className="text-right tabular-nums">{s.inactive || "—"}</TableCell>
                  <TableCell className="text-right tabular-nums">{s.total}</TableCell>
                </TableRow>
              ))}
              {r.sources.length === 0 && (
                <TableRow>
                  <TableCell colSpan={7} className="py-10 text-center text-sm text-muted-foreground">
                    No drivers yet.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <CardTitle>By campaign</CardTitle>
              <CardDescription>
                What each campaign spent {period === "all" ? "since it started" : `in the ${periodLabel}`}, and the drivers whose
                lead came in {period === "all" ? "from it" : "in that same window"}. Cost per active driver = spend ÷ those
                drivers that are active today.
              </CardDescription>
            </div>
            <nav aria-label="Period" className="inline-flex rounded-lg border p-0.5 text-xs">
              {(Object.keys(SPEND_PERIODS) as SpendPeriod[]).map((k) => (
                <Link
                  key={k}
                  href={k === DEFAULT_SPEND_PERIOD ? "/dispatch/sources" : `/dispatch/sources?period=${k}`}
                  aria-current={k === period ? "page" : undefined}
                  scroll={false}
                  className={
                    k === period
                      ? "rounded-md bg-muted px-2.5 py-1 font-medium text-foreground"
                      : "rounded-md px-2.5 py-1 text-muted-foreground hover:text-foreground"
                  }
                >
                  {SPEND_PERIODS[k].label}
                </Link>
              ))}
            </nav>
          </div>
          {r.activeTotal > 0 && r.activeLinked < r.activeTotal && (
            <p className="mt-2 rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">
              Only {r.activeLinked} of {r.activeTotal} active drivers are linked to the lead they came from. The rest don&apos;t count
              toward any campaign, so cost per active driver reads higher than it really is until more drivers are linked.
            </p>
          )}
        </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Campaign</TableHead>
                  <TableHead className="text-right">Active today</TableHead>
                  <TableHead className="text-right">Drivers</TableHead>
                  <TableHead className="text-right">Spend</TableHead>
                  <TableHead className="text-right">Cost per active driver</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {r.campaigns.map((c) => (
                  <TableRow key={c.campaignId}>
                    <TableCell className="max-w-md truncate">
                      <Link href={`/dispatch/drivers?campaign=${c.campaignId}`} className="font-medium hover:text-primary hover:underline">
                        {c.name}
                      </Link>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {c.active ? (
                        <Link href={`/dispatch/drivers?campaign=${c.campaignId}&status=active`} className="hover:text-primary hover:underline">
                          {c.active}
                        </Link>
                      ) : (
                        0
                      )}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      <Link href={`/dispatch/drivers?campaign=${c.campaignId}`} className="hover:text-primary hover:underline">
                        {c.total}
                      </Link>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{c.spend ? usd(c.spend) : "—"}</TableCell>
                    <TableCell className="text-right font-medium tabular-nums">{c.costPerActive ? usd(c.costPerActive) : "—"}</TableCell>
                  </TableRow>
                ))}
                {r.campaigns.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={5} className="py-10 text-center text-sm text-muted-foreground">
                      No campaign spent money or brought a driver {period === "all" ? "yet" : `in the ${periodLabel}`}.
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </CardContent>
        </Card>

      <Card>
        <CardHeader>
          <CardTitle>Needs a look</CardTitle>
          <CardDescription>
            Drivers with no lead linked whose exact name matches a lead. A name alone is never linked automatically — confirm the
            ones that are the same person.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Driver</TableHead>
                <TableHead>Possible lead</TableHead>
                <TableHead className="w-0" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {r.review.flatMap((d) =>
                d.candidates.map((c, i) => (
                  <TableRow key={`${d.driverId}:${c.leadId}`}>
                    <TableCell>
                      {i === 0 && (
                        <>
                          <Link href={`/dispatch/drivers/${d.driverId}`} className="font-medium hover:text-primary hover:underline">
                            {d.name}
                          </Link>
                          <div className="mt-0.5 flex items-center gap-1.5">
                            <StatusBadge status={d.status} hasRoutes />
                            {d.mdd && <span className="font-mono text-xs text-muted-foreground">MDD {d.mdd}</span>}
                          </div>
                        </>
                      )}
                    </TableCell>
                    <TableCell className="text-sm">
                      <Link href={`/leads?lead=${c.leadId}`} className="hover:underline">
                        {c.name ?? "Unnamed lead"}
                      </Link>
                      <span className="text-muted-foreground">
                        {" "}
                        · {c.source} · {format(c.createdAt, "MMM d, yyyy")}
                      </span>
                    </TableCell>
                    <TableCell>
                      <ConfirmLeadButton driverId={d.driverId} leadId={c.leadId} />
                    </TableCell>
                  </TableRow>
                )),
              )}
              {r.review.length === 0 && (
                <TableRow>
                  <TableCell colSpan={3} className="py-8 text-center text-sm text-muted-foreground">
                    Nothing to review.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
