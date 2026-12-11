/**
 * Ingests EverDriven's "all runs" CSV — posted every 10 minutes by the Xpert
 * worker (workers/everdriven-sync) to /upload-schedule. Rows accumulate per
 * trip date; a re-upload updates a run's status in place and stamps when it
 * changed. A run turning "Declined" lands on the driver's timeline, which is
 * how a driver's record builds itself without anyone typing it.
 */
import { and, eq, inArray } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { businessDay } from "@/lib/business-time";
import { normalizeMdd, normalizeName, tidyName } from "./normalize";
import { REMOVED_STATUS, statusKey, tripBucket } from "./trips";

export interface RunRow {
  tripDate: string; // YYYY-MM-DD
  run: string;
  start: string;
  end: string | null;
  driverMdd: string | null;
  driverName: string | null;
  vehicle: string | null;
  stops: number | null;
  passengers: number | null;
  miles: string | null;
  status: string;
}

function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

/**
 * The portal writes dates as "12/10 Thu" — no year. Pick the year that puts
 * the date closest to today, so a January export of December runs (or the
 * reverse) still lands right. Full dates (12/10/2026, 2026-12-10) pass through.
 */
export function resolveTripDate(raw: string, today = businessDay(new Date())): string | null {
  const s = raw.trim();
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const m = s.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?/);
  if (!m) return null;
  const mm = m[1].padStart(2, "0");
  const dd = m[2].padStart(2, "0");
  if (m[3]) {
    const yyyy = m[3].length === 2 ? `20${m[3]}` : m[3];
    return `${yyyy}-${mm}-${dd}`;
  }
  const year = Number(today.slice(0, 4));
  const todayMs = Date.parse(`${today}T00:00:00Z`);
  let best: string | null = null;
  let bestDiff = Infinity;
  for (const y of [year - 1, year, year + 1]) {
    const candidate = `${y}-${mm}-${dd}`;
    const diff = Math.abs(Date.parse(`${candidate}T00:00:00Z`) - todayMs);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = candidate;
    }
  }
  return best;
}

const clean = (v: string | undefined) => {
  const s = (v ?? "").trim();
  return s === "" ? null : s;
};
const int = (v: string | undefined) => {
  const n = Number.parseInt((v ?? "").trim(), 10);
  return Number.isFinite(n) ? n : null;
};

/** Columns: Driver Name, Driver MDD, Vehicle, SR Name, Date, Start, End, Stops, Passengers, Miles, Status. */
export function parseRunsCsv(text: string): RunRow[] {
  const lines = text.replace(/^﻿/, "").split(/\r?\n/).filter((l) => l.trim() !== "");
  if (lines.length < 2) return [];
  const header = splitCsvLine(lines[0]).map((h) => h.trim().toLowerCase());
  const col = (...names: string[]) => {
    for (const n of names) {
      const i = header.indexOf(n);
      if (i >= 0) return i;
    }
    return -1;
  };
  const c = {
    driver: col("driver name"),
    mdd: col("driver mdd", "mdd"),
    vehicle: col("vehicle"),
    run: col("sr name", "run"),
    date: col("date"),
    start: col("start"),
    end: col("end"),
    stops: col("stops"),
    passengers: col("passengers"),
    miles: col("miles"),
    status: col("status"),
  };
  if (c.date < 0 || c.start < 0 || c.status < 0 || c.run < 0) return [];

  const today = businessDay(new Date());
  const rows: RunRow[] = [];
  for (const line of lines.slice(1)) {
    const f = splitCsvLine(line);
    const tripDate = resolveTripDate(f[c.date] ?? "", today);
    const run = clean(f[c.run]);
    const start = clean(f[c.start]);
    const status = clean(f[c.status]);
    if (!tripDate || !run || !start || !status) continue;
    rows.push({
      tripDate,
      run,
      start,
      end: c.end >= 0 ? clean(f[c.end]) : null,
      driverMdd: c.mdd >= 0 ? normalizeMdd(f[c.mdd]) : null,
      driverName: c.driver >= 0 ? clean(f[c.driver]) : null,
      vehicle: c.vehicle >= 0 ? clean(f[c.vehicle]) : null,
      stops: c.stops >= 0 ? int(f[c.stops]) : null,
      passengers: c.passengers >= 0 ? int(f[c.passengers]) : null,
      miles: c.miles >= 0 ? clean(f[c.miles]) : null,
      status,
    });
  }
  return rows;
}

