"use server";

import { revalidatePath } from "next/cache";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { BroadcastAudience } from "@/lib/db/schema";
import { getWorkspaceContext } from "@/lib/data";
import { canUseDispatch, currentUser, isPlatformAdmin } from "@/lib/permissions";
import { isDemoSession, DEMO_BLOCKED_MSG } from "@/lib/demo";
import { normalizePhone } from "@/lib/dispatch/normalize";
import {
  FEATURES,
  FEATURE_MODES,
  readSettings,
  readTemplates,
  type FeatureMode,
  type MessagingSettings,
  type MessagingTemplates,
} from "@/lib/dispatch/messaging/config";
import { buildContext, sendRow, tickWorkspace } from "@/lib/dispatch/messaging/engine";
import { MAX_SMS_CHARS } from "@/lib/dispatch/messaging/text";
import { zonedInstant } from "@/lib/dispatch/messaging/clock";

type Fail = { ok: false; message: string };
export type MessagingResult = { ok: true; id?: string; info?: string } | Fail;

async function guard(opts: { manage?: boolean } = {}): Promise<
  { ok: true; workspaceId: string; userId: string } | Fail
> {
  if (await isDemoSession()) return { ok: false, message: DEMO_BLOCKED_MSG };
  const u = await currentUser();
  if (!u) return { ok: false, message: "Sign in again." };
  const { active } = await getWorkspaceContext();
  if (!active) return { ok: false, message: "No workspace selected." };
  if (!(await canUseDispatch(active.id))) return { ok: false, message: "You don't have access to Dispatch." };
  // Which line sends and what runs on its own is Vivo's call, not the desk's.
  if (opts.manage && !isPlatformAdmin(u.role))
    return { ok: false, message: "Only Vivo admins can change messaging automations." };
  return { ok: true, workspaceId: active.id, userId: u.id };
}

const revalidate = () => revalidatePath("/dispatch", "layout");

async function ensureRow(workspaceId: string) {
  await db().insert(schema.dispatchMessaging).values({ workspaceId }).onConflictDoNothing();
  const [row] = await db()
    .select()
    .from(schema.dispatchMessaging)
    .where(eq(schema.dispatchMessaging.workspaceId, workspaceId));
  return row;
}

// ─── Setup ───────────────────────────────────────────────────────────────

export async function saveMessagingSetup(input: {
  senderUserId: string | null;
  features: Record<string, string>;
  settings: Partial<MessagingSettings>;
  templates: MessagingTemplates;
}): Promise<MessagingResult> {
  const g = await guard({ manage: true });
  if (!g.ok) return g;
  if (input.senderUserId) {
    const [u] = await db()
      .select({ id: schema.users.id, phone: schema.users.rcFromNumber })
      .from(schema.users)
      .where(eq(schema.users.id, input.senderUserId));
    if (!u?.phone) return { ok: false, message: "That person hasn't connected RingCentral." };
  }
  const features = Object.fromEntries(
    FEATURES.map((f) => [f, FEATURE_MODES.includes(input.features[f] as FeatureMode) ? input.features[f] : "off"]),
  );
  const settings = readSettings(input.settings);
  settings.emergencyPhones = settings.emergencyPhones
    .map((p) => normalizePhone(p))
    .filter((p): p is string => !!p && /^\+1\d{10}$/.test(p));
  for (const k of ["reminderLeadMinutes", "autoReplyDelaySeconds", "sendBatch"] as const) {
    if (settings[k] < 0) return { ok: false, message: "Times and counts can't be negative." };
  }
  if (settings.sendBatch < 1 || settings.sendBatch > 40) return { ok: false, message: "Paced sends per minute must be 1–40." };
  const templates = readTemplates(input.templates);
  const tooLong = [templates.reminder, templates.closeNudge, templates.missedCall, templates.unregistered, ...templates.tips]
    .flatMap((t) => [t.en, t.es, t.pt])
    .find((t) => t.length > MAX_SMS_CHARS);
  if (tooLong) return { ok: false, message: `A template is over ${MAX_SMS_CHARS} characters.` };
  await ensureRow(g.workspaceId);
  await db()
    .update(schema.dispatchMessaging)
    .set({
      senderUserId: input.senderUserId,
      features,
      settings: settings as unknown as Record<string, unknown>,
      templates: templates as unknown as Record<string, unknown>,
      updatedById: g.userId,
      updatedAt: new Date(),
    })
    .where(eq(schema.dispatchMessaging.workspaceId, g.workspaceId));
  revalidate();
  return { ok: true };
}

/**
 * Switch one built-in automation (or the inbox reader) without resending the
 * whole setup, so a toggle on the list never overwrites someone else's edit.
 */
