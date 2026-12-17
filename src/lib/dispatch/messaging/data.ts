import { and, desc, eq, gte, ilike, inArray, isNotNull, lte, or, sql, type SQL } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { readFeatures, readSettings, readTemplates } from "./config";

/** The workspace's messaging setup, with defaults filled in. Never null. */
export async function getMessagingSetup(workspaceId: string) {
  const [row] = await db()
    .select()
    .from(schema.dispatchMessaging)
    .where(eq(schema.dispatchMessaging.workspaceId, workspaceId))
    .limit(1);
  const sender = row?.senderUserId
    ? ((
        await db()
          .select({
            id: schema.users.id,
            name: schema.users.name,
            email: schema.users.email,
            phone: schema.users.rcFromNumber,
            refreshExpiresAt: schema.users.rcRefreshTokenExpiresAt,
            connected: sql<boolean>`${schema.users.rcRefreshTokenEnc} is not null`,
          })
          .from(schema.users)
          .where(eq(schema.users.id, row.senderUserId))
      )[0] ?? null)
    : null;
  return {
    exists: Boolean(row),
    senderUserId: row?.senderUserId ?? null,
    sender,
    features: readFeatures(row?.features),
    settings: readSettings(row?.settings),
    templates: readTemplates(row?.templates),
    lastTickAt: row?.lastTickAt ?? null,
    lastTickError: row?.lastTickError ?? null,
    lastTickSummary: row?.lastTickSummary ?? null,
    inboundCursor: row?.inboundCursor ?? null,
  };
}
export type MessagingSetup = Awaited<ReturnType<typeof getMessagingSetup>>;

/** Teammates whose RingCentral connection could be the dispatch line. */
export async function getLineCandidates() {
  return db()
    .select({
      id: schema.users.id,
      name: schema.users.name,
      email: schema.users.email,
      phone: schema.users.rcFromNumber,
    })
    .from(schema.users)
    .where(and(isNotNull(schema.users.rcRefreshTokenEnc), isNotNull(schema.users.rcFromNumber)))
    .orderBy(schema.users.name);
}

export interface LogFilters {
  from: string; // inclusive instant (ISO)
  to: string;
  direction?: "in" | "out" | null;
  kind?: string | null;
  status?: string | null;
  q?: string | null;
  driverId?: string | null;
  broadcastId?: string | null;
}

export async function getMessageLog(workspaceId: string, f: LogFilters, limit = 400) {
  const m = schema.dispatchMessages;
  const where: SQL[] = [
    eq(m.workspaceId, workspaceId),
    gte(m.createdAt, new Date(f.from)),
    lte(m.createdAt, new Date(f.to)),
  ];
  if (f.direction) where.push(eq(m.direction, f.direction));
  if (f.kind) where.push(eq(m.kind, f.kind));
  if (f.status) where.push(eq(m.status, f.status));
  if (f.driverId) where.push(eq(m.driverId, f.driverId));
  if (f.broadcastId) where.push(eq(m.broadcastId, f.broadcastId));
  if (f.q) {
    const q = `%${f.q.trim()}%`;
    const digits = f.q.replace(/\D/g, "");
    where.push(
      or(
        ilike(m.body, q),
        ilike(schema.drivers.name, q),
        ...(digits.length >= 4 ? [ilike(m.phone, `%${digits}%`)] : []),
      )!,
    );
  }
  return db()
    .select({
      id: m.id,
      direction: m.direction,
      channel: m.channel,
      kind: m.kind,
      status: m.status,
      driverId: m.driverId,
      driverName: schema.drivers.name,
      phone: m.phone,
      body: m.body,
      intent: m.intent,
      error: m.error,
      createdAt: m.createdAt,
      sentAt: m.sentAt,
      sendAfter: m.sendAfter,
      author: schema.users.name,
      meta: m.meta,
    })
    .from(m)
    .leftJoin(schema.drivers, eq(schema.drivers.id, m.driverId))
    .leftJoin(schema.users, eq(schema.users.id, m.createdById))
    .where(and(...where))
    .orderBy(desc(m.createdAt))
    .limit(limit);
}
export type LogRow = Awaited<ReturnType<typeof getMessageLog>>[number];

