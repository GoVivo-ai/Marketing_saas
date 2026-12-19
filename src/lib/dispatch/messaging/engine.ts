import { and, asc, eq, gt, inArray, isNotNull, like, lte, or, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { RingCentralPermissionError } from "@/lib/integrations/ringcentral";
import { statusKey, tripBucket } from "@/lib/dispatch/trips";
import {
  KIND_FEATURE,
  readFeatures,
  readSettings,
  readTemplates,
  type Feature,
  type FeatureMode,
  type MessagingSettings,
  type MessagingTemplates,
  type ReplyIntent,
} from "./config";
import { formatClock, hhmm, isoWeek, parseClock, zonedInstant, zonedParts } from "./clock";
import { LineError, fetchLineTexts, fetchMissedCalls, openLine, postToChat, sendMms, sendSms, type Line } from "./line";
import { bilingualParts, detectLanguage, fill, firstName, parseIntent, type Lang } from "./text";
import {
  DAILY_TEXTS_PER_DRIVER,
  firesForEvent,
  firesForSchedule,
  firesForTrips,
  readDefinition,
  type Flow,
  type FlowEnv,
  type FlowFire,
} from "./flows";
import { normalizePhone } from "@/lib/dispatch/normalize";

/**
 * The dispatch messaging engine. A tick (every minute, from the database's
 * scheduler) does, per workspace: read what reached the line, plan what the
 * automations owe (reminders, close-trip texts, tips, broadcasts, chat
 * alerts), then send what's due from the outbox. Every planned message is a
 * dispatch_messages row with a dedup key, so planning is idempotent and a
 * missed tick only delays, never duplicates.
 */

const MIN = 60_000;
const TICK_BUDGET_MS = 40_000;
const LEASE_MS = 2 * MIN;
/** Older incoming texts are logged but never auto-answered (first run, backlog). */
const REPLY_MAX_AGE_MS = 10 * MIN;
const RELAY_MAX_AGE_MS = 30 * MIN;

type Messaging = typeof schema.dispatchMessaging.$inferSelect;
type NewMessage = typeof schema.dispatchMessages.$inferInsert;
/** A message to plan: status and workspace are filled in by plan(). */
type Planned = Omit<NewMessage, "status" | "workspaceId"> & { status?: string; skipReason?: string | null };

interface DriverLite {
  id: string;
  name: string;
  phone: string | null;
  phoneAlt: string | null;
  language: string | null;
  state: string | null;
  area: string | null;
  status: string;
  /** Null while onboarding — e.g. a lead still in Contractor Compliance. */
  mdd: string | null;
  smsOptOut: boolean;
  closeNudge: boolean;
}

interface Ctx {
  workspaceId: string;
  company: string;
  row: Messaging;
  features: Record<Feature, FeatureMode>;
  settings: MessagingSettings;
  templates: MessagingTemplates;
  now: Date;
  line: Line | null;
  lineError: string | null;
  drivers: DriverLite[];
  byId: Map<string, DriverLite>;
  byPhone: Map<string, DriverLite>;
  summary: Record<string, number>;
  problems: string[];
  /** Custom flows that aren't off, and the env they decide in. */
  flows: Flow[];
  flowModes: Map<string, FeatureMode>;
  flowEnv: FlowEnv;
}

const bump = (ctx: Ctx, k: string, n = 1) => (ctx.summary[k] = (ctx.summary[k] ?? 0) + n);
const lang = (d: DriverLite | null | undefined): Lang =>
  d?.language === "es" || d?.language === "en" || d?.language === "pt" ? d.language : null;
const digits = (p: string | null | undefined) => (p ?? "").replace(/\D/g, "").slice(-10);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function zoneFor(ctx: Ctx, d: DriverLite | null | undefined): string {
  const st = (d?.state ?? "").trim().toUpperCase();
  return (st && ctx.settings.stateTimezones[st]) || ctx.settings.timezone;
}

/** Kinds a custom flow sends; their switch is the flow's own (meta.flowId). */
export const FLOW_KINDS = new Set(["flow", "flow_alert", "flow_note"]);

function modeOf(ctx: Ctx, kind: string, meta?: Record<string, unknown> | null): FeatureMode {
  if (FLOW_KINDS.has(kind)) return ctx.flowModes.get(String(meta?.flowId ?? "")) ?? "off";
  const f = KIND_FEATURE[kind];
  return f ? ctx.features[f] : "live";
}

/**
 * Writes planned messages. Rows whose dedup key exists are dropped; the rest
 * land as "scheduled" (live), "shadow" or "skipped" (a reason given).
 * Returns the ids actually inserted.
 */
async function plan(ctx: Ctx, rows: Planned[]): Promise<string[]> {
  const values: NewMessage[] = [];
  for (const { skipReason, ...r } of rows) {
    const mode = modeOf(ctx, r.kind, r.meta);
    if (mode === "off") continue;
    values.push({
      ...r,
      workspaceId: ctx.workspaceId,
      linePhone: r.linePhone ?? ctx.line?.phone ?? null,
      status: r.status ?? (skipReason ? "skipped" : mode === "shadow" ? "shadow" : "scheduled"),
      error: skipReason ?? r.error ?? null,
      sendAfter: r.sendAfter ?? ctx.now,
    });
  }
  if (values.length === 0) return [];
  const ids: string[] = [];
  for (let i = 0; i < values.length; i += 500) {
    const inserted = await db()
      .insert(schema.dispatchMessages)
      .values(values.slice(i, i + 500))
      .onConflictDoNothing({
        target: [schema.dispatchMessages.workspaceId, schema.dispatchMessages.dedupKey],
      })
      .returning({ id: schema.dispatchMessages.id, status: schema.dispatchMessages.status });
    for (const r of inserted) {
      ids.push(r.id);
      bump(ctx, `planned_${r.status}`);
    }
  }
  return ids;
}

function driverSkip(d: DriverLite | null | undefined): string | null {
  if (!d) return "Not on the roster";
  if (d.smsOptOut) return "Driver opted out of texts";
  if (!d.phone) return "No phone on file";
  return null;
}

// ─── 1. What reached the line ───────────────────────────────────────────

function isQuiet(ctx: Ctx, at: Date): boolean {
  const p = zonedParts(at, ctx.settings.timezone);
  if (!ctx.settings.quietWeekdays.includes(p.weekday)) return false;
  const start = hhmm(ctx.settings.quietStart, 5 * 60);
  const end = hhmm(ctx.settings.quietEnd, 19 * 60);
  return p.minutes >= start && p.minutes <= end;
}

function inBusinessHours(ctx: Ctx): boolean {
  const h = zonedParts(ctx.now, ctx.settings.timezone).hour;
  return h >= ctx.settings.businessStartHour && h < ctx.settings.businessEndHour;
}

async function recentlySent(ctx: Ctx, kind: string, phone: string, minutes: number): Promise<boolean> {
  const [row] = await db()
    .select({ id: schema.dispatchMessages.id })
    .from(schema.dispatchMessages)
    .where(
      and(
        eq(schema.dispatchMessages.workspaceId, ctx.workspaceId),
        eq(schema.dispatchMessages.kind, kind),
        eq(schema.dispatchMessages.phone, phone),
        inArray(schema.dispatchMessages.status, ["scheduled", "sending", "sent", "shadow"]),
        gt(schema.dispatchMessages.createdAt, new Date(ctx.now.getTime() - minutes * MIN)),
      ),
    )
    .limit(1);
  return Boolean(row);
}

const INTENT_ICON: Record<string, string> = {
  checking_in: "🟢",
  running_late: "🟡",
  arrived: "🔵",
  issue: "🚨",
  courtesy: "🤝",
  stop: "⛔",
  unknown: "⚪",
};

async function readInbox(ctx: Ctx) {
  if (ctx.features.inbox === "off" || !ctx.line) return;
  const line = ctx.line;
  const since = new Date(
    Math.max((ctx.row.inboundCursor ?? new Date(ctx.now.getTime() - 5 * MIN)).getTime() - 3 * MIN, ctx.now.getTime() - 24 * 60 * MIN),
  );
  const texts = await fetchLineTexts(line, since);
  await db()
    .update(schema.dispatchMessaging)
    .set({ inboundCursor: ctx.now })
    .where(eq(schema.dispatchMessaging.id, ctx.row.id));
  if (texts.length === 0) return;

  const known = new Set(
    (
      await db()
        .select({ id: schema.dispatchMessages.rcMessageId })
        .from(schema.dispatchMessages)
        .where(
          and(
            eq(schema.dispatchMessages.workspaceId, ctx.workspaceId),
            inArray(
              schema.dispatchMessages.rcMessageId,
              texts.map((t) => t.id),
            ),
          ),
        )
    ).map((r) => r.id),
  );
  const repliedThisTick = new Set<string>();

  for (const t of texts) {
    if (known.has(t.id)) continue;
    const driver = ctx.byPhone.get(digits(t.phone)) ?? null;

    if (t.direction === "out") {
      // A person texting from the line outside Martech. Kept only for drivers:
      // the line's owner also texts people who have nothing to do with dispatch.
      if (!driver) continue;
      await plan(ctx, [
        {
          direction: "out",
          channel: "sms",
          kind: "human",
          status: "sent",
          driverId: driver.id,
          phone: t.phone,
          body: t.text,
          dedupKey: `rc:${t.id}`,
          rcMessageId: t.id,
          sentAt: t.at,
          createdAt: t.at,
        },
      ]);
      bump(ctx, "human");
      continue;
    }

    const intent = parseIntent(t.text);
    const detected = detectLanguage(t.text);
    const [inboundId] = await plan(ctx, [
      {
        direction: "in",
        channel: "sms",
        kind: "inbound",
        status: "received",
        driverId: driver?.id ?? null,
        phone: t.phone,
        body: t.text,
        language: detected,
        intent,
        dedupKey: `rc:${t.id}`,
        rcMessageId: t.id,
        createdAt: t.at,
      },
    ]);
    if (!inboundId) continue;
    bump(ctx, "inbound");

    if (intent === "stop" && driver && !driver.smsOptOut) {
      await db().update(schema.drivers).set({ smsOptOut: true, updatedAt: ctx.now }).where(eq(schema.drivers.id, driver.id));
      driver.smsOptOut = true;
    }

    // Copy to the team chat. Emergencies go any time; the rest in business hours.
    // Texts read late (the inbox was off, or a backlog) are logged, not acted on.
    const fresh = ctx.now.getTime() - t.at.getTime() < RELAY_MAX_AGE_MS;
    const urgent = intent === "issue" && fresh;
    if (fresh && ctx.settings.dispatchChatId && (urgent || inBusinessHours(ctx))) {
      const who = driver ? driver.name : `Unknown (${t.phone})`;
      const label = intent.replace("_", " ").replace(/^\w/, (c) => c.toUpperCase());
      await plan(ctx, [
        {
          direction: "out",
          channel: "chat",
          kind: "relay",
          driverId: driver?.id ?? null,
          body: `${INTENT_ICON[intent] ?? "⚪"} **${label}** — ${who}\n> ${t.text.slice(0, 500)}`,
          dedupKey: `relay:${t.id}`,
        },
      ]);
    }
    if (urgent) {
      await plan(
        ctx,
        ctx.settings.emergencyPhones.map((p) => ({
          direction: "out",
          channel: "sms",
          kind: "escalation",
          phone: p,
          body: `🚨 URGENT from ${driver?.name ?? "unknown driver"} (${t.phone}):\n${t.text.slice(0, 300)}`,
          dedupKey: `esc:${t.id}:${digits(p)}`,
        })),
      );
    }

    // Custom flows on texts. A flow that answers the driver stands in for the
    // standard auto-reply, so the driver never gets two answers to one text.
    let answeredByFlow = false;
    if (driver && intent !== "stop" && ctx.now.getTime() - t.at.getTime() < REPLY_MAX_AGE_MS && ctx.flows.length) {
      const fires = firesForEvent(
        // A plain "thanks" only triggers flows that look for words.
        ctx.flows.filter((f) => intent !== "courtesy" || (f.trigger.type === "text_received" && f.trigger.match === "keywords")),
        { kind: "text", id: t.id, at: t.at, driver, text: t.text, phone: t.phone },
        ctx.flowEnv,
      );
      await planFires(ctx, fires);
      answeredByFlow = fires.some(
        (f) => f.flow.trigger.type === "text_received" && f.flow.trigger.replaceAutoReply && f.flow.actions.some((a) => a.type === "text_driver"),
      );
    }

    // Courtesy reply, after a grace period in which a person may answer first.
    if (
      !answeredByFlow &&
      ctx.features.autoReply !== "off" &&
      intent !== "courtesy" &&
      intent !== "stop" &&
      ctx.now.getTime() - t.at.getTime() < REPLY_MAX_AGE_MS &&
      !driver?.smsOptOut &&
      !isQuiet(ctx, t.at) &&
      !repliedThisTick.has(digits(t.phone)) &&
      !(await recentlySent(ctx, "auto_reply", t.phone, ctx.settings.autoReplyCooldownMinutes))
    ) {
      repliedThisTick.add(digits(t.phone));
      const tz = zoneFor(ctx, driver);
      const vars = {
        first_name: firstName(driver?.name),
        time: formatClock(zonedParts(t.at, tz).minutes),
        company: ctx.company,
      };
      const parts = driver
        ? bilingualParts(ctx.templates.replies[intent as ReplyIntent] ?? ctx.templates.replies.unknown, lang(driver) ?? detected, vars)
        : // Unknown number: English + Spanish, or Portuguese when that's what they wrote in.
          bilingualParts(ctx.templates.unregistered, detected === "pt" ? "pt" : null, vars);
      await plan(
        ctx,
        parts.map((body, i) => ({
          direction: "out",
          channel: "sms",
          kind: "auto_reply",
          driverId: driver?.id ?? null,
          phone: t.phone,
          body,
          language: driver ? (lang(driver) ?? detected) : detected === "pt" ? "pt" : null,
          dedupKey: `ar:${t.id}:${i}`,
          sendAfter: new Date(t.at.getTime() + ctx.settings.autoReplyDelaySeconds * 1000),
          expiresAt: new Date(t.at.getTime() + 20 * MIN),
          meta: { since: t.at.toISOString(), replyTo: inboundId },
        })),
      );
    }
  }
}

async function readMissedCalls(ctx: Ctx) {
  if (ctx.features.inbox === "off" || !ctx.line) return;
  // The call log lags a minute or two behind the call: read with overlap.
  const since = new Date(
    Math.max((ctx.row.callCursor ?? new Date(ctx.now.getTime() - 5 * MIN)).getTime() - 10 * MIN, ctx.now.getTime() - 24 * 60 * MIN),
  );
  const calls = await fetchMissedCalls(ctx.line, since);
  await db()
    .update(schema.dispatchMessaging)
    .set({ callCursor: ctx.now })
    .where(eq(schema.dispatchMessaging.id, ctx.row.id));

  for (const c of calls) {
    const driver = ctx.byPhone.get(digits(c.from)) ?? null;
    const [callId] = await plan(ctx, [
      {
        direction: "in",
        channel: "call",
        kind: "missed_call",
        status: "received",
        driverId: driver?.id ?? null,
        phone: c.from,
        body: `Missed call (${c.result})`,
        dedupKey: `call:${c.id}`,
        createdAt: c.at,
      },
    ]);
    if (!callId) continue;
    bump(ctx, "missed_calls");
    if (driver && ctx.flows.length && ctx.now.getTime() - c.at.getTime() <= 15 * MIN) {
      await step(ctx, "Custom flows", () =>
        planFires(ctx, firesForEvent(ctx.flows, { kind: "call", id: c.id, at: c.at, driver, phone: c.from }, ctx.flowEnv)),
      );
    }
    if (ctx.features.missedCall === "off") continue;
    const local = zonedParts(c.at, ctx.settings.timezone);
    if (local.hour >= ctx.settings.missedCallCutoffHour) continue;
    if (ctx.now.getTime() - c.at.getTime() > 15 * MIN) continue;
    if (driver?.smsOptOut) continue;
    if (await recentlySent(ctx, "missed_call_text", c.from, ctx.settings.missedCallCooldownMinutes)) continue;
    const vars = { first_name: driver ? firstName(driver.name) : "", company: ctx.company };
    const parts = bilingualParts(ctx.templates.missedCall, lang(driver), vars);
    const due = Math.max(ctx.now.getTime(), c.at.getTime() + ctx.settings.autoReplyDelaySeconds * 1000);
    await plan(
      ctx,
      parts.map((body, i) => ({
        direction: "out",
        channel: "sms",
        kind: "missed_call_text",
        driverId: driver?.id ?? null,
        phone: c.from,
        body,
        language: lang(driver),
        dedupKey: `mct:${c.id}:${i}`,
        sendAfter: new Date(due),
        expiresAt: new Date(c.at.getTime() + 25 * MIN),
        meta: { since: c.at.toISOString(), call: callId },
      })),
    );
  }
}

// ─── 2. What the trips call for ─────────────────────────────────────────

async function todaysTrips(ctx: Ctx) {
  const today = zonedParts(ctx.now, ctx.settings.timezone).ymd;
  return db()
    .select({
      id: schema.trips.id,
      tripDate: schema.trips.tripDate,
      run: schema.trips.run,
      start: schema.trips.start,
      end: schema.trips.end,
      status: schema.trips.status,
      driverId: schema.trips.driverId,
      driverName: schema.trips.driverName,
    })
    .from(schema.trips)
    .where(and(eq(schema.trips.workspaceId, ctx.workspaceId), eq(schema.trips.tripDate, today)));
}
type TripLite = Awaited<ReturnType<typeof todaysTrips>>[number];

async function planReminders(ctx: Ctx, trips: TripLite[]) {
  if (ctx.features.reminders === "off") return;
  const statuses = new Set(ctx.settings.reminderStatuses.map(statusKey));
  const s = ctx.settings;
  const rows: Planned[] = [];
  const seen = new Set<string>();
  for (const t of trips) {
    if (!t.driverId || !statuses.has(statusKey(t.status))) continue;
    const startMin = parseClock(t.start);
    if (startMin === null) continue;
    const driver = ctx.byId.get(t.driverId);
    const pickup = zonedInstant(t.tripDate, startMin, zoneFor(ctx, driver));
    const target = pickup.getTime() - s.reminderLeadMinutes * MIN;
    if (Math.abs(ctx.now.getTime() - target) > s.reminderWindowMinutes * MIN) continue;
    // One text per driver and pickup time, even with two runs at that time.
    const key = `rem:${t.tripDate}:${t.driverId}:${startMin}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const skip = driverSkip(driver);
    const vars = { first_name: firstName(driver?.name ?? t.driverName), pickup_time: formatClock(startMin), company: ctx.company };
    bilingualParts(ctx.templates.reminder, lang(driver), vars).forEach((body, i) =>
      rows.push({
        direction: "out",
        channel: "sms",
        kind: "reminder",
        driverId: t.driverId,
        phone: driver?.phone ?? null,
        body,
        language: lang(driver),
        dedupKey: `${key}:${i}`,
        expiresAt: new Date(target + (s.reminderWindowMinutes + 10) * MIN),
        meta: { run: t.run, start: t.start, status: t.status, tripId: t.id },
        ...(skip ? { skipReason: skip } : {}),
      }),
    );
  }
  await plan(ctx, rows);
}

async function planCloseNudges(ctx: Ctx, trips: TripLite[]) {
  if (ctx.features.closeNudges === "off") return;
  const s = ctx.settings;
  if (zonedParts(ctx.now, s.timezone).hour >= s.closeNudgeCutoffHour) return;
  const rows: Planned[] = [];
  for (const t of trips) {
    if (!t.driverId || !t.end) continue;
    const driver = ctx.byId.get(t.driverId);
    if (!driver?.closeNudge) continue;
    const bucket = tripBucket(t.status);
    if (bucket === "closed" || bucket === "declined") continue;
    const endMin = parseClock(t.end);
    if (endMin === null) continue;
    const end = zonedInstant(t.tripDate, endMin, zoneFor(ctx, driver));
    const target = end.getTime() + s.closeNudgeMinutesAfter * MIN;
    if (Math.abs(ctx.now.getTime() - target) > s.reminderWindowMinutes * MIN) continue;
    const key = `close:${t.tripDate}:${t.driverId}:${endMin}`;
    const skip = driverSkip(driver);
    const vars = { first_name: firstName(driver.name), end_time: formatClock(endMin), company: ctx.company };
    bilingualParts(ctx.templates.closeNudge, lang(driver), vars).forEach((body, i) =>
      rows.push({
        direction: "out",
        channel: "sms",
        kind: "close_nudge",
        driverId: t.driverId,
        phone: driver.phone,
        body,
        language: lang(driver),
        dedupKey: `${key}:${i}`,
        expiresAt: new Date(target + (s.reminderWindowMinutes + 10) * MIN),
        meta: { run: t.run, end: t.end, status: t.status, tripId: t.id },
        ...(skip ? { skipReason: skip } : {}),
      }),
    );
  }
  await plan(ctx, rows);
}

async function planAlerts(ctx: Ctx, trips: TripLite[]) {
  if (ctx.features.alerts === "off" || !ctx.settings.dispatchChatId || !inBusinessHours(ctx)) return;
  const atRisk: { key: string; line: string; driverId: string | null }[] = [];
  const overdue: typeof atRisk = [];
  for (const t of trips) {
    const k = statusKey(t.status);
    const who = t.driverName ?? "Unassigned";
    if (k === "atrisk") {
      atRisk.push({ key: `atrisk:${t.tripDate}:${t.run}:${t.start}`, line: `${who} — ${t.start} — ${t.run}`, driverId: t.driverId });
      continue;
    }
    const bucket = tripBucket(t.status);
    if ((bucket !== "in_progress" && bucket !== "not_accepted") || !t.end) continue;
    const endMin = parseClock(t.end);
    if (endMin === null) continue;
    const end = zonedInstant(t.tripDate, endMin, zoneFor(ctx, t.driverId ? ctx.byId.get(t.driverId) : null));
    if (ctx.now.getTime() > end.getTime() + ctx.settings.overdueAlertMinutes * MIN) {
      overdue.push({ key: `overdue:${t.tripDate}:${t.run}:${t.end}`, line: `${who} — ended ${t.end} — ${t.run}`, driverId: t.driverId });
    }
  }
  const groups = [
    { items: atRisk, title: (n: number) => `🚨 **At-risk runs (${n})**` },
    {
      items: overdue,
      title: (n: number) =>
        `⏰ **Overdue to close (${n})** — ${ctx.settings.overdueAlertMinutes}+ min past drop-off, still open`,
    },
  ];
  for (const { items, title } of groups) {
    if (items.length === 0) continue;
    // Claim per run first: only runs not alerted before make it into the post.
    const ids = await plan(
      ctx,
      items.map((a) => ({
        direction: "out",
        channel: "chat",
        kind: "alert",
        status: ctx.features.alerts === "shadow" ? "shadow" : "sending",
        driverId: a.driverId,
        body: a.line,
        dedupKey: a.key,
      })),
    );
    if (ids.length === 0 || ctx.features.alerts !== "live") continue;
    const fresh = await db()
      .select({ body: schema.dispatchMessages.body })
      .from(schema.dispatchMessages)
      .where(inArray(schema.dispatchMessages.id, ids));
    await sendChatRows(ctx, ids, `${title(fresh.length)}\n${fresh.map((f) => `> ${f.body}`).join("\n")}`);
  }
}

async function sendChatRows(ctx: Ctx, ids: string[], text: string) {
  try {
    if (!ctx.line) throw new LineError(ctx.lineError ?? "No line");
    const postId = await postToChat(ctx.line, ctx.settings.dispatchChatId, text);
    await db()
      .update(schema.dispatchMessages)
      .set({ status: "sent", sentAt: new Date(), rcMessageId: postId })
      .where(inArray(schema.dispatchMessages.id, ids));
    bump(ctx, "sent_chat", ids.length);
  } catch (err) {
    await db()
      .update(schema.dispatchMessages)
      .set({ status: "failed", error: (err as Error).message.slice(0, 500) })
      .where(inArray(schema.dispatchMessages.id, ids));
    bump(ctx, "failed");
  }
}

// ─── Custom flows ───────────────────────────────────────────────────────

async function flowHitRecently(ctx: Ctx, flowId: string, driverId: string, key: string, minutes: number) {
  const [row] = await db()
    .select({ id: schema.dispatchMessages.id })
    .from(schema.dispatchMessages)
    .where(
      and(
        eq(schema.dispatchMessages.workspaceId, ctx.workspaceId),
        eq(schema.dispatchMessages.driverId, driverId),
        sql`${schema.dispatchMessages.meta}->>'flowId' = ${flowId}`,
        sql`${schema.dispatchMessages.dedupKey} not like ${key + ":%"}`,
        gt(schema.dispatchMessages.createdAt, new Date(ctx.now.getTime() - minutes * MIN)),
      ),
    )
    .limit(1);
  return Boolean(row);
}

async function flowTextsToday(ctx: Ctx, driverId: string, zone: string) {
  const local = zonedParts(ctx.now, zone);
  const [{ n }] = await db()
    .select({ n: sql<number>`count(*)::int` })
    .from(schema.dispatchMessages)
    .where(
      and(
        eq(schema.dispatchMessages.workspaceId, ctx.workspaceId),
        eq(schema.dispatchMessages.driverId, driverId),
        eq(schema.dispatchMessages.kind, "flow"),
        inArray(schema.dispatchMessages.status, ["scheduled", "sending", "sent", "shadow"]),
        gt(schema.dispatchMessages.createdAt, zonedInstant(local.ymd, 0, zone)),
      ),
    );
  return n;
}

/** Turns flows that fired into messages (and notes). Dedup keys make a repeat tick a no-op. */
async function planFires(ctx: Ctx, fires: FlowFire[]) {
  for (const fire of fires) {
    const { flow, driver } = fire;
    if (driver && flow.cooldownMinutes > 0 && (await flowHitRecently(ctx, flow.id, driver.id, fire.key, flow.cooldownMinutes))) {
      bump(ctx, "flow_cooldown");
      continue;
    }
    const meta: Record<string, unknown> = { flowId: flow.id, flowName: flow.name, ...fire.meta };
    const answerable = fire.meta.event === "text" || fire.meta.event === "missed_call";
    const full = driver && flow.actions.some((a) => a.type === "text_driver")
      ? (await flowTextsToday(ctx, driver.id, zoneFor(ctx, driver as DriverLite))) >= DAILY_TEXTS_PER_DRIVER
      : false;
    const rows: Planned[] = [];
    const notes: { key: string; body: string }[] = [];
    flow.actions.forEach((a, i) => {
      const base = `${fire.key}:a${i}`;
      if (a.type === "text_driver") {
        if (!driver) return;
        // Texts answering a driver wait like auto-replies, so a person can answer first.
        const grace = answerable ? ctx.settings.autoReplyDelaySeconds * 1000 : 0;
        const sendAfter = new Date(Math.max(ctx.now.getTime(), fire.at.getTime() + Math.max(grace, a.delayMinutes * MIN)));
        const skip = driverSkip(driver as DriverLite) ?? (full ? `Daily limit of ${DAILY_TEXTS_PER_DRIVER} flow texts reached` : null);
        bilingualParts(a.message, lang(driver as DriverLite), fire.vars).forEach((body, p) =>
          rows.push({
            direction: "out",
            channel: "sms",
            kind: "flow",
            driverId: driver.id,
            phone: driver.phone,
            body,
            language: lang(driver as DriverLite),
            dedupKey: `${base}:${p}`,
            sendAfter,
            expiresAt: new Date(sendAfter.getTime() + 30 * MIN),
            meta: answerable ? { ...meta, since: fire.at.toISOString(), answerable: true } : meta,
            ...(skip ? { skipReason: skip } : {}),
          }),
        );
      } else if (a.type === "notify_team") {
        rows.push({
          direction: "out",
          channel: "chat",
          kind: "flow_alert",
          driverId: driver?.id ?? null,
          body: `⚙️ **${flow.name}** — ${fill(a.message, fire.vars)}`.slice(0, 1500),
          dedupKey: base,
          meta,
          ...(ctx.settings.dispatchChatId ? {} : { skipReason: "No team chat is set in Automations" }),
        });
      } else if (a.type === "text_phones") {
        for (const raw of a.phones) {
          const phone = normalizePhone(raw);
          if (!phone) continue;
          rows.push({
            direction: "out",
            channel: "sms",
            kind: "flow",
            phone,
            body: fill(a.message, fire.vars).slice(0, 1000),
            dedupKey: `${base}:${digits(phone)}`,
            meta: { ...meta, about: driver?.id ?? null },
          });
        }
      } else if (a.type === "add_note" && driver) {
        notes.push({ key: base, body: fill(a.message, fire.vars).slice(0, 1000) });
      }
    });
    const ids = await plan(ctx, rows);
    // Notes: the message row is the claim (dedup); the note is written only for a new, live one.
    let noted = 0;
    for (const n of notes) {
      const live = flow.mode === "live";
      const [id] = await plan(ctx, [
        { direction: "out", channel: "note", kind: "flow_note", driverId: driver!.id, body: n.body, dedupKey: n.key, meta, ...(live ? { status: "sent", sentAt: ctx.now } : {}) },
      ]);
      if (id && live) {
        await db().insert(schema.driverEvents).values({
          workspaceId: ctx.workspaceId,
          driverId: driver!.id,
          kind: "note",
          body: n.body,
          meta: { flowId: flow.id, flowName: flow.name, source: "flow" },
        });
      }
      if (id) noted++;
    }
    if (ids.length + noted > 0) {
      bump(ctx, "flow_fired");
      await db()
        .update(schema.dispatchFlows)
        .set({ lastFiredAt: ctx.now, fireCount: sql`${schema.dispatchFlows.fireCount} + 1` })
        .where(eq(schema.dispatchFlows.id, flow.id));
    }
  }
}

async function planFlowTrips(ctx: Ctx) {
  if (!ctx.flows.some((f) => ["before_pickup", "after_dropoff", "trip_status"].includes(f.trigger.type))) return;
  const today = zonedParts(ctx.now, ctx.settings.timezone).ymd;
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
    .where(and(eq(schema.trips.workspaceId, ctx.workspaceId), eq(schema.trips.tripDate, today)));
  await planFires(ctx, firesForTrips(ctx.flows, trips, ctx.flowEnv));
}

async function planFlowSchedules(ctx: Ctx) {
  if (!ctx.flows.some((f) => f.trigger.type === "schedule")) return;
  // Applicants still in Contractor Compliance aren't drivers yet.
  const drivers = ctx.drivers.filter((d) => !(d.status === "onboarding" && !d.mdd));
  await planFires(ctx, firesForSchedule(ctx.flows, drivers, ctx.flowEnv));
}

/** Flows driven by runs and the clock (texts and calls fire from the inbox). Plans only; the outbox sends. */
export async function planClockFlows(ctx: Ctx) {
  await planFlowTrips(ctx);
  await planFlowSchedules(ctx);
}

/** The flows that aren't off, ready for the engine. */
export async function loadFlows(workspaceId: string): Promise<Flow[]> {
  const rows = await db()
    .select()
    .from(schema.dispatchFlows)
    .where(and(eq(schema.dispatchFlows.workspaceId, workspaceId), inArray(schema.dispatchFlows.mode, ["shadow", "live"])));
  return rows.map((r) => ({ id: r.id, name: r.name, mode: r.mode as FeatureMode, ...readDefinition(r) }));
}

// ─── 3. Tips and broadcasts ─────────────────────────────────────────────

function textableDrivers(ctx: Ctx) {
  return ctx.drivers.filter((d) => d.status === "active" && d.phone && !d.smsOptOut);
}

async function planTips(ctx: Ctx) {
  if (ctx.features.tips === "off" || ctx.templates.tips.length === 0) return;
  const s = ctx.settings;
  const local = zonedParts(ctx.now, s.timezone);
  if (local.weekday !== s.tipWeekday || local.hour < s.tipStartHour || local.hour >= s.tipEndHour) return;
  if (s.tipSkipDates.includes(local.ymd)) return;
  const wk = isoWeek(local.ymd);
  const index = wk.week % ctx.templates.tips.length;
  const tip = ctx.templates.tips[index];
  const prefix = `tip:${wk.key}:`;
  const [{ n }] = await db()
    .select({ n: sql<number>`count(*)::int` })
    .from(schema.dispatchMessages)
    .where(and(eq(schema.dispatchMessages.workspaceId, ctx.workspaceId), like(schema.dispatchMessages.dedupKey, `${prefix}%`)));
  const targets = textableDrivers(ctx);
  if (n >= targets.length) return;
  const windowEnd = zonedInstant(local.ymd, s.tipEndHour * 60, s.timezone);
  const rows: Planned[] = [];
  for (const d of targets) {
    bilingualParts(tip, lang(d), { first_name: firstName(d.name), company: ctx.company }).forEach((body, i) =>
      rows.push({
        direction: "out",
        channel: "sms",
        kind: "tip",
        driverId: d.id,
        phone: d.phone,
        body,
        language: lang(d),
        dedupKey: `${prefix}${d.id}:${i}`,
        expiresAt: windowEnd,
        meta: { week: wk.key, tip: index + 1 },
      }),
    );
  }
  const ids = await plan(ctx, rows);
  if (n === 0 && ids.length > 0 && ctx.settings.dispatchChatId) {
    await plan(ctx, [
      {
        direction: "out",
        channel: "chat",
        kind: "relay",
        body: `📣 Weekly tip #${index + 1} starting — ${targets.length} drivers (${wk.key}), paced across the window.`,
        dedupKey: `tipnotice:${wk.key}`,
      },
    ]);
  }
}

