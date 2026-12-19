import { and, eq, gt, inArray, isNotNull, lt, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { PortalLookupView } from "@/lib/db/schema";
import { OFFLINE_AFTER_MS, type PortalConnection } from "./connector";

/**
 * "Show addresses & names" on a run: the connector reads that one run from
 * the portal (the same query the portal's own run page makes) and hands the
 * answer back. The page shows it once and the answer is wiped; the row stays
 * as the record of who looked at which run, and when. Nothing about riders
 * is kept in Martech.
 */

/** First connector version that answers lookups. */
export const LOOKUP_MIN_VERSION = "2.3.0";
/** A lookup nobody picked up or answered in this long has failed. */
const STALE_MS = 3 * 60_000;
/** An answer nobody came back for is wiped after this. */
const UNREAD_MS = 5 * 60_000;
/** Per person, so the portal account is never read in bulk. */
const MAX_PER_HOUR = 30;

export function versionAtLeast(v: string | null | undefined, min: string): boolean {
  const a = (v ?? "").split(".").map((x) => parseInt(x, 10) || 0);
  const b = min.split(".").map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  return true;
}

/** Closes what went stale and wipes answers nobody read. */
async function tidy(workspaceId: string, now: Date) {
  const d = db();
  await d
    .update(schema.portalLookups)
    .set({ status: "error", error: "The connector didn't answer in time.", doneAt: now })
    .where(
      and(
        eq(schema.portalLookups.workspaceId, workspaceId),
        inArray(schema.portalLookups.status, ["pending", "working"]),
        lt(schema.portalLookups.createdAt, new Date(now.getTime() - STALE_MS)),
      ),
    );
  await d
    .update(schema.portalLookups)
    .set({ status: "expired", result: null })
    .where(
      and(
        eq(schema.portalLookups.workspaceId, workspaceId),
        isNotNull(schema.portalLookups.result),
        lt(schema.portalLookups.doneAt, new Date(now.getTime() - UNREAD_MS)),
      ),
    );
}

/** For the connector's poll: the lookups to do now, claimed. Empty for connectors too old to answer. */
export async function claimLookups(conn: PortalConnection, version: string | null | undefined) {
  if (!conn.enabled || !versionAtLeast(version, LOOKUP_MIN_VERSION)) return [];
  const now = new Date();
  await tidy(conn.workspaceId, now);
  const claimed = await db()
    .update(schema.portalLookups)
    .set({ status: "working", pickedAt: now })
    .where(
      and(
        eq(schema.portalLookups.workspaceId, conn.workspaceId),
        eq(schema.portalLookups.status, "pending"),
      ),
    )
    .returning({ id: schema.portalLookups.id, runId: schema.portalLookups.vehicleRunId });
  return claimed;
}

/** Someone is waiting on a lookup: the connector should poll often for a while. */
export async function lookupsActive(workspaceId: string): Promise<boolean> {
  const [row] = await db()
    .select({ id: schema.portalLookups.id })
    .from(schema.portalLookups)
    .where(
      and(
        eq(schema.portalLookups.workspaceId, workspaceId),
        gt(schema.portalLookups.createdAt, new Date(Date.now() - 2 * 60_000)),
      ),
    )
    .limit(1);
  return Boolean(row);
}

const clean = (v: unknown, max = 200) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
const names = (v: unknown) => (Array.isArray(v) ? v.map((x) => clean(x, 80)).filter(Boolean).slice(0, 40) : []);

/** Keeps only the shape the run view shows; anything else the connector sent is dropped. */
export function sanitizeView(body: Record<string, unknown>): PortalLookupView {
  const stops = Array.isArray(body.stops) ? body.stops : [];
  return {
    stops: stops.slice(0, 60).map((raw) => {
      const s = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
      return {
        order: typeof s.order === "number" && Number.isFinite(s.order) ? s.order : 0,
        address: clean(s.address),
        pickUp: names(s.pickUp),
        dropOff: names(s.dropOff),
      };
    }),
    passengers: names(body.passengers),
  };
}

/** The connector's answer for a lookup it claimed. */
export async function saveLookup(conn: PortalConnection, body: Record<string, unknown>): Promise<boolean> {
  const id = typeof body.id === "string" ? body.id : "";
  if (!id) return false;
  const error = clean(body.error, 300);
  const [row] = await db()
    .update(schema.portalLookups)
    .set(error ? { status: "error", error, doneAt: new Date() } : { status: "done", result: sanitizeView(body), doneAt: new Date() })
    .where(
      and(
        eq(schema.portalLookups.id, id),
        eq(schema.portalLookups.workspaceId, conn.workspaceId),
        eq(schema.portalLookups.status, "working"),
      ),
    )
    .returning({ id: schema.portalLookups.id });
  return Boolean(row);
}

export type LookupRequest = { ok: true; id: string } | { ok: false; message: string };

/** A person asks to see one run in full. Reuses their own lookup of it if one is under way. */
export async function requestLookup(workspaceId: string, userId: string, vehicleRunId: number): Promise<LookupRequest> {
  const d = db();
  const now = new Date();
  const [conn] = await d
    .select()
    .from(schema.portalConnections)
    .where(eq(schema.portalConnections.workspaceId, workspaceId))
    .limit(1);
  if (!conn || !conn.enabled) return { ok: false, message: "The portal connector isn't set up for this workspace." };
  if (!conn.lastSeenAt || now.getTime() - conn.lastSeenAt.getTime() > OFFLINE_AFTER_MS)
    return { ok: false, message: "The portal connector is offline, so the portal can't be asked right now." };
  if (!versionAtLeast(conn.agentVersion, LOOKUP_MIN_VERSION))
    return { ok: false, message: `The portal connector needs updating (version ${LOOKUP_MIN_VERSION} or later) to show this.` };
  if (conn.agentState === "login_required")
    return { ok: false, message: "The portal connector needs a new sign-in before it can ask the portal." };
  await tidy(workspaceId, now);

  const [mine] = await d
    .select({ id: schema.portalLookups.id })
    .from(schema.portalLookups)
    .where(
      and(
        eq(schema.portalLookups.workspaceId, workspaceId),
        eq(schema.portalLookups.requestedBy, userId),
        eq(schema.portalLookups.vehicleRunId, vehicleRunId),
        inArray(schema.portalLookups.status, ["pending", "working"]),
      ),
    )
    .limit(1);
  if (mine) return { ok: true, id: mine.id };

  const [{ n }] = await d
    .select({ n: sql<number>`count(*)::int` })
    .from(schema.portalLookups)
    .where(
      and(
        eq(schema.portalLookups.requestedBy, userId),
        gt(schema.portalLookups.createdAt, new Date(now.getTime() - 60 * 60_000)),
      ),
    );
  if (n >= MAX_PER_HOUR) return { ok: false, message: "That's a lot of runs looked up this hour. Try again a bit later." };

  const [row] = await d
    .insert(schema.portalLookups)
    .values({ workspaceId, requestedBy: userId, vehicleRunId })
    .returning({ id: schema.portalLookups.id });
  return { ok: true, id: row.id };
}

export type LookupState =
  | { status: "waiting"; picked: boolean }
  | { status: "done"; view: PortalLookupView }
  | { status: "error"; message: string };

/** The page asking whether the answer is in. The answer is handed over once, then wiped. */
export async function readLookup(workspaceId: string, userId: string, id: string): Promise<LookupState> {
  const d = db();
  await tidy(workspaceId, new Date());
  const [row] = await d
    .select()
    .from(schema.portalLookups)
    .where(
      and(
        eq(schema.portalLookups.id, id),
        eq(schema.portalLookups.workspaceId, workspaceId),
        eq(schema.portalLookups.requestedBy, userId),
      ),
    )
    .limit(1);
  if (!row) return { status: "error", message: "That lookup is gone. Try again." };
  if (row.status === "pending" || row.status === "working") return { status: "waiting", picked: row.status === "working" };
  if (row.status === "error") return { status: "error", message: row.error ?? "The portal couldn't be asked." };
  if (row.status !== "done" || !row.result) return { status: "error", message: "That answer was already shown. Ask again." };
  await d
    .update(schema.portalLookups)
    .set({ status: "shown", result: null, readAt: new Date() })
    .where(eq(schema.portalLookups.id, row.id));
  return { status: "done", view: row.result };
}