export async function setAutomationMode(feature: string, mode: string): Promise<MessagingResult> {
  const g = await guard({ manage: true });
  if (!g.ok) return g;
  if (!FEATURES.includes(feature as (typeof FEATURES)[number])) return { ok: false, message: "Unknown automation." };
  if (!FEATURE_MODES.includes(mode as FeatureMode)) return { ok: false, message: "Unknown mode." };
  if (feature === "inbox" && mode === "shadow") return { ok: false, message: "Reading texts is either on or off." };
  const row = await ensureRow(g.workspaceId);
  if (mode === "live" && !row.senderUserId && feature !== "inbox")
    return { ok: false, message: "Pick the sending line first (Settings)." };
  await db()
    .update(schema.dispatchMessaging)
    .set({
      features: sql`coalesce(${schema.dispatchMessaging.features}, '{}'::jsonb) || jsonb_build_object(${feature}::text, ${mode}::text)`,
      updatedById: g.userId,
      updatedAt: new Date(),
    })
    .where(eq(schema.dispatchMessaging.workspaceId, g.workspaceId));
  revalidate();
  return { ok: true };
}

/** Runs one tick for this workspace now, instead of waiting for the minute. */
export async function runMessagingTickNow(): Promise<MessagingResult> {
  const g = await guard({ manage: true });
  if (!g.ok) return g;
  await ensureRow(g.workspaceId);
  const r = await tickWorkspace(g.workspaceId);
  revalidate();
  if ("skipped" in r) return { ok: false, message: "A tick is already running — try again in a minute." };
  const parts = Object.entries(r.summary).map(([k, v]) => `${v} ${k.replace(/_/g, " ")}`);
  if (r.problems.length) return { ok: false, message: r.problems.join(" · ") };
  return { ok: true, info: parts.length ? parts.join(" · ") : "Nothing to do right now." };
}

// ─── Sending by hand ─────────────────────────────────────────────────────

async function sendNow(
  workspaceId: string,
  userId: string,
  row: { kind: "manual" | "test"; phone: string; body: string; driverId?: string | null },
): Promise<MessagingResult> {
  const setup = await ensureRow(workspaceId);
  const ctx = await buildContext(setup);
  if (!ctx.line) return { ok: false, message: ctx.lineError ?? "No sending line." };
  const [m] = await db()
    .insert(schema.dispatchMessages)
    .values({
      workspaceId,
      direction: "out",
      channel: "sms",
      kind: row.kind,
      status: "sending",
      driverId: row.driverId ?? null,
      phone: row.phone,
      linePhone: ctx.line.phone,
      body: row.body,
      createdById: userId,
    })
    .returning();
  try {
    const rcId = await sendRow(ctx, m, new Map());
    await db()
      .update(schema.dispatchMessages)
      .set({ status: "sent", sentAt: new Date(), rcMessageId: rcId || null })
      .where(eq(schema.dispatchMessages.id, m.id));
    revalidate();
    return { ok: true, id: m.id };
  } catch (err) {
    const message = (err as Error).message;
    await db()
      .update(schema.dispatchMessages)
      .set({ status: "failed", error: message.slice(0, 500) })
      .where(eq(schema.dispatchMessages.id, m.id));
    revalidate();
    return { ok: false, message };
  }
}

export async function textDriver(driverId: string, body: string): Promise<MessagingResult> {
  const g = await guard();
  if (!g.ok) return g;
  const text = body.trim();
  if (!text) return { ok: false, message: "Write the message first." };
  if (text.length > MAX_SMS_CHARS) return { ok: false, message: `Keep it under ${MAX_SMS_CHARS} characters.` };
  const [d] = await db()
    .select({ phone: schema.drivers.phone })
    .from(schema.drivers)
    .where(and(eq(schema.drivers.id, driverId), eq(schema.drivers.workspaceId, g.workspaceId)));
  if (!d) return { ok: false, message: "Driver not found." };
  if (!d.phone) return { ok: false, message: "This driver has no phone on file." };
  const r = await sendNow(g.workspaceId, g.userId, { kind: "manual", phone: d.phone, body: text, driverId });
  revalidatePath(`/dispatch/drivers/${driverId}`);
  return r;
}

/** One text to any number — to check a template or the line before going live. */
export async function sendTestText(phone: string, body: string): Promise<MessagingResult> {
  const g = await guard();
  if (!g.ok) return g;
  const to = normalizePhone(phone);
  if (!to || !/^\+1\d{10}$/.test(to)) return { ok: false, message: "Enter a US phone number." };
  if (!body.trim()) return { ok: false, message: "Write the message first." };
  return sendNow(g.workspaceId, g.userId, { kind: "test", phone: to, body: body.trim().slice(0, MAX_SMS_CHARS) });
}

// ─── Broadcasts ──────────────────────────────────────────────────────────

function localToInstant(v: string, tz: string): Date | null {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})$/.exec(v);
  return m ? zonedInstant(m[1], Number(m[2]) * 60 + Number(m[3]), tz) : null;
}

const MAX_ATTACHMENT_BYTES = 1_000_000;
const ATTACHMENT_TYPES = new Set(["image/jpeg", "image/png", "image/gif", "application/pdf"]);

