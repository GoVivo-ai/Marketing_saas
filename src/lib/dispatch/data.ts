/**
 * Reads for the Dispatch module. Everything is scoped by workspace; callers
 * check access first (see canUseDispatch in lib/permissions).
 */
import { and, asc, count, desc, eq, gte, ilike, inArray, lte, or, sql } from "drizzle-orm";
import { getDriverMessages } from "./messaging/data";
import { db, schema } from "@/lib/db";
import { businessDay } from "@/lib/business-time";
import { tripBucket, type TripBucket } from "./trips";
import { campaignFilterSql, sourceFilterSql } from "./lead-link";

export type DriverStatus = "onboarding" | "active" | "on_hold" | "inactive";

export const todayPacific = () => businessDay(new Date());

export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// ─── Overview ────────────────────────────────────────────────────────────

export async function getDispatchStats(workspaceId: string) {
  const d = db();
  const today = todayPacific();
  const [drivers] = await d
    .select({
      active: sql<number>`count(*) filter (where ${schema.drivers.status} = 'active')`.mapWith(Number),
      noRoutes: sql<number>`count(*) filter (where ${schema.drivers.status} = 'active' and not ${schema.drivers.hasRoutes})`.mapWith(Number),
      onboarding: sql<number>`count(*) filter (where ${schema.drivers.status} = 'onboarding')`.mapWith(Number),
      notEligible: sql<number>`count(*) filter (where ${schema.drivers.status} = 'active' and ${schema.drivers.eligibility} = 'not_eligible')`.mapWith(Number),
    })
    .from(schema.drivers)
    .where(eq(schema.drivers.workspaceId, workspaceId));

  const todayTrips = await d
    .select({ status: schema.trips.status })
    .from(schema.trips)
    .where(and(eq(schema.trips.workspaceId, workspaceId), eq(schema.trips.tripDate, today)));
  const byBucket = (b: TripBucket) => todayTrips.filter((t) => tripBucket(t.status) === b).length;

  const [covers] = await d
    .select({
      open: sql<number>`count(*) filter (where ${schema.driverCovers.status} = 'open')`.mapWith(Number),
      upcoming: count(),
    })
    .from(schema.driverCovers)
    .where(and(eq(schema.driverCovers.workspaceId, workspaceId), gte(schema.driverCovers.affectedOn, today)));

  const [lastUpload] = await d
    .select({ at: schema.tripUploads.createdAt, rows: schema.tripUploads.rows })
    .from(schema.tripUploads)
    .where(eq(schema.tripUploads.workspaceId, workspaceId))
    .orderBy(desc(schema.tripUploads.createdAt))
    .limit(1);

  return {
    today,
    drivers,
    trips: {
      total: todayTrips.length,
      notAccepted: byBucket("not_accepted"),
      declined: byBucket("declined"),
      inProgress: byBucket("in_progress"),
      closed: byBucket("closed"),
    },
    covers,
    lastUpload: lastUpload ?? null,
  };
}

// ─── Drivers ─────────────────────────────────────────────────────────────

export interface DirectoryFilters {
  q?: string | null;
  area?: string | null;
  status?: string | null;
  language?: string | null;
  /** A lead channel (meta_ads, website…) or "unlinked". */
  source?: string | null;
  /** Drivers whose lead came from this campaign. */
  campaign?: string | null;
  page?: number;
  pageSize?: number;
}

