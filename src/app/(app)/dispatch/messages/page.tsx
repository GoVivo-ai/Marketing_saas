import Link from "next/link";
import { format, formatDistanceToNowStrict } from "date-fns";
import { AlertTriangle } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { getWorkspaceContext } from "@/lib/data";
import { displayPhone } from "@/lib/dispatch/normalize";
import { KIND_LABEL } from "@/lib/dispatch/messaging/config";
import { zonedInstant, zonedParts } from "@/lib/dispatch/messaging/clock";
import { getLogCounts, getMessageLog, getMessagingSetup, tickIsStale } from "@/lib/dispatch/messaging/data";
import { KindCell, MessageStatus } from "@/components/app/dispatch/messaging/bits";
import { TextDriverDialog } from "@/components/app/dispatch/messaging/text-driver-dialog";
import { SubTabs } from "@/components/app/dispatch/dispatch-tabs";
import { DayInput } from "@/components/app/dispatch/day-input";
import { FilterPills } from "@/components/app/dispatch/view-bits";
import { LeadsFilter } from "@/components/app/leads-filter";
import { LeadsSearch } from "@/components/app/leads-search";

export const dynamic = "force-dynamic";

const KINDS = ["inbound", "missed_call", "reminder", "close_nudge", "tip", "broadcast", "auto_reply", "missed_call_text", "manual", "human", "alert", "relay", "escalation", "test"];
const STATUSES = [
  ["sent", "Sent"],
  ["received", "Received"],
  ["scheduled", "Queued"],
  ["failed", "Failed"],
  ["skipped", "Not sent"],
  ["shadow", "Test only"],
] as const;

