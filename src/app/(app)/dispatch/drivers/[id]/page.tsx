import Link from "next/link";
import { notFound } from "next/navigation";
import { format, formatDistanceToNowStrict } from "date-fns";
import {
  ArrowDownLeft,
  ArrowLeft,
  ArrowUpRight,
  PhoneMissed,
  CalendarX2,
  ClipboardCheck,
  LifeBuoy,
  Mail,
  MapPin,
  MessageSquareText,
  Phone,
  PhoneCall,
  ShieldAlert,
  Siren,
  UserRound,
  XCircle,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { auth } from "@/lib/auth";
import { getWorkspaceContext } from "@/lib/data";
import { getDriverProfile, type TimelineItem } from "@/lib/dispatch/data";
import { displayPhone } from "@/lib/dispatch/normalize";
import { CallDriverButton } from "@/components/app/dispatch/call-driver-button";
import { DriverFormDialog } from "@/components/app/dispatch/driver-form-dialog";
import { DriverNoteForm } from "@/components/app/dispatch/driver-note-form";
import { CoverFormDialog } from "@/components/app/dispatch/cover-form-dialog";
import { EligibilityBadge, StatusBadge, TripStatusBadge } from "@/components/app/dispatch/badges";
import { MessageStatus, INTENT_LABEL } from "@/components/app/dispatch/messaging/bits";
import { TextDriverDialog } from "@/components/app/dispatch/messaging/text-driver-dialog";
import { TextingFlags } from "@/components/app/dispatch/messaging/texting-flags";
import { KIND_LABEL } from "@/lib/dispatch/messaging/config";
import { getMessagingSetup } from "@/lib/dispatch/messaging/data";
import { getDriverPortal, weeklyPay } from "@/lib/dispatch/portal-views";
import { getDriverLead, getLeadSuggestions } from "@/lib/dispatch/lead-link";
import { DriverLeadLink } from "@/components/app/dispatch/driver-lead-link";

export const dynamic = "force-dynamic";

const EVENT_META: Record<string, { label: string; icon: typeof Phone; tone: string }> = {
  note: { label: "Note", icon: MessageSquareText, tone: "text-muted-foreground" },
  call: { label: "Call", icon: PhoneCall, tone: "text-sky-600 dark:text-sky-400" },
  declined: { label: "Declined a run", icon: XCircle, tone: "text-red-600 dark:text-red-400" },
  incident: { label: "Incident", icon: Siren, tone: "text-orange-600 dark:text-orange-400" },
  compliance: { label: "Compliance", icon: ClipboardCheck, tone: "text-emerald-600 dark:text-emerald-400" },
  status: { label: "Status", icon: UserRound, tone: "text-muted-foreground" },
};

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[8.5rem_1fr] gap-2 py-1.5 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{children ?? "—"}</dd>
    </div>
  );
}

function TimelineEntry({ item, tz }: { item: TimelineItem; tz: string }) {
  if (item.type === "message") {
    const incoming = item.direction === "in";
    const Icon = item.channel === "call" ? PhoneMissed : incoming ? ArrowDownLeft : ArrowUpRight;
    const intent = item.intent ? INTENT_LABEL[item.intent] : "";
    return (
      <li className="relative flex gap-3 pb-5">
        <span
          className={`mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full border bg-background ${incoming ? "text-sky-600 dark:text-sky-400" : "text-muted-foreground"}`}
        >
          <Icon className="h-3.5 w-3.5" />
        </span>
        <div className="min-w-0 flex-1 text-sm">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <span className="font-medium">
              {KIND_LABEL[item.kind] ?? item.kind}
              {intent ? ` · ${intent}` : ""}
            </span>
            <span className="text-xs text-muted-foreground">
              {new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }).format(item.at)}
              {item.author ? ` · ${item.author}` : ""}
            </span>
            {!incoming && item.status !== "sent" && <MessageStatus status={item.status} error={item.error} />}
          </div>
          {item.body && <p className="line-clamp-4 whitespace-pre-wrap text-muted-foreground">{item.body}</p>}
        </div>
      </li>
    );
  }
  if (item.type === "cover") {
    const absent = item.role === "absent";
    return (
      <li className="relative flex gap-3 pb-5">
        <span className={`mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full border bg-background ${absent ? "text-amber-600 dark:text-amber-400" : "text-emerald-600 dark:text-emerald-400"}`}>
          {absent ? <CalendarX2 className="h-3.5 w-3.5" /> : <LifeBuoy className="h-3.5 w-3.5" />}
        </span>
        <div className="min-w-0 flex-1 text-sm">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <span className="font-medium">{absent ? "Absent" : "Covered a run"}</span>
            <span className="text-xs text-muted-foreground">{format(new Date(`${item.affectedOn}T12:00:00Z`), "EEE, MMM d, yyyy")}</span>
          </div>
          <p className="text-muted-foreground">
            {absent
              ? [item.reason, item.otherDriver ? `Covered by ${item.otherDriver}` : item.status === "open" ? "Still needs a rescue driver" : item.status === "uncovered" ? "Couldn't be covered" : null]
                  .filter(Boolean)
                  .join(" · ")
              : `For ${item.otherDriver ?? "another driver"}${item.payment ? ` · $${Number(item.payment).toFixed(0)}` : ""}`}
          </p>
          {item.comments && <p className="mt-0.5 text-xs text-muted-foreground">{item.comments}</p>}
        </div>
      </li>
    );
  }
  const meta = EVENT_META[item.kind] ?? EVENT_META.note;
  const Icon = meta.icon;
  return (
    <li className="relative flex gap-3 pb-5">
      <span className={`mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full border bg-background ${meta.tone}`}>
        <Icon className="h-3.5 w-3.5" />
      </span>
      <div className="min-w-0 flex-1 text-sm">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className="font-medium">{meta.label}</span>
          <span className="text-xs text-muted-foreground">
            {format(item.at, "EEE, MMM d, yyyy")}
            {item.author
              ? ` · ${item.author}`
              : typeof item.meta?.by === "string"
                ? ` · ${item.meta.by}`
                : item.meta?.source === "everdriven"
                  ? " · EverDriven portal"
                  : ""}
          </span>
        </div>
        {item.body && <p className="whitespace-pre-wrap text-muted-foreground">{item.body}</p>}
      </div>
    </li>
  );
}

