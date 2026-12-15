import Link from "next/link";
import { format } from "date-fns";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { StatusBadge } from "@/components/app/dispatch/badges";
import { ConfirmLeadButton, MatchLeadsButton } from "@/components/app/dispatch/lead-matching";
import { getWorkspaceContext } from "@/lib/data";
import { getSourceReport } from "@/lib/dispatch/lead-link";

export const dynamic = "force-dynamic";

const usd = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : "—");

/**
 * Where the roster came from: every driver traced back to the lead that found
 * them — by channel, by Meta campaign (with what the campaign cost), and the
 * drivers still waiting for someone to confirm their lead.
 */
export default async function SourcesPage() {
  const { active } = await getWorkspaceContext();
  if (!active) return null;
  const r = await getSourceReport(active.id);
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

      {r.campaigns.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>By campaign</CardTitle>
            <CardDescription>
              Click a campaign to see its drivers. Spend is the campaign&apos;s lifetime spend as synced from the ad platform, so cost
              per active driver is spend ÷ active drivers that came from that campaign.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Campaign</TableHead>
                  <TableHead className="text-right">Active drivers</TableHead>
                  <TableHead className="text-right">All drivers</TableHead>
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
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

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
