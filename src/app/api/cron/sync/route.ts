import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db, schema, isDatabaseConfigured } from "@/lib/db";
import { cronAuthorized } from "@/lib/cron-auth";
import { closeStaleSyncRuns, runConnectionSync } from "@/lib/sync-runs";

export const maxDuration = 300;

/**
 * Leads are idempotent, so a week covers a few missed nights without
 * re-upserting a month of rows; campaigns and metrics keep 30 days because
 * Meta restates recent spend.
 */
const LEAD_DAYS = 7;

/**
 * Nightly ad-platform sync: campaigns, daily metrics and leads for every
 * active connection. The connections run in parallel so one slow account
 * can't starve the others of the 300 s budget. Everything that used to run
 * after it (AlexYah hiring portal, AI scoring, RingCentral call logs) has its
 * own cron so it gets its own budget too — see vercel.json.
 *
 *   curl /api/cron/sync -H "Authorization: Bearer $CRON_SECRET"
 */
export async function GET(req: NextRequest) {
  if (!cronAuthorized(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!isDatabaseConfigured()) {
    return NextResponse.json({ error: "Database not configured" }, { status: 503 });
  }

  const staleClosed = await closeStaleSyncRuns();
  const activeConnections = await db()
    .select({ id: schema.connections.id })
    .from(schema.connections)
    .where(eq(schema.connections.status, "active"));

  const results = await Promise.all(
    activeConnections.map((conn) =>
      runConnectionSync(conn.id, { days: 30, leadDays: LEAD_DAYS }),
    ),
  );

  return NextResponse.json({ synced: results.length, staleClosed, results });
}

export const POST = GET;
