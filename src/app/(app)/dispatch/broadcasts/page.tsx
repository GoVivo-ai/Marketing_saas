import Link from "next/link";
import { Paperclip } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { getWorkspaceContext } from "@/lib/data";
import { getDriverAreas } from "@/lib/dispatch/data";
import type { BroadcastAudience } from "@/lib/db/schema";
import { zonedParts } from "@/lib/dispatch/messaging/clock";
import { getBroadcasts, getMessagingSetup, localInputValue, type BroadcastRow } from "@/lib/dispatch/messaging/data";
import { SubTabs } from "@/components/app/dispatch/dispatch-tabs";
import { BroadcastComposer, CancelBroadcastButton } from "@/components/app/dispatch/messaging/broadcast-composer";

export const dynamic = "force-dynamic";

const STATUS: Record<string, { label: string; tone: string }> = {
  scheduled: { label: "Scheduled", tone: "bg-muted text-muted-foreground" },
  sending: { label: "Sending", tone: "bg-sky-100 text-sky-900 dark:bg-sky-500/15 dark:text-sky-300" },
  done: { label: "Done", tone: "bg-emerald-100 text-emerald-900 dark:bg-emerald-500/15 dark:text-emerald-300" },
  canceled: { label: "Stopped", tone: "bg-muted text-muted-foreground" },
  draft: { label: "Draft", tone: "bg-muted text-muted-foreground" },
};

function audienceLabel(a: BroadcastAudience) {
  if (a.type === "language")
    return a.language === "es" ? "Spanish speakers" : a.language === "pt" ? "Portuguese speakers" : "English speakers";
  if (a.type === "areas") return `Areas: ${(a.areas ?? []).join(", ")}`;
  if (a.type === "drivers") return `${a.driverIds?.length ?? 0} picked drivers`;
  return "Every driver";
}

function Progress({ b }: { b: BroadcastRow }) {
  const total = b.sent + b.failed + b.pending + b.skipped;
  const pct = total ? Math.round((b.sent / total) * 100) : 0;
  return (
    <div className="space-y-1.5">
      <div className="h-1.5 overflow-hidden rounded-full bg-muted">
        <div className="h-full rounded-full bg-emerald-500 transition-[width]" style={{ width: `${pct}%` }} />
      </div>
      <p className="flex flex-wrap gap-x-3 text-xs text-muted-foreground tabular-nums">
        <span>{b.sent} sent</span>
        {b.pending > 0 && <span>{b.pending} queued</span>}
        {b.failed > 0 && <span className="text-red-700 dark:text-red-400">{b.failed} failed</span>}
        {b.skipped > 0 && <span>{b.skipped} not sent</span>}
        {b.shadow > 0 && <span>{b.shadow} test only</span>}
        {b.replies > 0 && <span className="text-foreground">{b.replies} replied</span>}
      </p>
    </div>
  );
}

export default async function BroadcastsPage() {
  const { active } = await getWorkspaceContext();
  if (!active) return null;
  const [setup, list, areas] = await Promise.all([
    getMessagingSetup(active.id),
    getBroadcasts(active.id),
    getDriverAreas(active.id),
  ]);
  const tz = setup.settings.timezone;
  const defaultStart = localInputValue(tz, 10);
  const when = new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const off = setup.features.broadcasts !== "live";

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SubTabs
          items={[
            { href: "/dispatch/messages", label: "Log" },
            { href: "/dispatch/broadcasts", label: "Broadcasts" },
          ]}
        />
        <BroadcastComposer areas={areas} defaultStart={defaultStart} />
      </div>
      <div>
        <p className="text-sm text-muted-foreground">
          One-off messages to many drivers: a policy change, a school closure, a safety reminder.
        </p>
        {off && (
          <p className="mt-1 text-xs text-amber-700 dark:text-amber-400">
            Sending broadcasts is {setup.features.broadcasts === "shadow" ? "in test mode: they're logged but not sent" : "turned off: scheduled ones wait until it's on"}.{" "}
            <Link href="/dispatch/automations?open=broadcasts" className="font-medium underline underline-offset-2">
              Change it
            </Link>
          </p>
        )}
      </div>

      {list.length === 0 ? (
        <Card>
          <CardContent className="py-12 text-center text-sm text-muted-foreground">No broadcasts yet.</CardContent>
        </Card>
      ) : (
        <div className="grid gap-3">
          {list.map((b) => {
            const st = STATUS[b.status] ?? STATUS.draft;
            return (
              <Card key={b.id}>
                <CardHeader className="pb-2">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <CardTitle className="flex items-center gap-2 text-base">
                        {b.name}
                        <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-medium", st.tone)}>{st.label}</span>
                      </CardTitle>
                      <CardDescription>
                        {audienceLabel(b.audience)} · {when.format(b.startAt)}
                        {b.endAt ? ` → ${when.format(b.endAt)}` : ""}
                        {b.recipients != null ? ` · ${b.recipients} drivers` : ""}
                        {b.author ? ` · by ${b.author}` : ""}
                      </CardDescription>
                    </div>
                    <div className="flex items-center gap-1">
                      <Link
                        href={`/dispatch/messages?kind=broadcast&bc=${b.id}&day=${zonedParts(b.startAt, tz).ymd}`}
                        className="text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
                      >
                        See messages
                      </Link>
                      {["scheduled", "sending"].includes(b.status) && <CancelBroadcastButton id={b.id} />}
                    </div>
                  </div>
                </CardHeader>
                <CardContent className="space-y-3">
                  <div className="grid gap-3 sm:grid-cols-2">
                    {[b.bodyEn, b.bodyEs, b.bodyPt].map((t, i) =>
                      t ? (
                        <p key={i} className="line-clamp-4 rounded-md bg-muted/40 p-2.5 text-xs whitespace-pre-line">
                          {t}
                        </p>
                      ) : null,
                    )}
                  </div>
                  {b.attachmentName && (
                    <p className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                      <Paperclip className="h-3.5 w-3.5" /> {b.attachmentName}
                    </p>
                  )}
                  {b.status !== "scheduled" && <Progress b={b} />}
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
