/**
 * Today: what needs a person right now, gathered from runs, absences and the
 * dispatch line, plus whether the systems feeding them are healthy.
 */
import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { getCovers, getDispatchStats, getTripsForDay, todayPacific } from "./data";
import { getConnectorState } from "./connector-data";
import { getLogCounts, getMessagingSetup, tickIsStale } from "./messaging/data";
import { zonedInstant } from "./messaging/clock";

/** Outbound kinds that count as an answer to a driver's text. */
const ANSWERS = ["manual", "human", "auto_reply", "flow"];

/**
 * Driver texts from the last 24 h nobody has answered yet: no text went back
 * to that number after it. Plain "thanks" and STOP don't need an answer.
 */
export async function getWaitingTexts(workspaceId: string, limit = 12) {
  const m = schema.dispatchMessages;
  const since = new Date(Date.now() - 24 * 3600_000);
  const rows = await db()
    .select({
      id: m.id,
      driverId: m.driverId,
      driverName: schema.drivers.name,
      driverMdd: schema.drivers.mdd,
      driverArea: schema.drivers.area,
      phone: m.phone,
      body: m.body,
      intent: m.intent,
      at: m.createdAt,
    })
    .from(m)
    .leftJoin(schema.drivers, eq(schema.drivers.id, m.driverId))
    .where(
      and(
        eq(m.workspaceId, workspaceId),
        eq(m.direction, "in"),
        eq(m.channel, "sms"),
        gte(m.createdAt, since),
        sql`coalesce(${m.intent}, 'unknown') not in ('courtesy', 'stop')`,
        sql`not exists (
          select 1 from dispatch_messages r
          where r.workspace_id = ${m.workspaceId}
            and r.direction = 'out' and r.channel = 'sms'
            and r.phone = ${m.phone}
            and r.created_at > ${m.createdAt}
            and r.kind in (${sql.join(ANSWERS.map((k) => sql`${k}`), sql`, `)})
            and r.status in ('sent', 'scheduled', 'sending')
        )`,
      ),
    )
    .orderBy(desc(m.createdAt))
    .limit(60);
  // One line per number: its latest unanswered text.
  const seen = new Set<string>();
  const out: (typeof rows)[number][] = [];
  for (const r of rows) {
    const k = r.phone ?? r.id;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(r);
  }
  return { items: out.slice(0, limit), total: out.length };
}

/** The portal hasn't synced in 6 hours. */
const isStale = (at: Date | null) => !at || Date.now() - at.getTime() > 6 * 3600_000;

export async function getToday(workspaceId: string) {
  const today = todayPacific();
  const setup = await getMessagingSetup(workspaceId);
  const tz = setup.settings.timezone;
  const from = zonedInstant(today, 0, tz).toISOString();
  const to = new Date(zonedInstant(today, 24 * 60, tz).getTime() - 1).toISOString();

  const [stats, trips, covers, connector, waiting, counts, flowsOn] = await Promise.all([
    getDispatchStats(workspaceId),
    getTripsForDay(workspaceId, today),
    getCovers(workspaceId, { from: today, to: null, status: "open", q: null, page: 1, pageSize: 12 }),
    getConnectorState(workspaceId),
    getWaitingTexts(workspaceId),
    getLogCounts(workspaceId, from, to),
    db()
      .select({ n: sql<number>`count(*)::int` })
      .from(schema.dispatchFlows)
      .where(and(eq(schema.dispatchFlows.workspaceId, workspaceId), inArray(schema.dispatchFlows.mode, ["shadow", "live"])))
      .then((r) => r[0]?.n ?? 0),
  ]);

  const attention = trips.filter((t) => t.bucket === "not_accepted" || t.bucket === "declined");
  const builtInOn = Object.entries(setup.features).filter(([k, m]) => k !== "inbox" && m !== "off").length;
  const anyOn = builtInOn > 0 || flowsOn > 0 || setup.features.inbox !== "off";

  return {
    today,
    timezone: tz,
    stats,
    runs: {
      attention,
      total: trips.length,
      inProgress: trips.filter((t) => t.bucket === "in_progress").length,
      closed: trips.filter((t) => t.bucket === "closed").length,
    },
    covers: { items: covers.covers, total: covers.total },
    waiting,
    messages: counts,
    systems: {
      portal: connector
        ? {
            configured: true,
            enabled: connector.enabled,
            online: connector.online,
            lastCheckedAt: connector.lastCheckedAt ?? stats.lastUpload?.at ?? null,
            stale: isStale(connector.lastCheckedAt ?? stats.lastUpload?.at ?? null),
            error: connector.agentError,
          }
        : { configured: false, enabled: false, online: false, lastCheckedAt: stats.lastUpload?.at ?? null, stale: true, error: null },
      automations: {
        on: builtInOn + flowsOn,
        anyOn,
        line: setup.sender ? { phone: setup.sender.phone, connected: setup.sender.connected } : null,
        problem: setup.lastTickError ?? (anyOn && tickIsStale(setup.lastTickAt) ? "They haven't run in the last few minutes." : null),
      },
    },
  };
}

export type TodayData = Awaited<ReturnType<typeof getToday>>;
