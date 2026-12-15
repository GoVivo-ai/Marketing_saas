import { and, desc, eq, gt, isNotNull, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { readFeatures, readSettings, type FeatureMode } from "./config";
import { hhmm, zonedParts } from "./clock";
import {
  conditionMiss,
  firesForSchedule,
  firesForTrips,
  keywordHit,
  readDefinition,
  type Flow,
  type FlowDefinition,
  type FlowDriver,
  type FlowEnv,
} from "./flows";
import { formatClock } from "./clock";

/** Reads for the custom-flows builder (Dispatch → Automations → Custom flows). */

export type FlowRow = Flow & { lastFiredAt: Date | null; fireCount: number; updatedAt: Date };

export async function getFlows(workspaceId: string): Promise<FlowRow[]> {
  const rows = await db()
    .select()
    .from(schema.dispatchFlows)
    .where(eq(schema.dispatchFlows.workspaceId, workspaceId))
    .orderBy(desc(schema.dispatchFlows.createdAt));
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    mode: (["off", "shadow", "live"].includes(r.mode) ? r.mode : "off") as FeatureMode,
    ...readDefinition(r),
    lastFiredAt: r.lastFiredAt,
    fireCount: r.fireCount,
    updatedAt: r.updatedAt,
  }));
}

/** What the builder needs to warn about: is the inbox read, is there a team chat, which areas exist. */
export async function getFlowContext(workspaceId: string) {
  const [row] = await db()
    .select({ features: schema.dispatchMessaging.features, settings: schema.dispatchMessaging.settings })
    .from(schema.dispatchMessaging)
    .where(eq(schema.dispatchMessaging.workspaceId, workspaceId))
    .limit(1);
  const areas = await db()
    .selectDistinct({ area: schema.drivers.area })
    .from(schema.drivers)
    .where(and(eq(schema.drivers.workspaceId, workspaceId), isNotNull(schema.drivers.area)));
  const features = readFeatures(row?.features);
  const settings = readSettings(row?.settings);
  return {
    inboxOn: features.inbox !== "off",
    hasTeamChat: Boolean(settings.dispatchChatId),
    timezone: settings.timezone,
    areas: areas.map((a) => a.area!).filter(Boolean).sort((a, b) => a.localeCompare(b)),
  };
}

/**
 * What each automation did in the last 7 days, for the list: messages per
 * built-in kind and per custom flow, split into sent and test-only.
 */
export async function getAutomationCounts(workspaceId: string) {
  const m = schema.dispatchMessages;
  const rows = await db()
    .select({
      kind: m.kind,
      flowId: sql<string | null>`${m.meta}->>'flowId'`,
      status: m.status,
      n: sql<number>`count(*)::int`,
    })
    .from(m)
    .where(
      and(
        eq(m.workspaceId, workspaceId),
        eq(m.direction, "out"),
        gt(m.createdAt, new Date(Date.now() - 7 * 24 * 3600_000)),
        sql`${m.status} in ('sent', 'shadow')`,
      ),
    )
    .groupBy(m.kind, sql`${m.meta}->>'flowId'`, m.status);
  const byKey: Record<string, { sent: number; test: number }> = {};
  for (const r of rows) {
    const key = r.flowId ? `flow:${r.flowId}` : r.kind;
    const c = (byKey[key] ??= { sent: 0, test: 0 });
    if (r.status === "sent") c.sent += r.n;
    else c.test += r.n;
  }
  return byKey;
}

export async function getFlowActivity(workspaceId: string, flowId: string) {
  return db()
    .select({
      id: schema.dispatchMessages.id,
      kind: schema.dispatchMessages.kind,
      channel: schema.dispatchMessages.channel,
      status: schema.dispatchMessages.status,
      body: schema.dispatchMessages.body,
      error: schema.dispatchMessages.error,
      phone: schema.dispatchMessages.phone,
      createdAt: schema.dispatchMessages.createdAt,
      driverName: schema.drivers.name,
    })
    .from(schema.dispatchMessages)
    .leftJoin(schema.drivers, eq(schema.drivers.id, schema.dispatchMessages.driverId))
    .where(and(eq(schema.dispatchMessages.workspaceId, workspaceId), sql`${schema.dispatchMessages.meta}->>'flowId' = ${flowId}`))
    .orderBy(desc(schema.dispatchMessages.createdAt))
    .limit(25);
}

async function envFor(workspaceId: string, now: Date) {
  const [row] = await db()
    .select({ settings: schema.dispatchMessaging.settings })
    .from(schema.dispatchMessaging)
    .where(eq(schema.dispatchMessaging.workspaceId, workspaceId))
    .limit(1);
  const [ws] = await db().select({ name: schema.workspaces.name }).from(schema.workspaces).where(eq(schema.workspaces.id, workspaceId));
  const settings = readSettings(row?.settings);
  const drivers: FlowDriver[] = await db()
    .select({
      id: schema.drivers.id,
      name: schema.drivers.name,
      phone: schema.drivers.phone,
      language: schema.drivers.language,
      state: schema.drivers.state,
      area: schema.drivers.area,
      status: schema.drivers.status,
      mdd: schema.drivers.mdd,
      smsOptOut: schema.drivers.smsOptOut,
    })
    .from(schema.drivers)
    .where(eq(schema.drivers.workspaceId, workspaceId));
  const zoneFor = (d: { state: string | null } | null | undefined) => {
    const st = (d?.state ?? "").trim().toUpperCase();
    return (st && settings.stateTimezones[st]) || settings.timezone;
  };
  const env: FlowEnv = {
    now,
    company: ws?.name ?? "",
    zoneFor,
    timezone: settings.timezone,
    isQuiet: (at) => {
      const p = zonedParts(at, settings.timezone);
      if (!settings.quietWeekdays.includes(p.weekday)) return false;
      return p.minutes >= hhmm(settings.quietStart, 5 * 60) && p.minutes <= hhmm(settings.quietEnd, 19 * 60);
    },
    byId: new Map(drivers.map((d) => [d.id, d])),
  };
  return { env, drivers, settings };
}