export async function getDriverDirectory(workspaceId: string, f: DirectoryFilters) {
  const d = db();
  const pageSize = f.pageSize ?? 50;
  const page = Math.max(1, f.page ?? 1);
  const where = [eq(schema.drivers.workspaceId, workspaceId)];
  if (f.q) {
    const like = `%${f.q.replace(/[%_]/g, "")}%`;
    const digits = f.q.replace(/\D/g, "");
    where.push(
      or(
        ilike(schema.drivers.name, like),
        ilike(schema.drivers.mdd, like),
        ilike(schema.drivers.email, like),
        ...(digits.length >= 4 ? [ilike(schema.drivers.phone, `%${digits}%`)] : []),
      )!,
    );
  }
  if (f.area) where.push(eq(schema.drivers.area, f.area));
  if (f.status === "no_routes") {
    where.push(eq(schema.drivers.status, "active"), eq(schema.drivers.hasRoutes, false));
  } else if (f.status) where.push(eq(schema.drivers.status, f.status));
  if (f.language) where.push(eq(schema.drivers.language, f.language));
  if (f.source) where.push(sourceFilterSql(f.source)!);
  if (f.campaign) where.push(campaignFilterSql(f.campaign));

  const cond = and(...where);
  const today = todayPacific();
  const since = addDays(today, -30);

  const [{ total }] = await d.select({ total: count() }).from(schema.drivers).where(cond);
  const rows = await d
    .select({
      id: schema.drivers.id,
      mdd: schema.drivers.mdd,
      name: schema.drivers.name,
      phone: schema.drivers.phone,
      email: schema.drivers.email,
      state: schema.drivers.state,
      area: schema.drivers.area,
      status: schema.drivers.status,
      hasRoutes: schema.drivers.hasRoutes,
      language: schema.drivers.language,
      eligibility: schema.drivers.eligibility,
      campaign: sql<string | null>`(select c.name from ${schema.leads} l join ${schema.campaigns} c on c.id = l.campaign_id where l.id = ${schema.drivers.leadId})`,
      tripsToday: sql<number>`(select count(*) from ${schema.trips} t where t.driver_id = ${schema.drivers.id} and t.trip_date = ${today})`.mapWith(Number),
      absences30d: sql<number>`(select count(*) from ${schema.driverCovers} c where c.driver_id = ${schema.drivers.id} and c.affected_on >= ${since})`.mapWith(Number),
      declined30d: sql<number>`(select count(*) from ${schema.driverEvents} e where e.driver_id = ${schema.drivers.id} and e.kind = 'declined' and e.occurred_at >= ${since}::date)`.mapWith(Number),
      lastTouchAt: sql<Date | null>`(select max(e.occurred_at) from ${schema.driverEvents} e where e.driver_id = ${schema.drivers.id} and e.kind in ('note','call'))`.mapWith((v) => (v ? new Date(v) : null)),
    })
    .from(schema.drivers)
    .where(cond)
    .orderBy(asc(schema.drivers.name))
    .limit(pageSize)
    .offset((page - 1) * pageSize);

  return { drivers: rows, total, page, totalPages: Math.max(1, Math.ceil(total / pageSize)) };
}

export async function getDriverAreas(workspaceId: string): Promise<string[]> {
  const rows = await db()
    .selectDistinct({ area: schema.drivers.area })
    .from(schema.drivers)
    .where(eq(schema.drivers.workspaceId, workspaceId))
    .orderBy(asc(schema.drivers.area));
  return rows.map((r) => r.area).filter((a): a is string => !!a);
}

export type DriverRecord = typeof schema.drivers.$inferSelect;

export type TimelineItem =
  | {
      type: "event";
      id: string;
      kind: string;
      body: string | null;
      at: Date;
      author: string | null;
      meta: Record<string, unknown> | null;
    }
  | {
      type: "cover";
      id: string;
      role: "absent" | "rescue";
      at: Date;
      affectedOn: string;
      reason: string | null;
      otherDriver: string | null;
      status: string;
      payment: string | null;
      comments: string | null;
    }
  | {
      type: "message";
      id: string;
      kind: string;
      direction: string;
      channel: string;
      status: string;
      body: string | null;
      intent: string | null;
      error: string | null;
      at: Date;
      author: string | null;
    };

