import Link from "next/link";
import { redirect } from "next/navigation";
import { format, formatDistanceToNowStrict } from "date-fns";
import { ArrowRight, CheckCircle2 } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { getWorkspaceContext } from "@/lib/data";
import { getToday, type TodayData } from "@/lib/dispatch/today";
import { displayPhone } from "@/lib/dispatch/normalize";
import { TripStatusBadge } from "@/components/app/dispatch/badges";
import { CallDriverButton } from "@/components/app/dispatch/call-driver-button";
import { TextDriverDialog } from "@/components/app/dispatch/messaging/text-driver-dialog";
import { INTENT_LABEL } from "@/components/app/dispatch/messaging/bits";

export const dynamic = "force-dynamic";

/** Filters that used to live on /dispatch (the drivers list) before Today took its place. */
const DRIVER_PARAMS = ["q", "area", "status", "language", "source", "campaign", "page"];

const dayLabel = (d: string) => format(new Date(`${d}T12:00:00Z`), "EEE MMM d");

function Section({
  title,
  description,
  count,
  href,
  hrefLabel,
  children,
}: {
  title: string;
  description: string;
  count: number;
  href: string;
  hrefLabel: string;
  children: React.ReactNode;
}) {
  return (
    <Card>
      <CardHeader>
        <div className="flex items-start justify-between gap-3">
          <div>
            <CardTitle className="flex items-baseline gap-2">
              {title}
              <span className="text-sm font-normal text-amber-700 tabular-nums dark:text-amber-400">{count}</span>
            </CardTitle>
            <CardDescription>{description}</CardDescription>
          </div>
          <Link href={href} className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground">
            {hrefLabel} <ArrowRight className="h-3 w-3" />
          </Link>
        </div>
      </CardHeader>
      <CardContent>
        <ul className="divide-y">{children}</ul>
      </CardContent>
    </Card>
  );
}

function Dot({ tone }: { tone: "ok" | "warn" | "off" }) {
  return (
    <span
      aria-hidden
      className={cn(
        "mt-1.5 h-2 w-2 shrink-0 rounded-full",
        tone === "ok" ? "bg-emerald-500" : tone === "warn" ? "bg-amber-500" : "bg-muted-foreground/50",
      )}
    />
  );
}

function Glance({ t }: { t: TodayData }) {
  const portal = t.systems.portal;
  const auto = t.systems.automations;
  const rows: { label: string; value: React.ReactNode; href: string }[] = [
    { label: "Runs today", value: `${t.runs.total} · ${t.runs.inProgress} on the road · ${t.runs.closed} closed`, href: "/dispatch/trips" },
    { label: "Active drivers", value: `${t.stats.drivers.active} · ${t.stats.drivers.onboarding} onboarding`, href: "/dispatch/drivers?status=active" },
    { label: "Absences ahead", value: String(t.stats.covers.upcoming), href: "/dispatch/covers?period=upcoming" },
    {
      label: "Texts today",
      value: `${t.messages.received} in · ${t.messages.sent} out${t.messages.failed ? ` · ${t.messages.failed} failed` : ""}`,
      href: "/dispatch/messages",
    },
  ];
  return (
    <aside className="space-y-5">
      <Card>
        <CardHeader>
          <CardTitle>At a glance</CardTitle>
        </CardHeader>
        <CardContent>
          <dl className="divide-y text-sm">
            {rows.map((r) => (
              <Link key={r.label} href={r.href} className="flex items-baseline justify-between gap-3 py-2 first:pt-0 last:pb-0 hover:text-primary">
                <dt className="text-muted-foreground">{r.label}</dt>
                <dd className="text-right font-medium tabular-nums">{r.value}</dd>
              </Link>
            ))}
          </dl>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Systems</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <Link href="/dispatch/connector" className="flex gap-2.5 hover:text-primary">
            <Dot tone={!portal.configured || !portal.enabled ? "off" : portal.error || portal.stale ? "warn" : "ok"} />
            <span>
              <span className="block font-medium">EverDriven portal</span>
              <span className="block text-xs text-muted-foreground">
                {!portal.configured
                  ? "Not connected yet"
                  : !portal.enabled
                    ? "Sync is paused"
                    : portal.lastCheckedAt
                      ? `Synced ${formatDistanceToNowStrict(portal.lastCheckedAt, { addSuffix: true })}`
                      : "Never synced"}
                {portal.error ? ` · ${portal.error}` : ""}
              </span>
            </span>
          </Link>
          <Link href="/dispatch/automations" className="flex gap-2.5 hover:text-primary">
            <Dot tone={!auto.anyOn ? "off" : auto.problem || !auto.line?.connected ? "warn" : "ok"} />
            <span>
              <span className="block font-medium">Automations</span>
              <span className="block text-xs text-muted-foreground">
                {!auto.anyOn ? "All off" : `${auto.on} on`}
                {" · "}
                {auto.line ? `line ${displayPhone(auto.line.phone)}${auto.line.connected ? "" : " (disconnected)"}` : "no sending line"}
                {auto.problem ? ` · ${auto.problem}` : ""}
              </span>
            </span>
          </Link>
        </CardContent>
      </Card>
    </aside>
  );
}