async function startBroadcasts(ctx: Ctx) {
  if (ctx.features.broadcasts === "off") return;
  const due = await db()
    .select()
    .from(schema.dispatchBroadcasts)
    .where(
      and(
        eq(schema.dispatchBroadcasts.workspaceId, ctx.workspaceId),
        eq(schema.dispatchBroadcasts.status, "scheduled"),
        lte(schema.dispatchBroadcasts.startAt, ctx.now),
      ),
    );
  for (const b of due) {
    const a = b.audience;
    // Candidates still in Contractor Compliance (onboarding, not on the
    // portal yet) are applicants, not drivers: broadcasts skip them.
    let targets = ctx.drivers.filter(
      (d) => d.status !== "inactive" && !(d.status === "onboarding" && !d.mdd) && d.phone && !d.smsOptOut,
    );
    if (a.type === "language") targets = targets.filter((d) => lang(d) === a.language);
    if (a.type === "areas") {
      const areas = new Set((a.areas ?? []).map((x) => x.toLowerCase()));
      targets = targets.filter((d) => d.area && areas.has(d.area.toLowerCase()));
    }
    if (a.type === "drivers") {
      const ids = new Set(a.driverIds ?? []);
      targets = targets.filter((d) => ids.has(d.id));
    }
    const rows: Planned[] = [];
    for (const d of targets) {
      bilingualParts({ en: b.bodyEn ?? "", es: b.bodyEs ?? "", pt: b.bodyPt ?? "" }, lang(d), {
        first_name: firstName(d.name),
        company: ctx.company,
      }).forEach((body, i) =>
        rows.push({
          direction: "out",
          channel: b.attachmentData && i === 0 ? "mms" : "sms",
          kind: "broadcast",
          driverId: d.id,
          phone: d.phone,
          body,
          language: lang(d),
          broadcastId: b.id,
          dedupKey: `bc:${b.id}:${d.id}:${i}`,
          expiresAt: b.endAt,
        }),
      );
    }
    await plan(ctx, rows);
    await db()
      .update(schema.dispatchBroadcasts)
      .set({ status: "sending", recipients: targets.length, startedAt: ctx.now, updatedAt: ctx.now })
      .where(eq(schema.dispatchBroadcasts.id, b.id));
    if (ctx.settings.dispatchChatId) {
      await plan(ctx, [
        {
          direction: "out",
          channel: "chat",
          kind: "relay",
          body: `📣 Broadcast “${b.name}” starting — ${targets.length} drivers, paced. Replies will post here.`,
          dedupKey: `bcnotice:${b.id}`,
        },
      ]);
    }
  }
}

