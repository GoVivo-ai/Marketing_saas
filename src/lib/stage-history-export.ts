import { createHmac, timingSafeEqual } from "node:crypto";
import { and, asc, eq, gte, lte, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";

/**
 * Stage-history export for funnel analysis (Growth reports): ONE row per lead,
 * no free text — when the lead reached each funnel stage, how fast the team
 * first called, and how hard it worked the lead in its first 24 hours.
 * Shared by the MCP tool `export_stage_history` and the signed CSV link.
 */

/** Funnel milestones, in funnel order. */
export const MILESTONES = [
  "attempted",
  "contacted",
  "interested",
  "cc",
  "hired",
  "lost",
] as const;
export type Milestone = (typeof MILESTONES)[number];

export const STAGE_HISTORY_COLUMNS = [
  "lead_id",
  "source",
  "created_at",
  "target_city",
  "target_state",
  "first_call_at",
  "first_call_source",
  "attempted_at",
  "contacted_at",
  "interested_at",
  "cc_at",
  "hired_at",
  "lost_at",
  "current_stage",
  "lost_reason_l1",
  "lost_reason_l3",
  "calls_24h",
  "manual_sms_24h",
  "platform_sms_24h",
  "total_calls",
  "total_manual_sms",
  "total_platform_sms",
  "assigned_to",
] as const;

type Cell = string | number | null;

interface StageRow {
  id: string;
  name: string;
  kind: string;
}

/**
 * Which workspace stages count as each milestone. Stage names are per
 * workspace, so this matches the names the pipelines use ("Attempted to
 * Contact", "In Contractor Compliance"…) plus the stage kind for won/lost.
 * Returned with the export so the mapping can be checked.
 */
export function milestoneOf(s: StageRow): Milestone | null {
  const n = s.name.toLowerCase();
  if (s.kind === "lost") return "lost";
  if (s.kind === "won" || /\bhired\b/.test(n)) return "hired";
  if (/contractor compliance/.test(n)) return "cc";
  if (/\battempt/.test(n)) return "attempted";
  if (/\binterested\b/.test(n) && !/\bnot interested\b/.test(n)) return "interested";
  if (/^contacted\b/.test(n)) return "contacted";
  return null;
}

/** "2026-12-07T17:44:12Z" — ISO UTC, second precision. */
const iso = (d: Date | string | null | undefined): string | null =>
  d ? new Date(d).toISOString().slice(0, 19) + "Z" : null;

export interface StageHistoryExport {
  columns: readonly string[];
  rows: Cell[][];
  /** Stage name → milestone column it feeds (null = not a milestone). */
  stageMap: Record<string, Milestone | null>;
}

/**
 * Builds the export for leads CREATED in [start, end]. `reachedStage` keeps
 * only leads that ever entered that stage (a stage name, or a milestone key
 * such as "cc"); entering it means a stage change into it, or sitting in it.
 */
export async function buildStageHistory(
  workspaceId: string,
  opts: { start: Date; end: Date; reachedStage?: string | null },
): Promise<StageHistoryExport> {
  const L = schema.leads;
  const inRange = and(
    eq(L.workspaceId, workspaceId),
    gte(L.createdAt, opts.start),
    lte(L.createdAt, opts.end),
  );

  const stages = await db()
    .select({ id: schema.stages.id, name: schema.stages.name, kind: schema.stages.kind })
    .from(schema.stages)
    .where(eq(schema.stages.workspaceId, workspaceId));
  const stageById = new Map(stages.map((s) => [s.id, s]));
  const milestoneByStage = new Map(stages.map((s) => [s.id, milestoneOf(s)]));
  const stageMap = Object.fromEntries(stages.map((s) => [s.name, milestoneOf(s)]));

  // Stage ids that satisfy `reachedStage` (by name or by milestone key).
  let reachIds: Set<string> | null = null;
  if (opts.reachedStage) {
    const want = opts.reachedStage.trim().toLowerCase();
    reachIds = new Set(
      stages
        .filter((s) => s.name.toLowerCase() === want || milestoneOf(s) === want)
        .map((s) => s.id),
    );
    if (reachIds.size === 0) {
      throw new StageHistoryError(
        `Unknown stage "${opts.reachedStage}". Stages: ${stages.map((s) => s.name).join(", ")}; or one of: ${MILESTONES.join(", ")}.`,
      );
    }
  }

  // The lead's owner: whoever it's assigned to, else the last agent who
  // logged activity on it — the same person the pipeline card shows.
  const owner = sql<string | null>`(
    select u.name from ${schema.users} u
    where u.id = coalesce(
      ${L.assignedToId},
      (select e.user_id from ${schema.leadEvents} e
        where e.lead_id = ${L.id} and e.user_id is not null
        order by e.created_at desc limit 1)
    )
  )`;

  const leads = await db()
    .select({
      id: L.id,
      source: L.source,
      createdAt: L.createdAt,
      stageId: L.stageId,
      l1: L.disqualL1,
      l3: L.disqualL3,
      targetCity: sql<string | null>`coalesce(${schema.adsets.cityName}, ${L.formData} ->> 'advertisement_area')`,
      targetState: schema.adsets.cityRegion,
      owner,
    })
    .from(L)
    .leftJoin(schema.adsets, eq(L.adsetId, schema.adsets.id))
    .where(inRange)
    .orderBy(asc(L.createdAt), asc(L.id));

  // Every event of the leads in range, in one pass (no giant id lists).
  const events = await db()
    .select({
      leadId: schema.leadEvents.leadId,
      type: schema.leadEvents.type,
      payload: schema.leadEvents.payload,
      at: schema.leadEvents.createdAt,
    })
    .from(schema.leadEvents)
    .innerJoin(L, eq(schema.leadEvents.leadId, L.id))
    .where(
      and(
        inRange,
        sql`${schema.leadEvents.type} in ('status_change', 'call', 'sms')`,
      ),
    )
    .orderBy(asc(schema.leadEvents.createdAt));

  // RingCentral calls the agents placed, matched to the lead by phone.
  const rcCalls = await db()
    .select({ leadId: schema.callLogs.leadId, at: schema.callLogs.startTime })
    .from(schema.callLogs)
    .innerJoin(L, eq(schema.callLogs.leadId, L.id))
    .where(
      and(
        inRange,
        sql`coalesce(lower(${schema.callLogs.direction}), 'outbound') = 'outbound'`,
      ),
    )
    .orderBy(asc(schema.callLogs.startTime));

  interface Acc {
    reached: Partial<Record<Milestone, Date>>;
    enteredIds: Set<string>;
    autoAttemptAt: Date | null;
    loggedCalls: Date[];
    rcCalls: Date[];
    manualSms: Date[];
    platformSms: Date[];
  }
  const acc = new Map<string, Acc>();
  const get = (id: string): Acc => {
    let a = acc.get(id);
    if (!a) {
      a = {
        reached: {},
        enteredIds: new Set(),
        autoAttemptAt: null,
        loggedCalls: [],
        rcCalls: [],
        manualSms: [],
        platformSms: [],
      };
      acc.set(id, a);
    }
    return a;
  };

  for (const e of events) {
    const a = get(e.leadId);
    const p = (e.payload ?? {}) as Record<string, unknown>;
    const at = new Date(e.at);
    if (e.type === "status_change") {
      const to = typeof p.toStageId === "string" ? p.toStageId : null;
      if (!to) continue;
      a.enteredIds.add(to);
      const m = milestoneByStage.get(to);
      if (m && !a.reached[m]) a.reached[m] = at;
      if (p.reason === "auto_contacted" && m === "attempted" && !a.autoAttemptAt)
        a.autoAttemptAt = at;
    } else if (e.type === "call") {
      a.loggedCalls.push(at);
    } else if (e.type === "sms") {
      // Score-rule auto-texts are the platform's, not the agent's.
      if (p.automated === true) continue;
      if (p.manual === false) a.platformSms.push(at);
      else a.manualSms.push(at);
    }
  }
  for (const c of rcCalls) if (c.leadId) get(c.leadId).rcCalls.push(new Date(c.at));

  const DAY = 24 * 60 * 60 * 1000;
  const rows: Cell[][] = [];
  for (const l of leads) {
    const a = acc.get(l.id) ?? get(l.id);
    if (reachIds) {
      const hit =
        (l.stageId && reachIds.has(l.stageId)) ||
        [...a.enteredIds].some((id) => reachIds!.has(id));
      if (!hit) continue;
    }
    const created = new Date(l.createdAt).getTime();
    const in24h = (list: Date[]) =>
      list.filter((d) => d.getTime() >= created && d.getTime() < created + DAY).length;

    // Calls: the RingCentral log when the lead has one; otherwise the calls
    // the agents logged by hand. Never both — they describe the same dials.
    const calls = a.rcCalls.length ? a.rcCalls : a.loggedCalls;
    let firstCallAt: Date | null = null;
    let firstCallSource: string | null = null;
    if (a.rcCalls.length) {
      firstCallAt = a.rcCalls[0];
      firstCallSource = "ringcentral";
    } else if (a.loggedCalls.length) {
      firstCallAt = a.loggedCalls[0];
      firstCallSource = "logged_call";
    } else if (a.autoAttemptAt) {
      firstCallAt = a.autoAttemptAt;
      firstCallSource = "auto_status";
    }

    rows.push([
      l.id,
      l.source,
      iso(l.createdAt),
      l.targetCity,
      l.targetState,
      iso(firstCallAt),
      firstCallSource,
      iso(a.reached.attempted),
      iso(a.reached.contacted),
      iso(a.reached.interested),
      iso(a.reached.cc),
      iso(a.reached.hired),
      iso(a.reached.lost),
      l.stageId ? (stageById.get(l.stageId)?.name ?? null) : null,
      l.l1,
      l.l3,
      in24h(calls),
      in24h(a.manualSms),
      in24h(a.platformSms),
      calls.length,
      a.manualSms.length,
      a.platformSms.length,
      l.owner,
    ]);
  }

  return { columns: STAGE_HISTORY_COLUMNS, rows, stageMap };
}

export class StageHistoryError extends Error {}

/** RFC 4180 CSV. */
export function toCsv(columns: readonly string[], rows: Cell[][]): string {
  const cell = (v: Cell) => {
    if (v === null || v === undefined) return "";
    const s = String(v);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [columns.join(","), ...rows.map((r) => r.map(cell).join(","))].join("\r\n") + "\r\n";
}

// ── Signed download links ────────────────────────────────────────────────
// The MCP tool hands back a short-lived URL instead of the rows, so a large
// export costs the client a few tokens. The link carries its own parameters
// and an HMAC, and the download route re-checks the user's access.

export interface ExportToken {
  /** Workspace id. */
  w: string;
  /** User id the link was minted for. */
  u: string;
  /** Range as ISO instants. */
  s: string;
  e: string;
  /** reached_stage, if any. */
  r?: string;
  /** Expiry (epoch ms). */
  x: number;
}

const secret = () => {
  const s = process.env.AUTH_SECRET;
  if (!s) throw new Error("AUTH_SECRET is not set");
  return s;
};

const sign = (body: string) =>
  createHmac("sha256", `stage-history-export:${secret()}`).update(body).digest("base64url");

export function signExportToken(t: ExportToken): string {
  const body = Buffer.from(JSON.stringify(t)).toString("base64url");
  return `${body}.${sign(body)}`;
}

/** The token's claims, or null when tampered with or expired. */
export function verifyExportToken(token: string): ExportToken | null {
  const [body, mac] = token.split(".");
  if (!body || !mac) return null;
  const want = Buffer.from(sign(body));
  const got = Buffer.from(mac);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  try {
    const t = JSON.parse(Buffer.from(body, "base64url").toString()) as ExportToken;
    if (typeof t.x !== "number" || Date.now() > t.x) return null;
    return t;
  } catch {
    return null;
  }
}
