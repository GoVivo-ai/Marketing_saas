/**
 * Data the portal connector reads from EverDriven's own API (see
 * workers/everdriven-sync: `data` mode) — the provider's driver list with
 * eligibility, its standing routes, open offers and the day's runs in detail.
 * Martech decides what's due on each poll; the worker reads it and posts each
 * dataset to /api/connectors/everdriven/data.
 *
 * Nothing about riders is stored: the worker never asks for their names,
 * contacts, home addresses or the stop notes (free text that holds names and
 * phone numbers), and a stop without a facility name is a home.
 */
import { and, eq, inArray, notInArray, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { PortalDatasetState, PortalRouteSchedule, PortalRunStop, PortalRunTrip } from "@/lib/db/schema";
import { inWindow, type PortalConnection } from "./connector";
import { normalizeName } from "./normalize";

export const DATASETS = {
  runs: { label: "Run details", minutes: 15, description: "Today's runs with every stop, time and rider status." },
  offers: { label: "Open offers", minutes: 30, description: "Routes EverDriven is offering the provider right now." },
  drivers: { label: "Drivers & eligibility", minutes: 180, description: "Every driver on the portal, with eligibility, districts and plate." },
  routes: { label: "Route assignments", minutes: 360, description: "Standing routes: who drives each, which days, estimated pay." },
} as const;
export type Dataset = keyof typeof DATASETS;
export const DATASET_NAMES = Object.keys(DATASETS) as Dataset[];

/** A dataset handed out but never delivered is asked for again after this. */
const REQUEST_TIMEOUT_MS = 10 * 60_000;

/** What the connector should read now, if anything. Marks it as requested. */
export async function dueDatasets(conn: PortalConnection, now = new Date()): Promise<Dataset[]> {
  if (!conn.enabled || conn.agentState === "login_required" || !inWindow(conn, now)) return [];
  const state = conn.datasets ?? {};
  const due = DATASET_NAMES.filter((name) => {
    const s = state[name] ?? {};
    const requested = s.requestedAt ? Date.parse(s.requestedAt) : 0;
    const delivered = s.deliveredAt ? Date.parse(s.deliveredAt) : 0;
    if (requested > delivered && now.getTime() - requested < REQUEST_TIMEOUT_MS) return false; // in flight
    return now.getTime() - Math.max(delivered, requested) >= DATASETS[name].minutes * 60_000 - 30_000;
  });
  if (due.length) {
    const patch = Object.fromEntries(due.map((n) => [n, { ...(state[n] ?? {}), requestedAt: now.toISOString() }]));
    await db()
      .update(schema.portalConnections)
      .set({ datasets: sql`${schema.portalConnections.datasets} || ${JSON.stringify(patch)}::jsonb` })
      .where(eq(schema.portalConnections.id, conn.id));
  }
  return due;
}

async function markDataset(conn: PortalConnection, name: Dataset, patch: PortalDatasetState) {
  const now = new Date().toISOString();
  const value = { ...(conn.datasets?.[name] ?? {}), ...patch, deliveredAt: now };
  await db()
    .update(schema.portalConnections)
    .set({ datasets: sql`${schema.portalConnections.datasets} || ${JSON.stringify({ [name]: value })}::jsonb` })
    .where(eq(schema.portalConnections.id, conn.id));
}

// ── parsing helpers ──────────────────────────────────────────────────────────

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" ? (v as Obj) : {});
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const strs = (v: unknown) => (Array.isArray(v) ? v.map(str).filter((x): x is string => !!x) : []);
const ymd = (v: unknown) => (str(v)?.match(/^\d{4}-\d{2}-\d{2}/)?.[0] ?? null);
/** "2026-12-11T12:43:24" or "15:00:00" → "12:43". */
/** "94506-1234" → "94506". */
const zip5 = (v: unknown) => str(v)?.match(/^\d{5}/)?.[0] ?? null;
const hm = (v: unknown) => str(v)?.match(/(\d{2}:\d{2})(:\d{2})?$/)?.[1] ?? null;
const titleCase = (s: string | null) =>
  s ? s.toLowerCase().replace(/(^|[\s'-])\p{L}/gu, (m) => m.toUpperCase()) : null;
/** A place named after a rider ("Jane Doe Home - 123"): the portal doesn't always flag these. */
const looksLikeHome = (name: string) => /\bhome\b|sibling|grandma|grandpa|residence/i.test(name);
/** Only the portal's own image hosts; anything else could be a tracking pixel. */
const portalPhoto = (v: unknown) => {
  const u = str(v);
  if (!u) return null;
  try {
    const url = new URL(u);
    return url.protocol === "https:" && /(^|\.)everdriven\.com$/i.test(url.hostname) ? u : null;
  } catch {
    return null;
  }
};
const utc = (v: unknown) => {
  const t = str(v);
  const d = t ? new Date(/[zZ]|[+-]\d{2}:?\d{2}$/.test(t) ? t : `${t}Z`) : null;
  return d && !Number.isNaN(d.getTime()) ? d : null;
};
const equipmentOf = (v: unknown) =>
  (Array.isArray(v) ? v : [])
    .map((e) => ({ name: str(obj(e).name) ?? "", count: num(obj(e).count) ?? 0 }))
    .filter((e) => e.name);

/** Roster drivers of the workspace, by MDD and by the portal's driver code. */
async function rosterIndex(workspaceId: string) {
  const [roster, portal] = await Promise.all([
    db()
      .select({ id: schema.drivers.id, mdd: schema.drivers.mdd })
      .from(schema.drivers)
      .where(eq(schema.drivers.workspaceId, workspaceId)),
    db()
      .select({ code: schema.portalDrivers.code, driverId: schema.portalDrivers.driverId })
      .from(schema.portalDrivers)
      .where(eq(schema.portalDrivers.workspaceId, workspaceId)),
  ]);
  const byMdd = new Map(roster.filter((d) => d.mdd).map((d) => [d.mdd!.trim(), d.id]));
  const byCode = new Map(portal.filter((p) => p.code && p.driverId).map((p) => [p.code!, p.driverId!]));
  return { byMdd, byCode };
}

/**
 * A driver created from their lead (Contractor Compliance) has no MDD until
 * EverDriven lists them. When the portal shows an MDD the roster doesn't
 * know and exactly one MDD-less roster driver has that exact name, the
 * record takes the MDD — so the lead link carries over to the real driver
 * instead of a duplicate being created later. Same name twice: left alone.
 */
async function adoptNewcomers(ws: string, items: Obj[], byMdd: Map<string, string>, now: Date) {
  const fresh = items
    .map((it) => obj(it.payload))
    .filter((p) => p.deleteFlag !== true)
    .map((p) => ({ mdd: str(p.mDDCode), name: [str(p.firstName), str(p.lastName)].filter(Boolean).join(" ") }))
    .filter((p): p is { mdd: string; name: string } => !!p.mdd && !!p.name && !byMdd.has(p.mdd));
  if (fresh.length === 0) return;
  const waiting = await db()
    .select({ id: schema.drivers.id, normName: schema.drivers.normName, status: schema.drivers.status })
    .from(schema.drivers)
    .where(and(eq(schema.drivers.workspaceId, ws), sql`${schema.drivers.mdd} is null`, sql`${schema.drivers.status} <> 'inactive'`));
  if (waiting.length === 0) return;
  const byName = new Map<string, typeof waiting>();
  for (const w of waiting) byName.set(w.normName, [...(byName.get(w.normName) ?? []), w]);
  const portalNames = new Map<string, number>();
  for (const f of fresh) portalNames.set(normalizeName(f.name), (portalNames.get(normalizeName(f.name)) ?? 0) + 1);
  for (const f of fresh) {
    const key = normalizeName(f.name);
    const match = byName.get(key);
    if (!match || match.length !== 1 || portalNames.get(key) !== 1) continue;
    const driver = match[0];
    const [taken] = await db()
      .update(schema.drivers)
      .set({ mdd: f.mdd, ...(driver.status === "onboarding" ? { status: "active" } : {}), updatedAt: now })
      .where(and(eq(schema.drivers.id, driver.id), sql`${schema.drivers.mdd} is null`))
      .returning({ id: schema.drivers.id });
    if (!taken) continue;
    byMdd.set(f.mdd, driver.id);
    byName.delete(key);
    await db().insert(schema.driverEvents).values({
      workspaceId: ws,
      driverId: driver.id,
      kind: "status",
      body: `Now on EverDriven as MDD ${f.mdd}${driver.status === "onboarding" ? " — status: onboarding → active" : ""}.`,
      occurredAt: now,
      meta: { source: "everdriven", mdd: f.mdd },
    });
  }
}

// ── ingest ───────────────────────────────────────────────────────────────────

export interface DatasetResult {
  dataset: Dataset;
  received: number;
  [k: string]: unknown;
}

export async function ingestDataset(
  conn: PortalConnection,
  dataset: Dataset,
  body: { items?: unknown; error?: unknown; total?: unknown },
): Promise<DatasetResult> {
  const error = str(body.error);
  if (error || !Array.isArray(body.items)) {
    await markDataset(conn, dataset, { error: error ?? "The connector sent no items." });
    return { dataset, received: 0, error };
  }
  const items = body.items.map(obj);
  const result =
    dataset === "drivers"
      ? await ingestDrivers(conn, items, num(body.total))
      : dataset === "runs"
        ? await ingestRuns(conn, items)
        : await ingestRoutes(conn, items, dataset === "offers" ? "open" : "accepted", num(body.total));
  await markDataset(conn, dataset, { count: items.length, error: null });
  return { dataset, received: items.length, ...result };
}

async function ingestDrivers(conn: PortalConnection, items: Obj[], total: number | null) {
  const d = db();
  const now = new Date();
  const ws = conn.workspaceId;
  const { byMdd } = await rosterIndex(ws);
  await adoptNewcomers(ws, items, byMdd, now);

  const rows = items
    .map((it) => {
      const p = obj(it.payload);
      const v = obj(p.vehicleInfo);
      const portalId = str(it.keyValue);
      if (!portalId) return null;
      const mdd = str(p.mDDCode);
      return {
        workspaceId: ws,
        portalId,
        code: str(p.driverCode),
        mdd,
        firstName: titleCase(str(p.firstName)),
        lastName: titleCase(str(p.lastName)),
        eligible: p.eligibleFlag === true,
        districts: strs(p.eligibleDistricts),
        vehicle: { make: str(v.make), model: str(v.model), color: str(v.color), plate: str(v.licensePlate) },
        photoUrl: portalPhoto(p.picURL),
        deleted: p.deleteFlag === true,
        driverId: (mdd && byMdd.get(mdd)) || null,
        lastSeenAt: now,
      };
    })
    .filter((r): r is NonNullable<typeof r> => !!r);

  for (let i = 0; i < rows.length; i += 200) {
    await d
      .insert(schema.portalDrivers)
      .values(rows.slice(i, i + 200))
      .onConflictDoUpdate({
        target: [schema.portalDrivers.workspaceId, schema.portalDrivers.portalId],
        set: {
          code: sql`excluded.code`,
          mdd: sql`excluded.mdd`,
          firstName: sql`excluded.first_name`,
          lastName: sql`excluded.last_name`,
          eligible: sql`excluded.eligible`,
          districts: sql`excluded.districts`,
          vehicle: sql`excluded.vehicle`,
          photoUrl: sql`excluded.photo_url`,
          deleted: sql`excluded.deleted`,
          driverId: sql`excluded.driver_id`,
          lastSeenAt: sql`excluded.last_seen_at`,
        },
      });
  }

  // The roster follows the portal: eligibility, plate, districts, photo.
  const linked = rows.filter((r) => r.driverId && !r.deleted);
  const current = linked.length
    ? await d
        .select({
          id: schema.drivers.id,
          eligibility: schema.drivers.eligibility,
          code: schema.drivers.portalDriverCode,
          plate: schema.drivers.plate,
          photoUrl: schema.drivers.photoUrl,
          districts: schema.drivers.eligibleDistricts,
        })
        .from(schema.drivers)
        .where(inArray(schema.drivers.id, linked.map((r) => r.driverId!)))
    : [];
  const byId = new Map(current.map((c) => [c.id, c]));
  const changes: { id: string; eligibility: string; code: string | null; plate: string | null; photo: string | null; districts: string[] }[] = [];
  let eligibilityChanges = 0;
  const events: (typeof schema.driverEvents.$inferInsert)[] = [];
  for (const r of linked) {
    const c = byId.get(r.driverId!);
    if (!c) continue;
    const eligibility = r.eligible ? "eligible" : "not_eligible";
    const plate = r.vehicle.plate;
    const sameDistricts = JSON.stringify(c.districts ?? []) === JSON.stringify(r.districts);
    const changed =
      c.eligibility !== eligibility || c.code !== r.code || c.plate !== plate || c.photoUrl !== r.photoUrl || !sameDistricts;
    if (changed) changes.push({ id: c.id, eligibility, code: r.code, plate, photo: r.photoUrl, districts: r.districts });
    if (c.eligibility !== eligibility) {
      eligibilityChanges++;
      // The first read (from "not checked") isn't news; a flip later is.
      if (c.eligibility !== "unknown") {
        events.push({
          workspaceId: ws,
          driverId: c.id,
          kind: "compliance",
          body: `EverDriven marked them ${r.eligible ? "eligible" : "not eligible"}${r.eligible ? "" : " — they can't be given runs until it's fixed"}.`,
          occurredAt: now,
          meta: { source: "everdriven", from: c.eligibility, to: eligibility },
        });
      }
    }
  }
  // One statement for every changed driver: a round trip each is minutes on a big roster.
  for (let i = 0; i < changes.length; i += 500) {
    const chunk = JSON.stringify(changes.slice(i, i + 500));
    await d.execute(sql`
      update ${schema.drivers} as d set
        eligibility = c.eligibility,
        portal_driver_code = c.code,
        plate = c.plate,
        photo_url = c.photo,
        eligible_districts = c.districts,
        updated_at = ${now.toISOString()}::timestamptz
      from jsonb_to_recordset(${chunk}::jsonb)
        as c(id text, eligibility text, code text, plate text, photo text, districts jsonb)
      where d.id = c.id`);
  }
  const updated = changes.length;
  if (events.length) await d.insert(schema.driverEvents).values(events);
  // Roster drivers with an MDD the portal doesn't list. Only from a complete
  // list (the worker sends the portal's total): a partial read must never
  // mark the roster as gone.
  const complete = rows.length > 0 && total != null && rows.length >= total;
  let notOnPortal = 0;
  if (complete) {
    const missing = await d
      .select({ id: schema.drivers.id, eligibility: schema.drivers.eligibility })
      .from(schema.drivers)
      .where(
        and(
          eq(schema.drivers.workspaceId, ws),
          sql`${schema.drivers.mdd} is not null`,
          sql`${schema.drivers.eligibility} <> 'not_on_portal'`,
          ...(linked.length ? [notInArray(schema.drivers.id, linked.map((r) => r.driverId!))] : []),
        ),
      );
    notOnPortal = missing.length;
    if (missing.length) {
      await d
        .update(schema.drivers)
        .set({ eligibility: "not_on_portal", eligibilityCheckedAt: now, updatedAt: now })
        .where(inArray(schema.drivers.id, missing.map((m) => m.id)));
      // Someone who was on the list and dropped off it is news; never-checked isn't.
      const dropped = missing.filter((m) => m.eligibility === "eligible" || m.eligibility === "not_eligible");
      if (dropped.length)
        await d.insert(schema.driverEvents).values(
          dropped.map((m) => ({
            workspaceId: ws,
            driverId: m.id,
            kind: "compliance",
            body: "No longer on EverDriven's driver list — check their MDD or whether they left.",
            occurredAt: now,
            meta: { source: "everdriven", from: m.eligibility, to: "not_on_portal" },
          })),
        );
    }
  }
  // "The portal confirmed this at …" moves on every sync, changed or not.
  if (linked.length)
    await d
      .update(schema.drivers)
      .set({ eligibilityCheckedAt: now })
      .where(inArray(schema.drivers.id, linked.map((r) => r.driverId!)));

  return {
    linked: linked.length,
    notOnPortal,
    notOnRoster: rows.filter((r) => !r.driverId && !r.deleted).length,
    eligible: rows.filter((r) => r.eligible && !r.deleted).length,
    updated,
    eligibilityChanges,
  };
}

/**
 * Facilities (schools, centers) the provider's runs stop at. In a run the portal
 * leaves a home stop unnamed, but a route's first pick-up / last drop-off names
 * homes after the rider ("Jane Doe Home - 123") and never flags them, so a
 * route stop keeps its name only when it's one of these.
 */
async function facilityNames(workspaceId: string): Promise<Set<string>> {
  const rows = await db().execute<{ name: string }>(sql`
    select distinct upper(trim(s->>'name')) as name
    from ${schema.portalRuns}, jsonb_array_elements(${schema.portalRuns.stops}) s
    where ${schema.portalRuns.workspaceId} = ${workspaceId} and coalesce(s->>'name', '') <> ''`);
  return new Set(rows.map((r) => r.name).filter((n) => !looksLikeHome(n)));
}

async function ingestRoutes(conn: PortalConnection, items: Obj[], status: "accepted" | "open", total: number | null) {
  const d = db();
  const now = new Date();
  const ws = conn.workspaceId;
  const [{ byCode }, facilities] = await Promise.all([rosterIndex(ws), facilityNames(ws)]);
  const facility = (name: string | null) =>
    name && !looksLikeHome(name) && facilities.has(name.toUpperCase()) ? name : null;

  const rows = items
    .map((it) => {
      const p = obj(it.payload);
      const key = str(p.subscriptionRunId) ?? str(it.keyValue);
      if (!key) return null;
      const driver = obj(p.driverInfo);
      const driverCode = str(driver.driverCode);
      const schedules: PortalRouteSchedule[] = (Array.isArray(p.schedules) ? p.schedules : []).map((raw) => {
        const s = obj(raw);
        const stop = (v: unknown) => {
          const st = obj(v);
          const loc = obj(st.location);
          if (!Object.keys(st).length) return null;
          return {
            time: hm(st.dueTimeTLT),
            name: loc.personalLocation === true ? null : facility(str(loc.name)),
            city: titleCase(str(loc.city)),
          };
        };
        return {
          day: str(s.dayOfWeek),
          tripType: str(s.tripType),
          miles: num(s.estimatedMiles),
          pay: num(s.estimatedPayAmount),
          stops: num(s.numberOfStops),
          students: null,
          firstPickup: stop(s.firstPickUp),
          lastDropoff: stop(s.lastDropOff),
        };
      });
      const offer = obj(it.offer);
      return {
        workspaceId: ws,
        portalKey: key,
        status,
        routeName: str(p.routeName),
        startDate: ymd(p.startDate),
        endDate: ymd(p.endDate),
        districts: strs(p.districts),
        tripTypes: strs(p.tripTypes),
        pickupAmPm: strs(p.pickupAMPM),
        tripDays: strs(it.tripDays),
        driverCode,
        driverName: titleCase(str(driver.driverName)),
        driverId: (driverCode && byCode.get(driverCode)) || null,
        substitutes: (Array.isArray(p.substituteDriverInfo) ? p.substituteDriverInfo : [])
          .map((x) => ({ code: str(obj(x).driverCode), name: titleCase(str(obj(x).driverName)) }))
          .filter((x) => x.code || x.name),
        schedules,
        requirements: strs(it.requirements),
        equipment: equipmentOf(it.equipment),
        offeredAt: utc(offer.offeredToProviderUTC),
        lastSeenAt: now,
      };
    })
    .filter((r): r is NonNullable<typeof r> => !!r);

  let added = 0;
  for (let i = 0; i < rows.length; i += 200) {
    const res = await d
      .insert(schema.portalRoutes)
      .values(rows.slice(i, i + 200))
      .onConflictDoUpdate({
        target: [schema.portalRoutes.workspaceId, schema.portalRoutes.portalKey],
        set: {
          status: sql`excluded.status`,
          routeName: sql`excluded.route_name`,
          startDate: sql`excluded.start_date`,
          endDate: sql`excluded.end_date`,
          districts: sql`excluded.districts`,
          tripTypes: sql`excluded.trip_types`,
          pickupAmPm: sql`excluded.pickup_am_pm`,
          tripDays: sql`excluded.trip_days`,
          driverCode: sql`excluded.driver_code`,
          driverName: sql`excluded.driver_name`,
          driverId: sql`excluded.driver_id`,
          substitutes: sql`excluded.substitutes`,
          schedules: sql`excluded.schedules`,
          requirements: sql`excluded.requirements`,
          equipment: sql`excluded.equipment`,
          offeredAt: sql`coalesce(excluded.offered_at, ${schema.portalRoutes.offeredAt})`,
          lastSeenAt: sql`excluded.last_seen_at`,
        },
      })
      .returning({ first: schema.portalRoutes.firstSeenAt });
    added += res.filter((r) => Math.abs(r.first.getTime() - now.getTime()) < 5_000).length;
  }

  // What the portal stopped listing under this status is gone (taken, withdrawn, ended).
  // Only from a complete list: a partial read, or an empty one for standing
  // routes (a provider always has some), must not wipe the rest.
  const keys = rows.map((r) => r.portalKey);
  const complete = total != null && rows.length >= total && (status === "open" || rows.length > 0);
  const gone = !complete
    ? []
    : await d
    .update(schema.portalRoutes)
    .set({ status: "gone" })
    .where(
      and(
        eq(schema.portalRoutes.workspaceId, ws),
        eq(schema.portalRoutes.status, status),
        ...(keys.length ? [notInArray(schema.portalRoutes.portalKey, keys)] : []),
      ),
    )
    .returning({ id: schema.portalRoutes.id });

  return { saved: rows.length, new: added, gone: gone.length, withoutDriver: rows.filter((r) => !r.driverCode).length };
}

async function ingestRuns(conn: PortalConnection, items: Obj[]) {
  const d = db();
  const now = new Date();
  const ws = conn.workspaceId;
  const { byCode } = await rosterIndex(ws);

  const rows = items
    .map((it) => {
      const p = obj(it.payload);
      const vehicleRunId = num(p.vehicleRunID);
      const runDate = ymd(p.dueDateTLT);
      const routeName = str(p.routeName);
      if (!vehicleRunId || !runDate || !routeName) return null;
      const driver = obj(p.driverInfo);
      const driverCode = str(driver.driverCode);
      // Trip ids → trip numbers, so a stop can say who gets on/off by trip.
      const tripNo = new Map<string, number>();
      for (const raw of Array.isArray(p.trips) ? p.trips : []) {
        const t = obj(raw);
        const g = str(t.tripGUID);
        const n = num(t.tripNumber);
        if (g && n != null) tripNo.set(g, n);
      }
      const numbers = (guids: string[]) => guids.map((g) => tripNo.get(g)).filter((n): n is number => n != null);
      const stops: PortalRunStop[] = (Array.isArray(p.stops) ? p.stops : [])
        .map((raw) => {
          const s = obj(raw);
          const loc = obj(s.location);
          const pu = strs(s.pUTripGUIDs);
          const dropoff = strs(s.dOTripGUIDs);
          const name = loc.personalLocation === true || looksLikeHome(str(loc.name) ?? "") ? null : str(loc.name);
          return {
            order: num(s.order) ?? 0,
            time: hm(s.dueTimeTLT),
            kind: pu.length && dropoff.length ? "both" : pu.length ? "pickup" : dropoff.length ? "dropoff" : "stop",
            name,
            // A school's street address; a home's is never kept (the connector drops it too).
            address: name ? str(loc.address1) : null,
            city: titleCase(str(loc.city)),
            state: str(loc.state),
            zip: zip5(loc.zip),
            pickups: numbers(pu),
            dropoffs: numbers(dropoff),
          };
        })
        .sort((a, b) => a.order - b.order);
      const riders: PortalRunTrip[] = (Array.isArray(p.trips) ? p.trips : []).map((raw) => {
        const t = obj(raw);
        return {
          number: num(t.tripNumber),
          state: str(t.tripState),
          serviceLevel: str(t.serviceLevel),
          monitor: t.requiresMonitor === true,
          requirements: strs(t.requirements),
          equipment: strs(t.equipment),
        };
      });
      return {
        workspaceId: ws,
        runDate,
        vehicleRunId,
        routeName,
        runState: str(p.runState),
        miles: num(p.miles)?.toFixed(1) ?? null,
        passengers: num(it.passengers),
        districts: strs(p.districts),
        driverCode,
        driverName: titleCase(str(driver.driverName)),
        driverId: (driverCode && byCode.get(driverCode)) || null,
        substitute: driver.driverSubstituteFlag === true,
        plate: str(driver.vehicleLicense),
        stops,
        riders,
        requirements: strs(it.requirements),
        equipment: equipmentOf(it.equipment),
        lastSeenAt: now,
      };
    })
    .filter((r): r is NonNullable<typeof r> => !!r);

  for (let i = 0; i < rows.length; i += 150) {
    await d
      .insert(schema.portalRuns)
      .values(rows.slice(i, i + 150))
      .onConflictDoUpdate({
        target: [schema.portalRuns.workspaceId, schema.portalRuns.runDate, schema.portalRuns.vehicleRunId],
        set: {
          routeName: sql`excluded.route_name`,
          runState: sql`excluded.run_state`,
          miles: sql`excluded.miles`,
          passengers: sql`excluded.passengers`,
          districts: sql`excluded.districts`,
          driverCode: sql`excluded.driver_code`,
          driverName: sql`excluded.driver_name`,
          driverId: sql`excluded.driver_id`,
          substitute: sql`excluded.substitute`,
          plate: sql`excluded.plate`,
          stops: sql`excluded.stops`,
          riders: sql`excluded.riders`,
          requirements: sql`excluded.requirements`,
          equipment: sql`excluded.equipment`,
          lastSeenAt: sql`excluded.last_seen_at`,
        },
      });
  }
  return { saved: rows.length, matchedDriver: rows.filter((r) => r.driverId).length };
}
