/**
 * The portal connector's side of Martech. A connector (a small worker on a
 * Vivo-controlled machine, see workers/everdriven-sync) polls every few
 * seconds; each poll is also its heartbeat. Martech decides what it does:
 * a pending manual request first, otherwise a scheduled fetch when the
 * client's window is open and the interval has passed. The worker never
 * decides timing, so schedule changes made in Martech apply on the next poll.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { and, desc, eq, inArray, isNotNull, lt, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { PortalSyncResult } from "@/lib/db/schema";
import { ingestRunsCsv } from "./ingest";
import { alertStateOf, announceConnectorState } from "./connector-alerts";

export type PortalConnection = typeof schema.portalConnections.$inferSelect;
export type PortalSync = typeof schema.portalSyncs.$inferSelect;

/** A connector that hasn't polled in this long is shown as offline. */
export const OFFLINE_AFTER_MS = 2 * 60_000;
/** A claimed fetch that never reported back is closed as failed after this. */
const RUNNING_TIMEOUT_MS = 10 * 60_000;
/** Minimum gap between two manual requests, so the portal account isn't hammered. */
export const MANUAL_COOLDOWN_MS = 2 * 60_000;
/** Raw CSVs older than this are dropped (the parsed trips stay). */
const RAW_RETENTION_DAYS = 30;

// ── tokens ───────────────────────────────────────────────────────────────────

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

/** A new connector token: shown once, only its hash is stored. */
export function mintToken(): { token: string; hash: string; preview: string } {
  const token = `mtc_${randomBytes(32).toString("base64url")}`;
  return { token, hash: hashToken(token), preview: `…${token.slice(-4)}` };
}