export interface IngestResult {
  parsed: number;
  inserted: number;
  updated: number;
  statusChanges: number;
  unmatched: number;
  declinedEvents: number;
  newDrivers: number;
  /** Runs of the downloaded day(s) that the portal no longer lists. */
  removed: number;
}

const tripKey = (d: string, run: string, start: string) => `${d}|${run}|${start}`;

export async function ingestRunsCsv(workspaceId: string, csvText: string): Promise<IngestResult> {
  const rows = parseRunsCsv(csvText);
  const result: IngestResult = {
    parsed: rows.length,
    inserted: 0,
    updated: 0,
    statusChanges: 0,
    unmatched: 0,
    declinedEvents: 0,
    newDrivers: 0,
    removed: 0,
  };
  if (rows.length === 0) return result;

  const d = db();
  const now = new Date();

  // Match drivers by MDD first, then by name.
  const roster = await d
    .select({ id: schema.drivers.id, mdd: schema.drivers.mdd, normName: schema.drivers.normName, vehicle: schema.drivers.vehicle })
    .from(schema.drivers)
    .where(eq(schema.drivers.workspaceId, workspaceId));
  const byMdd = new Map(roster.filter((r) => r.mdd).map((r) => [r.mdd as string, r]));
  const byName = new Map(roster.map((r) => [r.normName, r]));
  const driverFor = (r: RunRow) =>
    (r.driverMdd ? byMdd.get(r.driverMdd) : undefined) ??
    (r.driverName ? byName.get(normalizeName(r.driverName)) : undefined) ??
    null;

  // The portal is the truth about who drives: an MDD we don't know yet joins
  // the roster (marked so someone completes the profile).
  const newcomers = new Map<string, RunRow>();
  for (const r of rows) {
    if (r.driverMdd && r.driverName && !driverFor(r) && !newcomers.has(r.driverMdd)) newcomers.set(r.driverMdd, r);
  }
  if (newcomers.size) {
    const created = await d
      .insert(schema.drivers)
      .values(
        [...newcomers.values()].map((r) => ({
          workspaceId,
          mdd: r.driverMdd,
          name: tidyName(r.driverName!),
          normName: normalizeName(r.driverName!),
          vehicle: r.vehicle,
          status: "active",
          notes: "Added automatically from the EverDriven portal — complete phone, area and language.",
        })),
      )
      .onConflictDoNothing()
      .returning({ id: schema.drivers.id, mdd: schema.drivers.mdd, normName: schema.drivers.normName, vehicle: schema.drivers.vehicle });
    for (const c of created) {
      byMdd.set(c.mdd as string, c);
      if (!byName.has(c.normName)) byName.set(c.normName, c);
    }
    if (created.length) {
      await d.insert(schema.driverEvents).values(
        created.map((c) => ({ workspaceId, driverId: c.id, kind: "status", body: "Added to the roster from the EverDriven portal", meta: { source: "everdriven" } })),
      );
    }
    result.newDrivers = created.length;
  }

  const dates = [...new Set(rows.map((r) => r.tripDate))];
  const existing = await d
    .select({
      id: schema.trips.id,
      tripDate: schema.trips.tripDate,
      run: schema.trips.run,
      start: schema.trips.start,
      status: schema.trips.status,
      driverId: schema.trips.driverId,
    })
    .from(schema.trips)
    .where(and(eq(schema.trips.workspaceId, workspaceId), inArray(schema.trips.tripDate, dates)));
  const existingByKey = new Map(existing.map((t) => [tripKey(t.tripDate, t.run, t.start), t]));

  const events: (typeof schema.driverEvents.$inferInsert)[] = [];
  const inserts: (typeof schema.trips.$inferInsert)[] = [];
  const seen = new Set<string>();
  const untouched: string[] = [];

  for (const r of rows) {
    const key = tripKey(r.tripDate, r.run, r.start);
    if (seen.has(key)) continue;
    seen.add(key);
    const driver = driverFor(r);
    if (!driver) result.unmatched++;
    const prev = existingByKey.get(key);
    const changed = prev ? statusKey(prev.status) !== statusKey(r.status) : false;

    const values = {
      end: r.end,
      driverId: driver?.id ?? null,
      driverMdd: r.driverMdd,
      driverName: r.driverName,
      vehicle: r.vehicle,
      stops: r.stops,
      passengers: r.passengers,
      miles: r.miles,
      status: r.status,
      lastSeenAt: now,
    };

    if (!prev) {
      inserts.push({ workspaceId, tripDate: r.tripDate, run: r.run, start: r.start, ...values, statusChangedAt: now, firstSeenAt: now });
    } else if (changed || prev.driverId !== (driver?.id ?? null)) {
      await d
        .update(schema.trips)
        .set(changed ? { ...values, statusChangedAt: now } : values)
        .where(eq(schema.trips.id, prev.id));
      result.updated++;
      if (changed) result.statusChanges++;
    } else {
      // Nothing moved: one bulk "still there" stamp below instead of a round trip per run.
      untouched.push(prev.id);
    }

    // A run that just turned Declined goes on the driver's record.
    const becameDeclined =
      tripBucket(r.status) === "declined" && (!prev || tripBucket(prev.status) !== "declined");
    if (becameDeclined && driver) {
      events.push({
        workspaceId,
        driverId: driver.id,
        kind: "declined",
        body: `Declined ${r.run} (${r.start})`,
        occurredAt: new Date(`${r.tripDate}T12:00:00Z`),
        meta: { run: r.run, tripDate: r.tripDate, start: r.start, source: "everdriven" },
      });
    }

    // Keep the roster's vehicle current from the portal.
    if (driver && r.vehicle && driver.vehicle !== r.vehicle) {
      await d.update(schema.drivers).set({ vehicle: r.vehicle }).where(eq(schema.drivers.id, driver.id));
      driver.vehicle = r.vehicle;
    }
  }

  // Each download is the whole day: a run we had for that day that is no
  // longer listed was pulled from the portal. Mark it, don't delete it.
  let gone = existing.filter(
    (t) => !seen.has(tripKey(t.tripDate, t.run, t.start)) && statusKey(t.status) !== statusKey(REMOVED_STATUS),
  );
  // A half-loaded download would look like a mass removal: past a third of
  // the day's runs, trust the earlier data and change nothing.
  if (gone.length > 10 && gone.length > existing.length / 3) gone = [];
  for (let i = 0; i < gone.length; i += 1000) {
    await d
      .update(schema.trips)
      .set({ status: REMOVED_STATUS, statusChangedAt: now })
      .where(inArray(schema.trips.id, gone.slice(i, i + 1000).map((t) => t.id)));
  }
  result.removed = gone.length;
  result.statusChanges += gone.length;

  for (let i = 0; i < untouched.length; i += 1000) {
    await d
      .update(schema.trips)
      .set({ lastSeenAt: now })
      .where(inArray(schema.trips.id, untouched.slice(i, i + 1000)));
  }

  for (let i = 0; i < inserts.length; i += 500) {
    const chunk = inserts.slice(i, i + 500);
    await d.insert(schema.trips).values(chunk).onConflictDoNothing();
    result.inserted += chunk.length;
  }
  if (events.length) {
    await d.insert(schema.driverEvents).values(events);
    result.declinedEvents = events.length;
  }

  await d.insert(schema.tripUploads).values({
    workspaceId,
    rows: rows.length,
    upserted: result.inserted + result.updated,
    statusChanges: result.statusChanges,
    unmatched: result.unmatched,
  });

  return result;
}