export async function getDriverProfile(workspaceId: string, driverId: string) {
  const d = db();
  const [driver] = await d
    .select()
    .from(schema.drivers)
    .where(and(eq(schema.drivers.workspaceId, workspaceId), eq(schema.drivers.id, driverId)))
    .limit(1);
  if (!driver) return null;

  const lead = driver.leadId
    ? ((
        await d
          .select({ id: schema.leads.id, name: schema.leads.name, createdAt: schema.leads.createdAt })
          .from(schema.leads)
          .where(eq(schema.leads.id, driver.leadId))
          .limit(1)
      )[0] ?? null)
    : null;

  const events = await d
    .select({
      id: schema.driverEvents.id,
      kind: schema.driverEvents.kind,
      body: schema.driverEvents.body,
      at: schema.driverEvents.occurredAt,
      author: schema.users.name,
      meta: schema.driverEvents.meta,
    })
    .from(schema.driverEvents)
    .leftJoin(schema.users, eq(schema.users.id, schema.driverEvents.authorId))
    .where(eq(schema.driverEvents.driverId, driverId))
    .orderBy(desc(schema.driverEvents.occurredAt))
    .limit(300);

  const covers = await d
    .select()
    .from(schema.driverCovers)
    .where(
      and(
        eq(schema.driverCovers.workspaceId, workspaceId),
        or(eq(schema.driverCovers.driverId, driverId), eq(schema.driverCovers.rescueDriverId, driverId)),
      ),
    )
    .orderBy(desc(schema.driverCovers.affectedOn))
    .limit(200);

  // Automated reminders, replies, broadcasts — what went to and came from the driver.
  const messages = await getDriverMessages(driverId);

  const timeline: TimelineItem[] = [
    ...messages.map((m) => ({
      type: "message" as const,
      id: m.id,
      kind: m.kind,
      direction: m.direction,
      channel: m.channel,
      status: m.status,
      body: m.body,
      intent: m.intent,
      error: m.error,
      at: m.createdAt,
      author: m.author,
    })),
    ...events.map((e) => ({ type: "event" as const, ...e, meta: e.meta ?? null })),
    ...covers.map((c) => {
      const absent = c.driverId === driverId;
      return {
        type: "cover" as const,
        id: c.id,
        role: absent ? ("absent" as const) : ("rescue" as const),
        at: new Date(`${c.affectedOn}T12:00:00Z`),
        affectedOn: c.affectedOn,
        reason: c.reason,
        otherDriver: absent ? c.rescueDriverName : c.driverName,
        status: c.status,
        payment: c.payment,
        comments: c.comments,
      };
    }),
  ].sort((a, b) => b.at.getTime() - a.at.getTime());

  const today = todayPacific();
  const trips = await d
    .select()
    .from(schema.trips)
    .where(
      and(
        eq(schema.trips.driverId, driverId),
        gte(schema.trips.tripDate, addDays(today, -14)),
        lte(schema.trips.tripDate, addDays(today, 7)),
      ),
    )
    .orderBy(desc(schema.trips.tripDate), asc(schema.trips.start));

  const since = addDays(today, -90);
  const stats = {
    absences90d: covers.filter((c) => c.driverId === driverId && c.affectedOn >= since).length,
    rescues90d: covers.filter((c) => c.rescueDriverId === driverId && c.affectedOn >= since).length,
    declined90d: events.filter((e) => e.kind === "declined" && e.at >= new Date(`${since}T00:00:00Z`)).length,
    incidents90d: events.filter((e) => e.kind === "incident" && e.at >= new Date(`${since}T00:00:00Z`)).length,
  };

  return { driver, lead, timeline, trips, stats, today };
}

// ─── Trips ───────────────────────────────────────────────────────────────

export async function getTripDays(workspaceId: string): Promise<string[]> {
  const today = todayPacific();
  const rows = await db()
    .selectDistinct({ day: schema.trips.tripDate })
    .from(schema.trips)
    .where(
      and(
        eq(schema.trips.workspaceId, workspaceId),
        gte(schema.trips.tripDate, addDays(today, -7)),
        lte(schema.trips.tripDate, addDays(today, 14)),
      ),
    )
    .orderBy(asc(schema.trips.tripDate));
  return rows.map((r) => r.day);
}

