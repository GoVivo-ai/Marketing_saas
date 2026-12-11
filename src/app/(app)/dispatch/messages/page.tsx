import Link from "next/link";
import { formatDistanceToNowStrict } from "date-fns";
import { AlertTriangle } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { getWorkspaceContext } from "@/lib/data";
import { displayPhone } from "@/lib/dispatch/normalize";
import { KIND_LABEL } from "@/lib/dispatch/messaging/config";
import { zonedInstant, zonedParts } from "@/lib/dispatch/messaging/clock";
import { getLogCounts, getMessageLog, getMessagingSetup, tickIsStale } from "@/lib/dispatch/messaging/data";
import { KindCell, MessageStatus } from "@/components/app/dispatch/messaging/bits";
import { TextDriverDialog } from "@/components/app/dispatch/messaging/text-driver-dialog";

export const dynamic = "force-dynamic";

const KINDS = ["inbound", "missed_call", "reminder", "close_nudge", "tip", "broadcast", "auto_reply", "missed_call_text", "manual", "human", "alert", "relay", "escalation", "test"];
const STATUSES = [
  ["sent", "Sent"],
  ["received", "Received"],
  ["scheduled", "Queued"],
  ["failed", "Failed"],
  ["skipped", "Not sent"],
  ["shadow", "Shadow"],
] as const;
const selectClass = "h-8 rounded-md border bg-background px-2 text-sm";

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

  const stats = [
    { label: "Sent", value: counts.sent, href: `?day=${day}&status=sent` },
    { label: "Received", value: counts.received, href: `?day=${day}&dir=in` },
    { label: "Queued", value: counts.scheduled, href: `?day=${day}&status=scheduled` },
    { label: "Failed", value: counts.failed, href: `?day=${day}&status=failed`, bad: counts.failed > 0 },
    ...(counts.shadow ? [{ label: "Shadow", value: counts.shadow, href: `?day=${day}&status=shadow` }] : []),
  ];

  return (
    <div className="space-y-5">
      {(!anyLive || setup.lastTickError || stale) && (
        <div className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            {!anyLive ? (
              <p>Every automation is off — nothing is read or sent on its own yet.</p>
            ) : stale ? (
              <p>
                The automations last ran {formatDistanceToNowStrict(setup.lastTickAt!, { addSuffix: true })}; they should run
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

      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-wrap gap-2">
          {stats.map((s) => (
            <Link
              key={s.label}
              href={s.href}
              className="min-w-24 rounded-lg border bg-card px-3 py-2 transition-colors hover:bg-muted/50"
            >
              <p className="text-xs text-muted-foreground">{s.label}</p>
              <p className={cn("text-lg font-semibold tabular-nums", s.bad && "text-red-700 dark:text-red-400")}>{s.value}</p>
            </Link>
          ))}
        </div>
        <TextDriverDialog />
      </div>

      <Card>
        <CardHeader className="gap-3">
          <div>
            <CardTitle>Messages</CardTitle>
            <CardDescription>
              Everything on the dispatch line{setup.sender?.phone ? ` (${displayPhone(setup.sender.phone)})` : ""}: texts
              in and out, missed calls and team-chat posts, newest first.
            </CardDescription>
          </div>
          <form className="flex flex-wrap items-center gap-2" method="get">
            <Input type="date" name="day" defaultValue={day} className="h-8 w-auto" aria-label="Day" />
            {bc && <input type="hidden" name="bc" value={bc} />}
            <select name="dir" defaultValue={dir ?? ""} className={selectClass} aria-label="Direction">
              <option value="">In and out</option>
              <option value="in">Incoming</option>
              <option value="out">Outgoing</option>
            </select>
            <select name="kind" defaultValue={kind ?? ""} className={selectClass} aria-label="Type">
              <option value="">Every type</option>
              {KINDS.map((k) => (
                <option key={k} value={k}>
                  {KIND_LABEL[k] ?? k}
                </option>
              ))}
            </select>
            <select name="status" defaultValue={status ?? ""} className={selectClass} aria-label="Status">
              <option value="">Any status</option>
              {STATUSES.map(([k, l]) => (
                <option key={k} value={k}>
                  {l}
                </option>
              ))}
            </select>
            <Input name="q" defaultValue={q ?? ""} placeholder="Driver, number or text" className="h-8 w-56" />
            <Button size="sm" type="submit" variant="secondary">
              Filter
            </Button>
            {(dir || kind || status || q || bc || day !== today) && (
              <Link href="/dispatch/messages" className="text-xs text-muted-foreground underline underline-offset-2">
                Clear
              </Link>
            )}
          </form>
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
            <p className="py-10 text-center text-sm text-muted-foreground">No messages for this day and filter.</p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