async function finishBroadcasts(ctx: Ctx) {
  const sending = await db()
    .select({ id: schema.dispatchBroadcasts.id, name: schema.dispatchBroadcasts.name })
    .from(schema.dispatchBroadcasts)
    .where(and(eq(schema.dispatchBroadcasts.workspaceId, ctx.workspaceId), eq(schema.dispatchBroadcasts.status, "sending")));
  for (const b of sending) {
    const [{ n }] = await db()
      .select({ n: sql<number>`count(*)::int` })
      .from(schema.dispatchMessages)
      .where(
        and(eq(schema.dispatchMessages.broadcastId, b.id), inArray(schema.dispatchMessages.status, ["scheduled", "sending"])),
      );
    if (n > 0) continue;
    await db()
      .update(schema.dispatchBroadcasts)
      .set({ status: "done", finishedAt: ctx.now, updatedAt: ctx.now })
      .where(eq(schema.dispatchBroadcasts.id, b.id));
  }
}

// ─── 4. The outbox ──────────────────────────────────────────────────────

const PRIORITY = sql`case
  when ${schema.dispatchMessages.kind} in ('escalation','manual','test','auto_reply','missed_call_text','relay') then 0
  when ${schema.dispatchMessages.kind} in ('reminder','close_nudge','flow','flow_alert') then 1
  else 2 end`;
