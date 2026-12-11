/** Reads of the portal data (see portal-data.ts) for pages and the Dispatch API. */
import { and, asc, desc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";

export type PortalRun = typeof schema.portalRuns.$inferSelect;
export type PortalRoute = typeof schema.portalRoutes.$inferSelect;
export type PortalDriver = typeof schema.portalDrivers.$inferSelect;

/** The day's detailed runs, for matching against the trip list (by route name + first stop time). */
export async function getPortalRunsForDay(workspaceId: string, day: string) {
  return db()
    .select({
      id: schema.portalRuns.id,
      routeName: schema.portalRuns.routeName,
      firstTime: sql<string | null>`${schema.portalRuns.stops}->0->>'time'`,
    })
    .from(schema.portalRuns)
    .where(and(eq(schema.portalRuns.workspaceId, workspaceId), eq(schema.portalRuns.runDate, day)));
}

/** "06:30AM" (trip list) → "06:30" (portal stop time). */
export function clock24(t: string | null | undefined): string | null {
  const m = t?.trim().match(/^(\d{1,2}):(\d{2})\s*([AP]M)?$/i);
  if (!m) return null;
  let h = Number(m[1]) % 12;
  if (m[3]?.toUpperCase() === "PM") h += 12;
  if (!m[3]) h = Number(m[1]);
  return `${String(h).padStart(2, "0")}:${m[2]}`;
}

/** Finds the portal run for a trip row: same route name, and the first stop at the trip's start when several match. */
export function matchRun(
  runs: { id: string; routeName: string; firstTime: string | null }[],
  run: string,
  start: string,
): string | null {
  const same = runs.filter((r) => r.routeName.trim().toUpperCase() === run.trim().toUpperCase());
  if (same.length <= 1) return same[0]?.id ?? null;
  const t = clock24(start);
  return (same.find((r) => r.firstTime === t) ?? same[0]).id;
}

export async function getPortalRun(workspaceId: string, id: string) {
  const [row] = await db()
    .select({ run: schema.portalRuns, driverPhone: schema.drivers.phone, driverMdd: schema.drivers.mdd })
    .from(schema.portalRuns)
    .leftJoin(schema.drivers, eq(schema.drivers.id, schema.portalRuns.driverId))
    .where(and(eq(schema.portalRuns.workspaceId, workspaceId), eq(schema.portalRuns.id, id)))
    .limit(1);
  return row ?? null;
}

/** Portal facts for one roster driver: their portal record and the routes they drive or cover. */
export async function getDriverPortal(workspaceId: string, driverId: string) {
  const [record] = await db()
    .select()
    .from(schema.portalDrivers)
    .where(and(eq(schema.portalDrivers.workspaceId, workspaceId), eq(schema.portalDrivers.driverId, driverId)))
    .orderBy(desc(schema.portalDrivers.lastSeenAt))
    .limit(1);
  const routes = await db()
    .select()
    .from(schema.portalRoutes)
    .where(
      and(
        eq(schema.portalRoutes.workspaceId, workspaceId),
        eq(schema.portalRoutes.status, "accepted"),
        sql`(${schema.portalRoutes.endDate} is null or ${schema.portalRoutes.endDate} >= current_date)`,
        or(
          eq(schema.portalRoutes.driverId, driverId),
          ...(record?.code ? [sql`${schema.portalRoutes.substitutes} @> ${JSON.stringify([{ code: record.code }])}::jsonb`] : []),
        ),
      ),
    )
    .orderBy(asc(schema.portalRoutes.routeName));
  return { record: record ?? null, routes };
}

/** Estimated weekly pay of a route: each schedule's pay × the days it runs. */
export function weeklyPay(route: Pick<PortalRoute, "schedules">): number | null {
  let total = 0;
  let any = false;
  for (const s of route.schedules) {
    if (s.pay == null) continue;
    any = true;
    const days = (s.day ?? "").split(",").filter((d) => d.trim()).length || 1;
    total += s.pay * days;
  }
  return any ? Math.round(total * 100) / 100 : null;
}

export async function getRoutes(
  workspaceId: string,
  opts: { status?: "accepted" | "open"; q?: string | null; unassigned?: boolean; driverId?: string; ended?: boolean } = {},
) {
  const rows = await db()
    .select({ route: schema.portalRoutes, driverMdd: schema.drivers.mdd, driverStatus: schema.drivers.status })
    .from(schema.portalRoutes)
    .leftJoin(schema.drivers, eq(schema.drivers.id, schema.portalRoutes.driverId))
    .where(
      and(
        eq(schema.portalRoutes.workspaceId, workspaceId),
        eq(schema.portalRoutes.status, opts.status ?? "accepted"),
        ...(opts.q
          ? [or(ilike(schema.portalRoutes.routeName, `%${opts.q}%`), ilike(schema.portalRoutes.driverName, `%${opts.q}%`))!]
          : []),
        ...(opts.unassigned ? [sql`${schema.portalRoutes.driverCode} is null`] : []),
        ...(opts.driverId ? [eq(schema.portalRoutes.driverId, opts.driverId)] : []),
        // The portal keeps listing routes whose end date has passed.
        ...(opts.ended ? [] : [sql`(${schema.portalRoutes.endDate} is null or ${schema.portalRoutes.endDate} >= current_date)`]),
      ),
    )
    .orderBy(asc(schema.portalRoutes.routeName))
    .limit(1000);
  return rows;
}

export async function getPortalDrivers(
  workspaceId: string,
  opts: { eligible?: boolean; q?: string | null; mdds?: string[] } = {},
) {
  return db()
    .select({ portal: schema.portalDrivers, driver: { id: schema.drivers.id, name: schema.drivers.name, status: schema.drivers.status, phone: schema.drivers.phone, language: schema.drivers.language, area: schema.drivers.area } })
    .from(schema.portalDrivers)
    .leftJoin(schema.drivers, eq(schema.drivers.id, schema.portalDrivers.driverId))
    .where(
      and(
        eq(schema.portalDrivers.workspaceId, workspaceId),
        eq(schema.portalDrivers.deleted, false),
        ...(opts.eligible != null ? [eq(schema.portalDrivers.eligible, opts.eligible)] : []),
        ...(opts.mdds?.length ? [inArray(schema.portalDrivers.mdd, opts.mdds)] : []),
        ...(opts.q
          ? [
              or(
                ilike(schema.portalDrivers.firstName, `%${opts.q}%`),
                ilike(schema.portalDrivers.lastName, `%${opts.q}%`),
                eq(schema.portalDrivers.mdd, opts.q),
                eq(schema.portalDrivers.code, opts.q),
              )!,
            ]
          : []),
      ),
    )
    .orderBy(asc(schema.portalDrivers.firstName), asc(schema.portalDrivers.lastName));
}

export async function getPortalRuns(workspaceId: string, day: string, opts: { state?: string | null; driverId?: string } = {}) {
  return db()
    .select()
    .from(schema.portalRuns)
    .where(
      and(
        eq(schema.portalRuns.workspaceId, workspaceId),
        eq(schema.portalRuns.runDate, day),
        ...(opts.state ? [ilike(schema.portalRuns.runState, opts.state)] : []),
        ...(opts.driverId ? [eq(schema.portalRuns.driverId, opts.driverId)] : []),
      ),
    )
    .orderBy(sql`${schema.portalRuns.stops}->0->>'time'`, asc(schema.portalRuns.routeName));
}