export default async function MessagesPage({
  searchParams,
}: {
  searchParams: Promise<{ day?: string; dir?: string; kind?: string; status?: string; q?: string; bc?: string }>;
}) {
  const { active } = await getWorkspaceContext();
  if (!active) return null;
  const sp = await searchParams;
  const setup = await getMessagingSetup(active.id);
  const tz = setup.settings.timezone;
  const today = zonedParts(new Date(), tz).ymd;
  const day = sp.day && /^\d{4}-\d{2}-\d{2}$/.test(sp.day) ? sp.day : today;
  const from = zonedInstant(day, 0, tz).toISOString();
  const to = new Date(zonedInstant(day, 24 * 60, tz).getTime() - 1).toISOString();
  const dir = sp.dir === "in" || sp.dir === "out" ? sp.dir : null;
  const kind = sp.kind && KINDS.includes(sp.kind) ? sp.kind : null;
  const status = STATUSES.some(([k]) => k === sp.status) ? sp.status! : null;
  const q = sp.q?.trim() || null;
  const bc = sp.bc && /^[0-9a-f-]{36}$/.test(sp.bc) ? sp.bc : null;

  const [rows, counts] = await Promise.all([
    getMessageLog(active.id, { from, to, direction: dir, kind, status, q, broadcastId: bc }),
    getLogCounts(active.id, from, to),
  ]);
  const time = new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" });
  const anyLive = Object.values(setup.features).some((m) => m !== "off");
  const stale = Boolean(setup.lastTickAt) && tickIsStale(setup.lastTickAt);

  const base = (extra: Record<string, string>) => {
    const p = new URLSearchParams({ ...(day !== today ? { day } : {}), ...(kind ? { kind } : {}), ...(q ? { q } : {}), ...(bc ? { bc } : {}), ...extra });
    const qs = p.toString();
    return qs ? `/dispatch/messages?${qs}` : "/dispatch/messages";
  };
  const show = dir === "in" ? "in" : status ?? "all";
  const pills = [
    { key: "all", label: "All", href: base({}) },
    { key: "in", label: "Received", count: counts.received, href: base({ dir: "in" }) },
    { key: "sent", label: "Sent", count: counts.sent, href: base({ status: "sent" }) },
    { key: "scheduled", label: "Queued", count: counts.scheduled, href: base({ status: "scheduled" }) },
    { key: "failed", label: "Failed", count: counts.failed, warn: true, href: base({ status: "failed" }) },
    ...(counts.shadow ? [{ key: "shadow", label: "Test only", count: counts.shadow, href: base({ status: "shadow" }) }] : []),
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SubTabs
          items={[
            { href: "/dispatch/messages", label: "Log" },
            { href: "/dispatch/broadcasts", label: "Broadcasts" },
          ]}
        />
        <TextDriverDialog />
      </div>

      {(!anyLive || setup.lastTickError || stale) && (
        <div className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            {!anyLive ? (
              <p>Automations are off, so nothing is read or sent on its own. Texts you send by hand still go out.</p>
            ) : stale ? (
              <p>
                Automations last ran {formatDistanceToNowStrict(setup.lastTickAt!, { addSuffix: true })}; they should run
                every minute.
              </p>
            ) : (
              <p className="whitespace-pre-line">{setup.lastTickError}</p>
            )}
            <Link href="/dispatch/automations" className="mt-1 inline-block text-xs font-medium underline underline-offset-2">
              Open automations
            </Link>
          </div>
        </div>
      )}

      <Card>
        <CardHeader className="gap-3">
          <div>
            <CardTitle>{day === today ? "Today on the line" : format(new Date(`${day}T12:00:00Z`), "EEEE, MMMM d")}</CardTitle>
            <CardDescription>
              Texts in and out{setup.sender?.phone ? ` on ${displayPhone(setup.sender.phone)}` : ""}, missed calls and team-chat posts, newest first.
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <FilterPills label="Show" active={show} pills={pills} />
            <div className="flex flex-wrap items-center gap-2">
              <DayInput value={day} today={today} />
              <LeadsFilter
                param="kind"
                icon="source"
                title="Type"
                allLabel="Every type"
                activeValue={kind}
                options={KINDS.map((k) => ({ value: k, label: KIND_LABEL[k] ?? k }))}
              />
              <div className="w-full sm:w-56">
                <LeadsSearch initialValue={q ?? ""} />
              </div>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          {rows.length ? (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-20">Time</TableHead>
                  <TableHead>Who</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead>Message</TableHead>
                  <TableHead className="text-right">Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((m) => (
                  <TableRow key={m.id} className={cn(m.intent === "issue" && "bg-red-50/60 dark:bg-red-500/5")}>
                    <TableCell className="align-top text-xs whitespace-nowrap text-muted-foreground tabular-nums">
                      {time.format(m.sentAt ?? m.createdAt)}
                    </TableCell>
                    <TableCell className="align-top text-sm">
                      {m.driverId ? (
                        <Link href={`/dispatch/drivers/${m.driverId}`} className="font-medium hover:underline">
                          {m.driverName}
                        </Link>
                      ) : m.channel === "chat" ? (
                        <span className="text-muted-foreground">Team chat</span>
                      ) : (
                        <span className="text-muted-foreground">{displayPhone(m.phone)}</span>
                      )}
                      {m.author && <p className="text-[11px] text-muted-foreground">by {m.author}</p>}
                    </TableCell>
                    <TableCell className="align-top">
                      <KindCell kind={m.kind} direction={m.direction} channel={m.channel} intent={m.intent} />
                    </TableCell>
                    <TableCell className="max-w-xl align-top">
                      <p className="line-clamp-3 text-sm whitespace-pre-line" title={m.body ?? undefined}>
                        {m.body}
                      </p>
                      {m.error && m.status !== "sent" && <p className="mt-0.5 text-[11px] text-muted-foreground">{m.error}</p>}
                    </TableCell>
                    <TableCell className="text-right align-top">
                      <MessageStatus status={m.status} error={m.error} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <p className="py-10 text-center text-sm text-muted-foreground">
              {dir || kind || status || q ? "Nothing matches these filters." : "No messages this day."}
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