const PACED = new Set(["tip", "broadcast"]);
const ANSWERABLE = new Set(["auto_reply", "missed_call_text"]);

async function someoneReplied(ctx: Ctx, phone: string, since: Date): Promise<boolean> {
  const [row] = await db()
    .select({ id: schema.dispatchMessages.id })
    .from(schema.dispatchMessages)
    .where(
      and(
        eq(schema.dispatchMessages.workspaceId, ctx.workspaceId),
        eq(schema.dispatchMessages.phone, phone),
        eq(schema.dispatchMessages.direction, "out"),
        inArray(schema.dispatchMessages.kind, ["human", "manual"]),
        gt(schema.dispatchMessages.createdAt, since),
      ),
    )
    .limit(1);
  return Boolean(row);
}

export async function sendRow(
  ctx: Pick<Ctx, "line" | "lineError" | "settings">,
  m: typeof schema.dispatchMessages.$inferSelect,
  attachments: Map<string, { name: string; type: string; base64: string } | null>,
): Promise<string> {
  if (!ctx.line) throw new LineError(ctx.lineError ?? "No sending line.");
  if (m.channel === "chat") {
    if (!ctx.settings.dispatchChatId) throw new LineError("No team chat is set.");
    return postToChat(ctx.line, ctx.settings.dispatchChatId, m.body ?? "");
  }
  if (!m.phone) throw new LineError("No phone number.");
  if (m.channel === "mms" && m.broadcastId) {
    if (!attachments.has(m.broadcastId)) {
      const [b] = await db()
        .select({
          name: schema.dispatchBroadcasts.attachmentName,
          type: schema.dispatchBroadcasts.attachmentType,
          data: schema.dispatchBroadcasts.attachmentData,
        })
        .from(schema.dispatchBroadcasts)
        .where(eq(schema.dispatchBroadcasts.id, m.broadcastId));
      attachments.set(
        m.broadcastId,
        b?.data && b.name && b.type ? { name: b.name, type: b.type, base64: b.data } : null,
      );
    }
    const file = attachments.get(m.broadcastId);
    if (file) return sendMms(ctx.line, m.phone, m.body ?? "", file);
  }
  return sendSms(ctx.line, m.phone, m.body ?? "");
}