export interface FlowPreview {
  /** One line on what the preview covers. */
  scope: string;
  total: number;
  items: { who: string; when: string; detail: string; note: string | null }[];
}

/**
 * "What would this flow do?" against today's real data, without sending
 * anything: today's runs for trip triggers, today's roster for schedules,
 * the last day's texts for text triggers.
 */
export async function previewFlowDefinition(workspaceId: string, def: FlowDefinition, now = new Date()): Promise<FlowPreview> {
  const { env, drivers, settings } = await envFor(workspaceId, now);
  const flow: Flow = { id: "preview", name: "Preview", mode: "shadow", ...def };
  const t = def.trigger;
  const time = (d: Date, zone: string) => formatClock(zonedParts(d, zone).minutes);
  const textsDriver = def.actions.some((a) => a.type === "text_driver");
  const note = (d: FlowDriver | null) =>
    !textsDriver || !d ? null : d.smsOptOut ? "Opted out — won't be texted" : !d.phone ? "No phone — won't be texted" : null;

  if (t.type === "before_pickup" || t.type === "after_dropoff" || t.type === "trip_status") {
    const today = zonedParts(now, settings.timezone).ymd;
    const trips = await db()
      .select({
        id: schema.trips.id,
        tripDate: schema.trips.tripDate,
        run: schema.trips.run,
        start: schema.trips.start,
        end: schema.trips.end,
        status: schema.trips.status,
        statusChangedAt: schema.trips.statusChangedAt,
        driverId: schema.trips.driverId,
        driverName: schema.trips.driverName,
      })
      .from(schema.trips)
      .where(and(eq(schema.trips.workspaceId, workspaceId), eq(schema.trips.tripDate, today)));
    const fires = firesForTrips([flow], trips, env, true).sort((a, b) => a.at.getTime() - b.at.getTime());
    return {
      scope: `Today's runs (${trips.length}) — when it would fire for each`,
      total: fires.length,
      items: fires.slice(0, 50).map((f) => ({
        who: f.driver?.name ?? f.vars.driver ?? "No driver",
        when: time(f.at, env.zoneFor(f.driver)),
        detail: `${f.vars.run} · ${f.vars.status}${f.vars.pickup_time ? ` · pickup ${f.vars.pickup_time}` : ""}`,
        note: t.type === "trip_status" && now.getTime() - f.at.getTime() > 30 * 60_000 ? "Already happened — a new change would fire it" : note(f.driver),
      })),
    };
  }
  if (t.type === "schedule") {
    const fires = firesForSchedule([flow], drivers.filter((d) => !(d.status === "onboarding" && !d.mdd)), env, true);
    return {
      scope: `Drivers who fit, each ${t.weekdays.length === 7 ? "day" : "of the chosen days"} at ${formatClock(Number(t.time.slice(0, 2)) * 60 + Number(t.time.slice(3)))}`,
      total: fires.length,
      items: fires.slice(0, 50).map((f) => ({ who: f.driver!.name, when: t.time, detail: f.driver!.area ?? "", note: note(f.driver) })),
    };
  }
  // Texts and missed calls: replay the last day.
  const kind = t.type === "text_received" ? "inbound" : "missed_call";
  const recent = await db()
    .select({
      body: schema.dispatchMessages.body,
      at: schema.dispatchMessages.createdAt,
      intent: schema.dispatchMessages.intent,
      driverId: schema.dispatchMessages.driverId,
    })
    .from(schema.dispatchMessages)
    .where(
      and(
        eq(schema.dispatchMessages.workspaceId, workspaceId),
        eq(schema.dispatchMessages.kind, kind),
        isNotNull(schema.dispatchMessages.driverId),
        gt(schema.dispatchMessages.createdAt, new Date(now.getTime() - 24 * 60 * 60_000)),
      ),
    )
    .orderBy(desc(schema.dispatchMessages.createdAt))
    .limit(300);
  const items: FlowPreview["items"] = [];
  for (const m of recent) {
    const d = env.byId.get(m.driverId!) ?? null;
    if (!d || m.intent === "stop") continue;
    if (t.type === "text_received" && t.match === "keywords" && !keywordHit(m.body ?? "", t.keywords)) continue;
    if (t.type === "text_received" && t.match === "any" && m.intent === "courtesy") continue;
    if (conditionMiss(def.conditions, d, m.at, env)) continue;
    items.push({ who: d.name, when: time(m.at, env.zoneFor(d)), detail: (m.body ?? "").slice(0, 120), note: note(d) });
  }
  return {
    scope: t.type === "text_received" ? "Texts from drivers in the last 24 hours that it would have answered" : "Missed driver calls in the last 24 hours",
    total: items.length,
    items: items.slice(0, 50),
  };
}