export default async function DriverProfilePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { active } = await getWorkspaceContext();
  if (!active) notFound();
  const profile = await getDriverProfile(active.id, id);
  if (!profile) notFound();
  const { driver, timeline, trips, stats, today } = profile;
  const [session, setup, portal, leadInfo, suggestions] = await Promise.all([
    auth(),
    getMessagingSetup(active.id),
    getDriverPortal(active.id, id),
    driver.leadId ? getDriverLead(active.id, driver.leadId) : Promise.resolve(null),
    driver.leadId ? Promise.resolve([]) : getLeadSuggestions(active.id, driver),
  ]);
  const routesPay = portal.routes.filter((r) => r.driverId === driver.id).reduce((sum, r) => sum + (weeklyPay(r) ?? 0), 0);
  const initials = driver.name
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0])
    .join("")
    .toUpperCase();
  const tz = setup.settings.timezone;
  const eq = driver.equipment ?? {};
  const upcoming = trips.filter((t) => t.tripDate >= today);
  const recent = trips.filter((t) => t.tripDate < today);

  return (
    <div className="space-y-5">
      <Link href="/dispatch/drivers" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-3.5 w-3.5" /> All drivers
      </Link>

      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 items-start gap-3">
          {driver.photoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={driver.photoUrl} alt="" className="size-12 shrink-0 rounded-full border object-cover" />
          ) : (
            <span className="flex size-12 shrink-0 items-center justify-center rounded-full border bg-muted text-sm font-medium text-muted-foreground">
              {initials}
            </span>
          )}
          <div className="min-w-0">
          <h2 className="text-xl font-semibold tracking-tight">{driver.name}</h2>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
            <StatusBadge status={driver.status} hasRoutes={driver.hasRoutes} />
            <span className="font-mono">MDD {driver.mdd ?? "pending"}</span>
            {driver.area && (
              <span className="inline-flex items-center gap-1">
                <MapPin className="h-3.5 w-3.5" />
                {driver.area}
                {driver.state ? `, ${driver.state}` : ""}
              </span>
            )}
            {driver.language && <span>{driver.language === "es" ? "Spanish" : driver.language === "pt" ? "Portuguese" : "English"}</span>}
            <EligibilityBadge value={driver.eligibility} />
          </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <CallDriverButton driverId={driver.id} phone={driver.phone} label={`Call ${driver.name.split(" ")[0]}`} />
          {driver.phone && (
            <TextDriverDialog driver={{ id: driver.id, name: driver.name, mdd: driver.mdd, area: driver.area }} />
          )}
          <CoverFormDialog
            today={today}
            userName={session?.user?.name ?? ""}
            presetDriver={{ id: driver.id, name: driver.name, mdd: driver.mdd, area: driver.area }}
          />
          <DriverFormDialog driver={driver} />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {[
          { label: "Absences · 90 days", value: stats.absences90d },
          { label: "Declined runs · 90 days", value: stats.declined90d, warn: stats.declined90d > 0 },
          { label: "Covered for others · 90 days", value: stats.rescues90d },
          { label: "Incidents · 90 days", value: stats.incidents90d, warn: stats.incidents90d > 0 },
        ].map((s) => (
          <div key={s.label} className="rounded-lg border bg-card px-3.5 py-3">
            <div className="text-xs text-muted-foreground">{s.label}</div>
            <div className={`mt-1 text-2xl font-semibold tabular-nums ${s.warn ? "text-red-600 dark:text-red-400" : ""}`}>{s.value}</div>
          </div>
        ))}
      </div>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="space-y-5">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Timeline</CardTitle>
            </CardHeader>
            <CardContent className="space-y-5">
              <DriverNoteForm driverId={driver.id} today={today} />
              {timeline.length ? (
                <ol className="relative before:absolute before:top-2 before:bottom-6 before:left-3.5 before:w-px before:bg-border">
                  {timeline.map((item) => (
                    <TimelineEntry key={`${item.type}-${item.id}-${"role" in item ? item.role : ""}`} item={item} tz={tz} />
                  ))}
                </ol>
              ) : (
                <p className="text-sm text-muted-foreground">Nothing on record yet.</p>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Runs</CardTitle>
            </CardHeader>
            <CardContent>
              {trips.length === 0 ? (
                <p className="text-sm text-muted-foreground">No runs from the EverDriven portal in the last two weeks.</p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Day</TableHead>
                      <TableHead>Run</TableHead>
                      <TableHead>Time</TableHead>
                      <TableHead>Status</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {[...upcoming.reverse(), ...recent].map((t) => (
                      <TableRow key={t.id} className={t.tripDate === today ? "bg-accent/40" : undefined}>
                        <TableCell className="text-xs whitespace-nowrap">
                          {t.tripDate === today ? "Today" : format(new Date(`${t.tripDate}T12:00:00Z`), "EEE MMM d")}
                        </TableCell>
                        <TableCell className="text-sm">{t.run}</TableCell>
                        <TableCell className="text-xs whitespace-nowrap tabular-nums">
                          {t.start}
                          {t.end ? `–${t.end}` : ""}
                        </TableCell>
                        <TableCell>
                          <TripStatusBadge status={t.status} />
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
          {portal.routes.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Standing routes</CardTitle>
                <p className="text-xs text-muted-foreground">
                  From EverDriven.{routesPay > 0 ? ` About $${routesPay.toLocaleString("en-US", { maximumFractionDigits: 0 })} a week estimated across the routes they drive.` : ""}
                </p>
              </CardHeader>
              <CardContent>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Route</TableHead>
                      <TableHead>Days</TableHead>
                      <TableHead>Times</TableHead>
                      <TableHead className="text-right">Est. / week</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {portal.routes.map((r) => {
                      const sub = r.driverId !== driver.id;
                      const s0 = r.schedules[0];
                      const pay = weeklyPay(r);
                      return (
                        <TableRow key={r.id}>
                          <TableCell className="text-sm">
                            {r.routeName}
                            {sub && (
                              <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-medium text-amber-900 dark:bg-amber-500/15 dark:text-amber-300">
                                Substitute{r.driverName ? ` for ${r.driverName}` : ""}
                              </span>
                            )}
                            <div className="text-xs text-muted-foreground">{[r.startDate, r.endDate].filter(Boolean).join(" → ")}</div>
                          </TableCell>
                          <TableCell className="text-xs">{r.tripDays.join(" ") || s0?.day || "—"}</TableCell>
                          <TableCell className="text-xs whitespace-nowrap tabular-nums">
                            {s0?.firstPickup?.time ?? "—"}–{s0?.lastDropoff?.time ?? "—"}
                            <div className="text-muted-foreground">{s0?.firstPickup?.name ?? s0?.lastDropoff?.name ?? ""}</div>
                          </TableCell>
                          <TableCell className="text-right text-sm tabular-nums">{pay != null && !sub ? `$${pay.toFixed(0)}` : "—"}</TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          )}
        </div>

        <div className="space-y-5">
          {portal.record && (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">EverDriven</CardTitle>
              </CardHeader>
              <CardContent>
                <dl className="divide-y">
                  <Row label="Eligibility">
                    <span className="inline-flex flex-col">
                      <EligibilityBadge value={portal.record.eligible ? "eligible" : "not_eligible"} />
                      {driver.eligibilityCheckedAt && (
                        <span className="text-xs text-muted-foreground">
                          checked {formatDistanceToNowStrict(driver.eligibilityCheckedAt, { addSuffix: true })}
                        </span>
                      )}
                    </span>
                  </Row>
                  <Row label="Driver ID">{portal.record.code}</Row>
                  <Row label="Vehicle">
                    {[portal.record.vehicle?.color, portal.record.vehicle?.make, portal.record.vehicle?.model].filter(Boolean).join(" ") || null}
                  </Row>
                  <Row label="Plate">{portal.record.vehicle?.plate ? <span className="font-mono">{portal.record.vehicle.plate}</span> : null}</Row>
                  <Row label="Districts">
                    {portal.record.districts.length ? (
                      <span title={portal.record.districts.join(", ")}>
                        {portal.record.districts.length} district{portal.record.districts.length === 1 ? "" : "s"}
                      </span>
                    ) : null}
                  </Row>
                </dl>
              </CardContent>
            </Card>
          )}
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Contact</CardTitle>
            </CardHeader>
            <CardContent>
              <dl className="divide-y">
                <Row label="Phone">
                  {driver.phone ? (
                    <span className="inline-flex items-center gap-1.5">
                      <Phone className="h-3.5 w-3.5 text-muted-foreground" />
                      {displayPhone(driver.phone)}
                    </span>
                  ) : null}
                </Row>
                {driver.phoneAlt && <Row label="Other phone">{displayPhone(driver.phoneAlt)}</Row>}
                <Row label="Email">
                  {driver.email ? (
                    <a href={`mailto:${driver.email}`} className="inline-flex items-center gap-1.5 hover:underline">
                      <Mail className="h-3.5 w-3.5 text-muted-foreground" />
                      {driver.email}
                    </a>
                  ) : null}
                </Row>
                <Row label="Address">{driver.address}</Row>
                <Row label="Vehicle">{driver.vehicle}</Row>
                <Row label="Emergency">
                  {driver.emergencyName
                    ? `${driver.emergencyName}${driver.emergencyRelation ? ` (${driver.emergencyRelation})` : ""}${driver.emergencyPhone ? ` · ${displayPhone(driver.emergencyPhone)}` : ""}`
                    : null}
                </Row>
              </dl>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Texting</CardTitle>
            </CardHeader>
            <CardContent>
              <TextingFlags driverId={driver.id} closeNudge={driver.closeNudge} smsOptOut={driver.smsOptOut} />
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Compliance & equipment</CardTitle>
            </CardHeader>
            <CardContent>
              <dl className="divide-y">
                <Row label="Eligibility">
                  <EligibilityBadge value={driver.eligibility} />
                  {driver.eligibilityNote && <div className="text-xs text-muted-foreground">{driver.eligibilityNote}</div>}
                  {driver.eligibilityCheckedAt && (
                    <div className="text-xs text-muted-foreground">Checked {format(driver.eligibilityCheckedAt, "MMM d, yyyy")}</div>
                  )}
                </Row>
                <Row label="Camera">{eq.camera === undefined ? null : eq.camera ? "Installed" : "Not installed"}</Row>
                <Row label="Car seats">{eq.carSeats ? String(eq.carSeats) : null}</Row>
                <Row label="Boosters">{eq.boosters ? String(eq.boosters) : null}</Row>
                <Row label="Buckle guard / hooks">
                  {eq.buckleGuard || eq.hooks ? `${eq.buckleGuard ?? 0} / ${eq.hooks ?? 0}` : null}
                </Row>
                <Row label="Vest / sticker">
                  {eq.vest === undefined && eq.sticker === undefined
                    ? null
                    : `${eq.vest ? `Vest${eq.vestSize ? ` (${eq.vestSize})` : ""}` : "No vest"} · ${eq.sticker ? "Sticker" : "No sticker"}`}
                </Row>
              </dl>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Background</CardTitle>
            </CardHeader>
            <CardContent>
              <dl className="divide-y">
                <Row label="Came from">
                  <DriverLeadLink
                    driverId={driver.id}
                    lead={leadInfo}
                    via={driver.leadLinkVia}
                    linkedAt={driver.leadLinkedAt}
                    suggestions={suggestions}
                    canEdit
                  />
                </Row>
                <Row label="On roster since">{format(driver.createdAt, "MMM d, yyyy")}</Row>
                {driver.notes && (
                  <div className="py-2 text-sm">
                    <div className="mb-1 inline-flex items-center gap-1 text-muted-foreground">
                      <ShieldAlert className="h-3.5 w-3.5" /> Standing notes
                    </div>
                    <p className="whitespace-pre-wrap">{driver.notes}</p>
                  </div>
                )}
              </dl>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