async function processOutbox(ctx: Ctx, deadline: number) {
  const attachments = new Map<string, { name: string; type: string; base64: string } | null>();
  let paced = 0;
  while (Date.now() < deadline) {
    const due = await db()
      .select()
      .from(schema.dispatchMessages)
      .where(
        and(
          eq(schema.dispatchMessages.workspaceId, ctx.workspaceId),
          eq(schema.dispatchMessages.status, "scheduled"),
          or(lte(schema.dispatchMessages.sendAfter, new Date()), sql`${schema.dispatchMessages.sendAfter} is null`),
          paced >= ctx.settings.sendBatch ? sql`${schema.dispatchMessages.kind} not in ('tip','broadcast')` : sql`true`,
        ),
      )
      .orderBy(PRIORITY, asc(schema.dispatchMessages.sendAfter))
      .limit(20);
    if (due.length === 0) return;

    for (const m of due) {
      if (Date.now() >= deadline) return;
      if (PACED.has(m.kind) && paced >= ctx.settings.sendBatch) continue;
      // Claim it: an overlapping tick (lease expired mid-send) must not send it twice.
      const [claimed] = await db()
        .update(schema.dispatchMessages)
        .set({ status: "sending" })
        .where(and(eq(schema.dispatchMessages.id, m.id), eq(schema.dispatchMessages.status, "scheduled")))
        .returning({ id: schema.dispatchMessages.id });
      if (!claimed) continue;

      const settle = (set: Partial<NewMessage>) =>
        db().update(schema.dispatchMessages).set(set).where(eq(schema.dispatchMessages.id, m.id));

      if (m.expiresAt && m.expiresAt.getTime() < Date.now()) {
        await settle({ status: "skipped", error: "Expired — not sent in time" });
        bump(ctx, "expired");
        continue;
      }
      const mode = modeOf(ctx, m.kind, m.meta);
      if (mode !== "live") {
        await settle(mode === "shadow" ? { status: "shadow" } : { status: "skipped", error: "Automation turned off" });
        continue;
      }
      if (m.driverId && (KIND_FEATURE[m.kind] || FLOW_KINDS.has(m.kind)) && ctx.byId.get(m.driverId)?.smsOptOut) {
        await settle({ status: "skipped", error: "Driver opted out of texts" });
        continue;
      }
      const since = typeof m.meta?.since === "string" ? new Date(m.meta.since) : null;
      if ((ANSWERABLE.has(m.kind) || m.meta?.answerable === true) && m.phone && since && (await someoneReplied(ctx, m.phone, since))) {
        await settle({ status: "skipped", error: "Someone on the team already replied" });
        bump(ctx, "answered_by_human");
        continue;
      }
      try {
        const rcId = await sendRow(ctx, m, attachments);
        await settle({ status: "sent", sentAt: new Date(), rcMessageId: rcId || null, error: null });
        bump(ctx, `sent_${m.kind}`);
      } catch (err) {
        const e = err as Error;
        const attempts = Number(m.meta?.attempts ?? 0) + 1;
        if (err instanceof LineError && err.retryable && attempts < 3) {
          await settle({ status: "scheduled", sendAfter: new Date(Date.now() + MIN), meta: { ...(m.meta ?? {}), attempts } });
        } else {
          await settle({ status: "failed", error: e.message.slice(0, 500), meta: { ...(m.meta ?? {}), attempts } });
          bump(ctx, "failed");
        }
      }
      if (PACED.has(m.kind)) {
        paced++;
        if (ctx.settings.sendPaceSeconds > 0) await sleep(ctx.settings.sendPaceSeconds * 1000);
      }
    }
  }
}