/** The connection a request's `Authorization: Bearer <token>` belongs to. */
export async function connectionFromRequest(req: Request): Promise<PortalConnection | null> {
  const header = req.headers.get("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!token.startsWith("mtc_")) return null;
  const hash = hashToken(token);
  const [conn] = await db()
    .select()
    .from(schema.portalConnections)
    .where(eq(schema.portalConnections.tokenHash, hash))
    .limit(1);
  if (!conn) return null;
  // Constant-time compare for good measure (the lookup already matched).
  const a = Buffer.from(conn.tokenHash);
  const b = Buffer.from(hash);
  return a.length === b.length && timingSafeEqual(a, b) ? conn : null;
}

// ── schedule ─────────────────────────────────────────────────────────────────

/** Hour of day (0-23) in the connection's timezone. */
function localHour(now: Date, timezone: string): number {
  const h = new Intl.DateTimeFormat("en-US", { timeZone: timezone, hour: "numeric", hourCycle: "h23" }).format(now);
  return Number(h) % 24;
}

export function inWindow(conn: Pick<PortalConnection, "windowStartHour" | "windowEndHour" | "timezone">, now = new Date()) {
  const h = localHour(now, conn.timezone);
  const { windowStartHour: s, windowEndHour: e } = conn;
  return s <= e ? h >= s && h < e : h >= s || h < e; // a window may cross midnight
}

export const isOnline = (conn: Pick<PortalConnection, "lastSeenAt">, now = Date.now()) =>
  !!conn.lastSeenAt && now - conn.lastSeenAt.getTime() < OFFLINE_AFTER_MS;

// ── poll: heartbeat + hand out work ──────────────────────────────────────────

export type AgentState = "ok" | "login_required" | "portal_changed" | "error";
const AGENT_STATES = new Set<AgentState>(["ok", "login_required", "portal_changed", "error"]);

export async function pollConnector(
  conn: PortalConnection,
  report: { state?: string; error?: string | null; version?: string | null },
): Promise<{ job: { id: string; trigger: string } | null }> {
  const d = db();
  const now = new Date();
  const state = AGENT_STATES.has(report.state as AgentState) ? (report.state as AgentState) : null;

  await d
    .update(schema.portalConnections)
    .set({
      lastSeenAt: now,
      ...(state ? { agentState: state, agentError: state === "ok" ? null : (report.error ?? null)?.slice(0, 500) } : {}),
      ...(report.version ? { agentVersion: report.version.slice(0, 40) } : {}),
    })
    .where(eq(schema.portalConnections.id, conn.id));
  // A poll after an offline alert means it's back, whatever else it reports.
  const announce = alertStateOf(state ?? conn.agentState) ?? (conn.alertedState === "offline" ? "ok" : null);
  if (announce && announce !== conn.alertedState) await announceConnectorState(conn.id, announce);

  // A fetch that never came back (worker killed, machine asleep) stops blocking the queue.
  await d
    .update(schema.portalSyncs)
    .set({ status: "failed", finishedAt: now, error: "The connector never reported back (timed out)." })
    .where(
      and(
        eq(schema.portalSyncs.connectionId, conn.id),
        eq(schema.portalSyncs.status, "running"),
        lt(schema.portalSyncs.startedAt, new Date(now.getTime() - RUNNING_TIMEOUT_MS)),
      ),
    );

  if (!conn.enabled) return { job: null };

  const active = await d
    .select({ id: schema.portalSyncs.id, status: schema.portalSyncs.status, trigger: schema.portalSyncs.trigger })
    .from(schema.portalSyncs)
    .where(and(eq(schema.portalSyncs.connectionId, conn.id), inArray(schema.portalSyncs.status, ["pending", "running"])))
    .orderBy(schema.portalSyncs.requestedAt);
  if (active.some((s) => s.status === "running")) return { job: null };

  // Someone pressed "Refresh": that goes first, whatever the hour.
  const pending = active.find((s) => s.status === "pending");
  if (pending) {
    const [claimed] = await d
      .update(schema.portalSyncs)
      .set({ status: "running", startedAt: now })
      .where(and(eq(schema.portalSyncs.id, pending.id), eq(schema.portalSyncs.status, "pending")))
      .returning({ id: schema.portalSyncs.id, trigger: schema.portalSyncs.trigger });
    return { job: claimed ?? null };
  }

  if (!inWindow(conn, now)) return { job: null };

  // Scheduled: the interval counts from the last fetch of any kind, so a
  // manual refresh doesn't cause a second download right after it.
  const [last] = await d
    .select({ startedAt: schema.portalSyncs.startedAt })
    .from(schema.portalSyncs)
    .where(and(eq(schema.portalSyncs.connectionId, conn.id), isNotNull(schema.portalSyncs.startedAt)))
    .orderBy(desc(schema.portalSyncs.startedAt))
    .limit(1);
  const dueAt = last?.startedAt ? last.startedAt.getTime() + conn.intervalMinutes * 60_000 : 0;
  // Small tolerance so a 10-min interval with 20-s polls doesn't drift to 10:20.
  if (now.getTime() < dueAt - 30_000) return { job: null };

  const [job] = await d
    .insert(schema.portalSyncs)
    .values({ connectionId: conn.id, workspaceId: conn.workspaceId, trigger: "schedule", status: "running", requestedAt: now, startedAt: now })
    .returning({ id: schema.portalSyncs.id, trigger: schema.portalSyncs.trigger });
  return { job };
}

// ── results ──────────────────────────────────────────────────────────────────

/** The connector delivers the CSV for a fetch it claimed (or unprompted, without syncId). */
export async function deliverRuns(
  conn: PortalConnection,
  syncId: string | null,
  csvText: string,
): Promise<{ sync: PortalSync; result: PortalSyncResult }> {
  const d = db();
  const now = new Date();
  const fileHash = createHash("sha256").update(csvText).digest("hex");

  let sync: PortalSync | undefined;
  if (syncId) {
    [sync] = await d
      .select()
      .from(schema.portalSyncs)
      .where(and(eq(schema.portalSyncs.id, syncId), eq(schema.portalSyncs.connectionId, conn.id)))
      .limit(1);
  }
  if (!sync) {
    [sync] = await d
      .insert(schema.portalSyncs)
      .values({ connectionId: conn.id, workspaceId: conn.workspaceId, trigger: "schedule", status: "running", startedAt: now })
      .returning();
  }

  // Same file as the last successful fetch: nothing to do, and no duplicate copy kept.
  const [previous] = await d
    .select({ fileHash: schema.portalSyncs.fileHash })
    .from(schema.portalSyncs)
    .where(and(eq(schema.portalSyncs.connectionId, conn.id), eq(schema.portalSyncs.status, "done"), isNotNull(schema.portalSyncs.fileHash)))
    .orderBy(desc(schema.portalSyncs.finishedAt))
    .limit(1);

  let result: PortalSyncResult;
  if (previous?.fileHash === fileHash) {
    result = { parsed: 0, inserted: 0, statusChanges: 0, declined: 0, removed: 0, newDrivers: 0, unmatched: 0, unchanged: true };
  } else {
    const r = await ingestRunsCsv(conn.workspaceId, csvText);
    result = {
      parsed: r.parsed,
      inserted: r.inserted,
      statusChanges: r.statusChanges,
      declined: r.declinedEvents,
      removed: r.removed,
      newDrivers: r.newDrivers,
      unmatched: r.unmatched,
    };
  }

  const [done] = await d
    .update(schema.portalSyncs)
    .set({
      status: "done",
      finishedAt: new Date(),
      result,
      error: null,
      fileHash,
      rawCsv: result.unchanged ? null : csvText,
    })
    .where(eq(schema.portalSyncs.id, sync.id))
    .returning();

  await d
    .update(schema.portalConnections)
    .set({ lastSeenAt: new Date(), agentState: "ok", agentError: null })
    .where(eq(schema.portalConnections.id, conn.id));
  if (conn.alertedState && conn.alertedState !== "ok") await announceConnectorState(conn.id, "ok");

  // Housekeeping: raw files past retention.
  await d
    .update(schema.portalSyncs)
    .set({ rawCsv: null })
    .where(
      and(
        eq(schema.portalSyncs.connectionId, conn.id),
        isNotNull(schema.portalSyncs.rawCsv),
        lt(schema.portalSyncs.requestedAt, sql`now() - interval '${sql.raw(String(RAW_RETENTION_DAYS))} days'`),
      ),
    );

  return { sync: done, result };
}

/** The connector couldn't fetch: record why, on the fetch and on the connection. */
export async function reportFailure(conn: PortalConnection, syncId: string | null, state: string, error: string) {
  const d = db();
  const now = new Date();
  const agentState = AGENT_STATES.has(state as AgentState) ? state : "error";
  if (syncId) {
    await d
      .update(schema.portalSyncs)
      .set({ status: "failed", finishedAt: now, error: error.slice(0, 500) || agentState })
      .where(and(eq(schema.portalSyncs.id, syncId), eq(schema.portalSyncs.connectionId, conn.id)));
  }
  await d
    .update(schema.portalConnections)
    .set({ lastSeenAt: now, agentState, agentError: agentState === "ok" ? null : error.slice(0, 500) || null })
    .where(eq(schema.portalConnections.id, conn.id));
  const announce = alertStateOf(agentState);
  if (announce && announce !== conn.alertedState) await announceConnectorState(conn.id, announce);
}

/**
 * While the old reminder bot still sends SMS, it gets the same file
 * (BOT_UPLOAD_URL; password from BOT_UPLOAD_PASSWORD, else the legacy
 * uploader's). Off when BOT_UPLOAD_URL is unset.
 */
export async function relayToBot(csvText: string, callerPassword?: string): Promise<string | null> {
  const url = process.env.BOT_UPLOAD_URL;
  // The bot shares its upload password with the legacy uploader, so the
  // legacy endpoint can pass the caller's along.
  const password = process.env.BOT_UPLOAD_PASSWORD ?? callerPassword ?? process.env.DISPATCH_UPLOAD_PASSWORD;
  if (!url || !password) return null;
  try {
    const form = new FormData();
    form.set("password", password);
    form.set("file", new Blob([csvText], { type: "text/csv" }), "runs.csv");
    const res = await fetch(`${url.replace(/\/$/, "")}/upload-schedule`, {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(60_000),
    });
    return res.ok ? null : `bot relay HTTP ${res.status}`;
  } catch (e) {
    return `bot relay failed: ${(e as Error).message}`;
  }
}

/** Human status line for the agent state. */
export function agentStateLabel(state: string | null): string {
  switch (state) {
    case "ok":
      return "Working";
    case "login_required":
      return "Portal sign-in expired";
    case "portal_changed":
      return "Portal page changed";
    case "error":
      return "Error";
    default:
      return "Waiting for first contact";
  }
}