/** Counts for the log's header: what went out, what came in, what failed. */
export async function getLogCounts(workspaceId: string, from: string, to: string) {
  const m = schema.dispatchMessages;
  const rows = await db()
    .select({ direction: m.direction, status: m.status, n: sql<number>`count(*)::int` })
    .from(m)
    .where(and(eq(m.workspaceId, workspaceId), gte(m.createdAt, new Date(from)), lte(m.createdAt, new Date(to))))
    .groupBy(m.direction, m.status);
  const get = (fn: (r: (typeof rows)[number]) => boolean) => rows.filter(fn).reduce((a, r) => a + r.n, 0);
  return {
    sent: get((r) => r.direction === "out" && r.status === "sent"),
    received: get((r) => r.direction === "in"),
    scheduled: get((r) => r.status === "scheduled" || r.status === "sending"),
    failed: get((r) => r.status === "failed"),
    shadow: get((r) => r.status === "shadow"),
  };
}

export async function getBroadcasts(workspaceId: string) {
  const b = schema.dispatchBroadcasts;
  const list = await db()
    .select({
      id: b.id,
      name: b.name,
      bodyEn: b.bodyEn,
      bodyEs: b.bodyEs,
      bodyPt: b.bodyPt,
      audience: b.audience,
      attachmentName: b.attachmentName,
      startAt: b.startAt,
      endAt: b.endAt,
      status: b.status,
      recipients: b.recipients,
      createdAt: b.createdAt,
      author: schema.users.name,
    })
    .from(b)
    .leftJoin(schema.users, eq(schema.users.id, b.createdById))
    .where(eq(b.workspaceId, workspaceId))
    .orderBy(desc(b.startAt))
    .limit(100);
  const ids = list.map((x) => x.id);
  const counts = ids.length
    ? await db()
        .select({
          broadcastId: schema.dispatchMessages.broadcastId,
          status: schema.dispatchMessages.status,
          n: sql<number>`count(*)::int`,
        })
        .from(schema.dispatchMessages)
        .where(inArray(schema.dispatchMessages.broadcastId, ids))
        .groupBy(schema.dispatchMessages.broadcastId, schema.dispatchMessages.status)
    : [];
  const replies = ids.length
    ? await db()
        .select({ broadcastId: b.id, n: sql<number>`count(distinct ${schema.dispatchMessages.phone})::int` })
        .from(schema.dispatchMessages)
        .innerJoin(b, eq(b.workspaceId, schema.dispatchMessages.workspaceId))
        .where(
          and(
            inArray(b.id, ids),
            eq(schema.dispatchMessages.direction, "in"),
            eq(schema.dispatchMessages.kind, "inbound"),
            sql`${schema.dispatchMessages.createdAt} >= coalesce(${b.startedAt}, ${b.startAt})`,
            sql`${schema.dispatchMessages.createdAt} <= coalesce(${b.finishedAt}, now()) + interval '24 hours'`,
            sql`${schema.dispatchMessages.phone} in (select phone from dispatch_messages x where x.broadcast_id = ${b.id} and x.status = 'sent')`,
          ),
        )
        .groupBy(b.id)
    : [];
  return list.map((x) => {
    const c = Object.fromEntries(counts.filter((r) => r.broadcastId === x.id).map((r) => [r.status, r.n]));
    return {
      ...x,
      sent: c.sent ?? 0,
      failed: c.failed ?? 0,
      pending: (c.scheduled ?? 0) + (c.sending ?? 0),
      skipped: c.skipped ?? 0,
      shadow: c.shadow ?? 0,
      replies: replies.find((r) => r.broadcastId === x.id)?.n ?? 0,
    };
  });
}
export type BroadcastRow = Awaited<ReturnType<typeof getBroadcasts>>[number];

/** A driver's messages, for the profile timeline. */
export async function getDriverMessages(driverId: string, limit = 200) {
  const m = schema.dispatchMessages;
  return db()
    .select({
      id: m.id,
      direction: m.direction,
      channel: m.channel,
      kind: m.kind,
      status: m.status,
      body: m.body,
      intent: m.intent,
      error: m.error,
      createdAt: m.createdAt,
      author: schema.users.name,
    })
    .from(m)
    .leftJoin(schema.users, eq(schema.users.id, m.createdById))
    .where(and(eq(m.driverId, driverId), sql`${m.channel} <> 'chat'`))
    .orderBy(desc(m.createdAt))
    .limit(limit);
}

/** The tick runs every minute; five without one means the scheduler stopped. */
export function tickIsStale(lastTickAt: Date | null): boolean {
  return !lastTickAt || Date.now() - lastTickAt.getTime() > 5 * 60_000;
}

/** "yyyy-MM-ddTHH:mm" in `tz`, `minutesAhead` from now — a datetime-local default. */
export function localInputValue(tz: string, minutesAhead = 0): string {
  const d = new Date(Date.now() + minutesAhead * 60_000);
  const f = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(d);
  const p = Object.fromEntries(f.map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}