// ─── The tick ───────────────────────────────────────────────────────────

async function loadDrivers(workspaceId: string): Promise<DriverLite[]> {
  return db()
    .select({
      id: schema.drivers.id,
      name: schema.drivers.name,
      phone: schema.drivers.phone,
      phoneAlt: schema.drivers.phoneAlt,
      language: schema.drivers.language,
      state: schema.drivers.state,
      area: schema.drivers.area,
      status: schema.drivers.status,
      mdd: schema.drivers.mdd,
      smsOptOut: schema.drivers.smsOptOut,
      closeNudge: schema.drivers.closeNudge,
    })
    .from(schema.drivers)
    .where(eq(schema.drivers.workspaceId, workspaceId));
}

export async function buildContext(row: Messaging, now = new Date()): Promise<Ctx> {
  const [ws] = await db()
    .select({ name: schema.workspaces.name })
    .from(schema.workspaces)
    .where(eq(schema.workspaces.id, row.workspaceId));
  const drivers = await loadDrivers(row.workspaceId);
  const byPhone = new Map<string, DriverLite>();
  // Inactive drivers last, so a number reused by an active driver wins.
  for (const d of [...drivers].sort((a, b) => Number(a.status !== "inactive") - Number(b.status !== "inactive"))) {
    for (const p of [d.phoneAlt, d.phone]) if (digits(p).length === 10) byPhone.set(digits(p), d);
  }
  let line: Line | null = null;
  let lineError: string | null = null;
  try {
    line = await openLine(row.senderUserId);
  } catch (err) {
    lineError = (err as Error).message;
  }
  const settings = readSettings(row.settings);
  const flows = await loadFlows(row.workspaceId);
  const byId = new Map(drivers.map((d) => [d.id, d]));
  const zone = (d: { state: string | null } | null | undefined) => {
    const st = (d?.state ?? "").trim().toUpperCase();
    return (st && settings.stateTimezones[st]) || settings.timezone;
  };
  const flowEnv: FlowEnv = {
    now,
    company: ws?.name ?? "",
    zoneFor: zone,
    timezone: settings.timezone,
    isQuiet: (at) => {
      const p = zonedParts(at, settings.timezone);
      if (!settings.quietWeekdays.includes(p.weekday)) return false;
      return p.minutes >= hhmm(settings.quietStart, 5 * 60) && p.minutes <= hhmm(settings.quietEnd, 19 * 60);
    },
    byId,
  };
  return {
    workspaceId: row.workspaceId,
    company: ws?.name ?? "",
    row,
    features: readFeatures(row.features),
    settings,
    templates: readTemplates(row.templates),
    now,
    line,
    lineError,
    drivers,
    byId,
    byPhone,
    summary: {},
    problems: lineError ? [lineError] : [],
    flows,
    flowModes: new Map(flows.map((f) => [f.id, f.mode])),
    flowEnv,
  };
}