export async function getTripsForDay(workspaceId: string, day: string) {
  const rows = await db()
    .select({
      id: schema.trips.id,
      run: schema.trips.run,
      start: schema.trips.start,
      end: schema.trips.end,
      status: schema.trips.status,
      statusChangedAt: schema.trips.statusChangedAt,
      lastSeenAt: schema.trips.lastSeenAt,
      vehicle: schema.trips.vehicle,
      stops: schema.trips.stops,
      passengers: schema.trips.passengers,
      miles: schema.trips.miles,
      driverMdd: schema.trips.driverMdd,
      driverName: sql<string | null>`coalesce(${schema.drivers.name}, ${schema.trips.driverName})`,
      driverId: schema.drivers.id,
      driverPhone: schema.drivers.phone,
      driverLanguage: schema.drivers.language,
      driverArea: schema.drivers.area,
    })
    .from(schema.trips)
    .leftJoin(schema.drivers, eq(schema.drivers.id, schema.trips.driverId))
    .where(and(eq(schema.trips.workspaceId, workspaceId), eq(schema.trips.tripDate, day)));
  // Sort by real clock time — the CSV's "02:30PM" doesn't sort as text.
  const minutes = (t: string) => {
    const m = t.match(/(\d{1,2}):(\d{2})\s*([AP]M)?/i);
    if (!m) return 0;
    let h = Number(m[1]) % 12;
    if (m[3]?.toUpperCase() === "PM") h += 12;
    return h * 60 + Number(m[2]);
  };
  return rows
    .map((r) => ({ ...r, bucket: tripBucket(r.status) }))
    .sort((a, b) => minutes(a.start) - minutes(b.start));
}

// ─── Covers ──────────────────────────────────────────────────────────────

export interface CoverFilters {
  from?: string | null;
  to?: string | null;
  status?: string | null;
  q?: string | null;
  page?: number;
  pageSize?: number;
}

export async function getCovers(workspaceId: string, f: CoverFilters) {
  const d = db();
  const pageSize = f.pageSize ?? 50;
  const page = Math.max(1, f.page ?? 1);
  const where = [eq(schema.driverCovers.workspaceId, workspaceId)];
  if (f.from) where.push(gte(schema.driverCovers.affectedOn, f.from));
  if (f.to) where.push(lte(schema.driverCovers.affectedOn, f.to));
  if (f.status) where.push(eq(schema.driverCovers.status, f.status));
  if (f.q) {
    const like = `%${f.q.replace(/[%_]/g, "")}%`;
    where.push(
      or(
        ilike(schema.driverCovers.driverName, like),
        ilike(schema.driverCovers.rescueDriverName, like),
        ilike(schema.driverCovers.area, like),
        ilike(schema.driverCovers.runs, like),
      )!,
    );
  }
  const cond = and(...where);
  const [{ total }] = await d.select({ total: count() }).from(schema.driverCovers).where(cond);
  const rows = await d
    .select()
    .from(schema.driverCovers)
    .where(cond)
    .orderBy(desc(schema.driverCovers.affectedOn), desc(schema.driverCovers.createdAt))
    .limit(pageSize)
    .offset((page - 1) * pageSize);
  return { covers: rows, total, page, totalPages: Math.max(1, Math.ceil(total / pageSize)) };
}

/** Light driver list for pickers (rescue driver, absent driver). */
export async function searchDriversLite(workspaceId: string, q: string, limit = 12) {
  const like = `%${q.replace(/[%_]/g, "")}%`;
  return db()
    .select({
      id: schema.drivers.id,
      name: schema.drivers.name,
      mdd: schema.drivers.mdd,
      area: schema.drivers.area,
      phone: schema.drivers.phone,
      status: schema.drivers.status,
    })
    .from(schema.drivers)
    .where(
      and(
        eq(schema.drivers.workspaceId, workspaceId),
        or(ilike(schema.drivers.name, like), ilike(schema.drivers.mdd, like)),
      ),
    )
    .orderBy(asc(schema.drivers.name))
    .limit(limit);
}

export async function driversByIds(ids: string[]) {
  if (!ids.length) return [];
  return db()
    .select({ id: schema.drivers.id, name: schema.drivers.name, mdd: schema.drivers.mdd, area: schema.drivers.area })
    .from(schema.drivers)
    .where(inArray(schema.drivers.id, ids));
}