export default async function TodayPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  if (DRIVER_PARAMS.some((k) => sp[k])) {
    const q = new URLSearchParams(Object.entries(sp).filter((e): e is [string, string] => !!e[1]));
    redirect(`/dispatch/drivers?${q}`);
  }
  const { active } = await getWorkspaceContext();
  if (!active) return null;
  const t = await getToday(active.id);
  const time = new Intl.DateTimeFormat("en-US", { timeZone: t.timezone, hour: "numeric", minute: "2-digit" });
  const needs = t.runs.attention.length + t.covers.total + t.waiting.total;

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_320px]">
      <section className="min-w-0 space-y-5">
        <div>
          <h2 className="text-lg font-semibold">{format(new Date(`${t.today}T12:00:00Z`), "EEEE, MMMM d")}</h2>
          <p className="text-sm text-muted-foreground">
            {needs === 0
              ? "Nothing needs you right now."
              : [
                  t.runs.attention.length && `${t.runs.attention.length} ${t.runs.attention.length === 1 ? "run" : "runs"} not accepted`,
                  t.covers.total && `${t.covers.total} ${t.covers.total === 1 ? "absence" : "absences"} without a rescue`,
                  t.waiting.total && `${t.waiting.total} ${t.waiting.total === 1 ? "text" : "texts"} waiting for an answer`,
                ]
                  .filter(Boolean)
                  .join(" · ")}
          </p>
        </div>

        {needs === 0 && (
          <Card>
            <CardContent className="flex items-start gap-3 py-2">
              <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600 dark:text-emerald-400" />
              <div className="text-sm">
                <p className="font-medium">All clear</p>
                <p className="text-muted-foreground">
                  Every run today is accepted, every absence has a rescue driver, and no driver is waiting for an answer. This page
                  fills up as soon as one of those changes.
                </p>
              </div>
            </CardContent>
          </Card>
        )}

        {t.runs.attention.length > 0 && (
          <Section
            title="Runs not accepted"
            description="Still scheduled or declined. Call the driver before the pickup."
            count={t.runs.attention.length}
            href="/dispatch/trips?show=attention"
            hrefLabel="All runs"
          >
            {t.runs.attention.map((r) => (
              <li key={r.id} className="flex items-center gap-3 py-2 first:pt-0 last:pb-0">
                <span className="w-16 shrink-0 text-xs text-muted-foreground tabular-nums">{r.start}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm" title={r.run}>
                    {r.run}
                  </span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {r.driverId ? (
                      <Link href={`/dispatch/drivers/${r.driverId}`} className="font-medium text-foreground hover:underline">
                        {r.driverName}
                      </Link>
                    ) : (
                      (r.driverName ?? "No driver")
                    )}
                    {` · ${formatDistanceToNowStrict(r.statusChangedAt)} in this status`}
                  </span>
                </span>
                <TripStatusBadge status={r.status} />
                {r.driverId ? (
                  <CallDriverButton driverId={r.driverId} phone={r.driverPhone} size="icon-sm" variant="ghost" />
                ) : (
                  <span className="w-7" />
                )}
              </li>
            ))}
          </Section>
        )}

        {t.covers.total > 0 && (
          <Section
            title="Absences without a rescue"
            description="A driver called in and nobody is covering the run yet."
            count={t.covers.total}
            href="/dispatch/covers?status=open&period=upcoming"
            hrefLabel="All absences"
          >
            {t.covers.items.map((c) => (
              <li key={c.id} className="flex items-center gap-3 py-2 first:pt-0 last:pb-0">
                <span className="w-16 shrink-0 text-xs text-muted-foreground">{c.affectedOn === t.today ? "Today" : dayLabel(c.affectedOn)}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">
                    {c.driverId ? (
                      <Link href={`/dispatch/drivers/${c.driverId}`} className="hover:underline">
                        {c.driverName}
                      </Link>
                    ) : (
                      c.driverName
                    )}
                  </span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {[c.runs, c.area, c.reason].filter(Boolean).join(" · ") || "No details"}
                  </span>
                </span>
              </li>
            ))}
          </Section>
        )}

        {t.waiting.total > 0 && (
          <Section
            title="Texts waiting for an answer"
            description="Drivers who texted the line in the last 24 hours and haven't heard back."
            count={t.waiting.total}
            href="/dispatch/messages?dir=in"
            hrefLabel="Messages"
          >
            {t.waiting.items.map((m) => (
              <li key={m.id} className="flex items-start gap-3 py-2 first:pt-0 last:pb-0">
                <span className="w-16 shrink-0 pt-0.5 text-xs text-muted-foreground tabular-nums">{time.format(m.at)}</span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium">
                    {m.driverId ? (
                      <Link href={`/dispatch/drivers/${m.driverId}`} className="hover:underline">
                        {m.driverName}
                      </Link>
                    ) : (
                      displayPhone(m.phone)
                    )}
                    {m.intent && INTENT_LABEL[m.intent] && (
                      <span className={cn("ml-2 text-xs font-normal", m.intent === "issue" ? "text-red-700 dark:text-red-400" : "text-muted-foreground")}>
                        {INTENT_LABEL[m.intent]}
                      </span>
                    )}
                  </span>
                  <span className="line-clamp-2 text-sm text-muted-foreground">{m.body}</span>
                </span>
                {m.driverId && (
                  <TextDriverDialog
                    size="xs"
                    label="Reply"
                    driver={{ id: m.driverId, name: m.driverName ?? "", mdd: m.driverMdd, area: m.driverArea }}
                  />
                )}
              </li>
            ))}
          </Section>
        )}
      </section>

      <Glance t={t} />
    </div>
  );
}