async function step(ctx: Ctx, name: string, fn: () => Promise<void>) {
  try {
    await fn();
  } catch (err) {
    const msg =
      err instanceof RingCentralPermissionError
        ? `${name}: the RingCentral app needs the Read Messages permission.`
        : `${name}: ${(err as Error).message}`;
    ctx.problems.push(msg.slice(0, 300));
    console.error(`[dispatch-tick] ${ctx.workspaceId} ${msg}`);
  }
}

export async function tickWorkspace(workspaceId: string, now = new Date()) {
  const started = Date.now();
  const [row] = await db()
    .update(schema.dispatchMessaging)
    .set({ tickLockedUntil: new Date(now.getTime() + LEASE_MS) })
    .where(
      and(
        eq(schema.dispatchMessaging.workspaceId, workspaceId),
        or(
          sql`${schema.dispatchMessaging.tickLockedUntil} is null`,
          lte(schema.dispatchMessaging.tickLockedUntil, now),
        ),
      ),
    )
    .returning();
  if (!row) return { workspaceId, skipped: "busy" as const };

  const ctx = await buildContext(row, now);
  try {
    await step(ctx, "Inbox", () => readInbox(ctx));
    await step(ctx, "Missed calls", () => readMissedCalls(ctx));
    const trips = await todaysTrips(ctx);
    await step(ctx, "Reminders", () => planReminders(ctx, trips));
    await step(ctx, "Close-trip reminders", () => planCloseNudges(ctx, trips));
    await step(ctx, "Alerts", () => planAlerts(ctx, trips));
    await step(ctx, "Tips", () => planTips(ctx));
    await step(ctx, "Broadcasts", () => startBroadcasts(ctx));
    await step(ctx, "Custom flows", () => planClockFlows(ctx));
    await step(ctx, "Sending", () => processOutbox(ctx, started + TICK_BUDGET_MS));
    await step(ctx, "Broadcasts", () => finishBroadcasts(ctx));
  } finally {
    await db()
      .update(schema.dispatchMessaging)
      .set({
        tickLockedUntil: null,
        lastTickAt: new Date(),
        lastTickError: ctx.problems.length ? ctx.problems.join("\n") : null,
        lastTickSummary: ctx.summary,
      })
      .where(eq(schema.dispatchMessaging.id, row.id));
  }
  return { workspaceId, summary: ctx.summary, problems: ctx.problems };
}

/** Every workspace with at least one automation not off. */
export async function runDispatchTick(now = new Date()) {
  const rows = await db()
    .select({ workspaceId: schema.dispatchMessaging.workspaceId, features: schema.dispatchMessaging.features })
    .from(schema.dispatchMessaging)
    .where(isNotNull(schema.dispatchMessaging.workspaceId));
  // A workspace with a custom flow on runs too, even with every built-in automation off.
  const withFlows = new Set(
    (
      await db()
        .selectDistinct({ workspaceId: schema.dispatchFlows.workspaceId })
        .from(schema.dispatchFlows)
        .where(inArray(schema.dispatchFlows.mode, ["shadow", "live"]))
    ).map((r) => r.workspaceId),
  );
  const active = rows.filter(
    (r) => withFlows.has(r.workspaceId) || Object.values(readFeatures(r.features)).some((m) => m !== "off"),
  );
  const results = [];
  for (const r of active) results.push(await tickWorkspace(r.workspaceId, now));
  return results;
}