export async function createBroadcast(input: {
  name: string;
  bodyEn: string;
  bodyEs: string;
  bodyPt?: string;
  audience: BroadcastAudience;
  /** Wall time in the workspace's zone, "yyyy-MM-ddTHH:mm". */
  startLocal: string;
  endLocal: string | null;
  attachment?: { name: string; type: string; base64: string } | null;
}): Promise<MessagingResult> {
  const g = await guard();
  if (!g.ok) return g;
  const name = input.name.trim();
  if (!name) return { ok: false, message: "Give the broadcast a name." };
  const en = input.bodyEn.trim();
  const es = input.bodyEs.trim();
  const pt = (input.bodyPt ?? "").trim();
  if (!en && !es) return { ok: false, message: "Write the message in English or Spanish — they're what drivers with no language set get." };
  if (en.length > MAX_SMS_CHARS || es.length > MAX_SMS_CHARS || pt.length > MAX_SMS_CHARS)
    return { ok: false, message: `Each language must stay under ${MAX_SMS_CHARS} characters.` };
  const tz = readSettings(
    (await db().select({ s: schema.dispatchMessaging.settings }).from(schema.dispatchMessaging).where(eq(schema.dispatchMessaging.workspaceId, g.workspaceId)))[0]?.s,
  ).timezone;
  const startAt = localToInstant(input.startLocal, tz);
  if (!startAt) return { ok: false, message: "Pick when it starts." };
  const endAt = input.endLocal ? localToInstant(input.endLocal, tz) : null;
  if (endAt && endAt <= startAt) return { ok: false, message: "It has to end after it starts." };
  const a = input.audience;
  if (!["all", "language", "areas", "drivers"].includes(a.type)) return { ok: false, message: "Pick who gets it." };
  if (a.type === "language" && !["en", "es", "pt"].includes(a.language ?? "")) return { ok: false, message: "Pick a language." };
  if (a.type === "areas" && !a.areas?.length) return { ok: false, message: "Pick at least one area." };
  if (a.type === "drivers") {
    if (!a.driverIds?.length) return { ok: false, message: "Pick at least one driver." };
    const own = await db()
      .select({ id: schema.drivers.id })
      .from(schema.drivers)
      .where(and(eq(schema.drivers.workspaceId, g.workspaceId), inArray(schema.drivers.id, a.driverIds)));
    a.driverIds = own.map((d) => d.id);
  }
  const att = input.attachment ?? null;
  if (att) {
    if (!ATTACHMENT_TYPES.has(att.type)) return { ok: false, message: "Attach a JPG, PNG, GIF or PDF." };
    if (Math.floor((att.base64.length * 3) / 4) > MAX_ATTACHMENT_BYTES)
      return { ok: false, message: "The attachment must be under 1 MB — carriers drop bigger MMS." };
  }
  const [b] = await db()
    .insert(schema.dispatchBroadcasts)
    .values({
      workspaceId: g.workspaceId,
      name,
      bodyEn: en || null,
      bodyEs: es || null,
      bodyPt: pt || null,
      audience: a,
      startAt,
      endAt,
      attachmentName: att?.name ?? null,
      attachmentType: att?.type ?? null,
      attachmentData: att?.base64 ?? null,
      status: "scheduled",
      createdById: g.userId,
    })
    .returning({ id: schema.dispatchBroadcasts.id });
  revalidate();
  return { ok: true, id: b.id };
}

/** Stops a broadcast: nothing more goes out; what was sent stays in the log. */
export async function cancelBroadcast(id: string): Promise<MessagingResult> {
  const g = await guard();
  if (!g.ok) return g;
  const [b] = await db()
    .update(schema.dispatchBroadcasts)
    .set({ status: "canceled", finishedAt: new Date(), updatedAt: new Date() })
    .where(
      and(
        eq(schema.dispatchBroadcasts.id, id),
        eq(schema.dispatchBroadcasts.workspaceId, g.workspaceId),
        inArray(schema.dispatchBroadcasts.status, ["draft", "scheduled", "sending"]),
      ),
    )
    .returning({ id: schema.dispatchBroadcasts.id });
  if (!b) return { ok: false, message: "That broadcast already finished." };
  await db()
    .update(schema.dispatchMessages)
    .set({ status: "skipped", error: "Broadcast canceled" })
    .where(and(eq(schema.dispatchMessages.broadcastId, id), eq(schema.dispatchMessages.status, "scheduled")));
  revalidate();
  return { ok: true };
}

// ─── Driver flags ────────────────────────────────────────────────────────

export async function setDriverTextingFlags(
  driverId: string,
  flags: { closeNudge?: boolean; smsOptOut?: boolean },
): Promise<MessagingResult> {
  const g = await guard();
  if (!g.ok) return g;
  const set: Partial<typeof schema.drivers.$inferInsert> = { updatedAt: new Date() };
  if (typeof flags.closeNudge === "boolean") set.closeNudge = flags.closeNudge;
  if (typeof flags.smsOptOut === "boolean") set.smsOptOut = flags.smsOptOut;
  const [d] = await db()
    .update(schema.drivers)
    .set(set)
    .where(and(eq(schema.drivers.id, driverId), eq(schema.drivers.workspaceId, g.workspaceId)))
    .returning({ id: schema.drivers.id });
  if (!d) return { ok: false, message: "Driver not found." };
  revalidatePath(`/dispatch/drivers/${driverId}`);
  return { ok: true };
}
