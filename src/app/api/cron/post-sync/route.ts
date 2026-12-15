import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db, schema, isDatabaseConfigured } from "@/lib/db";
import { cronAuthorized } from "@/lib/cron-auth";
import { syncAlexYahApplications } from "@/lib/alexyah-sync";
import { scorePendingLeads } from "@/lib/ai/lead-scoring";
import { autoLinkDrivers, workspacesWithRoster } from "@/lib/dispatch/lead-link";

export const maxDuration = 300;

/**
 * Runs after the nightly ad sync (see vercel.json): pulls AlexYah's hiring
 * portal applications, then drains pending AI scores for every workspace with
 * an active connection, so the night's new leads and applications get scored.
 *
 *   curl /api/cron/post-sync -H "Authorization: Bearer $CRON_SECRET"
 */
export async function GET(req: NextRequest) {
  if (!cronAuthorized(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!isDatabaseConfigured()) {
    return NextResponse.json({ error: "Database not configured" }, { status: 503 });
  }

  // AlexYah's hiring portal has no webhook, so new driver applications reach
  // the pipeline here. Runs before scoring so they get scored tonight too.
  let alexyah: unknown = null;
  try {
    alexyah = await syncAlexYahApplications("alexyah");
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[cron/post-sync] AlexYah sync failed:", message);
    alexyah = { error: message };
  }

  // Dispatch: link roster drivers to the lead they came from (phone/email),
  // now that the night's leads are in. Cheap; only fills empty links.
  const leadLinks: Record<string, unknown> = {};
  try {
    for (const wsId of await workspacesWithRoster()) {
      try {
        const { links: _l, ...r } = await autoLinkDrivers(wsId);
        void _l;
        leadLinks[wsId] = r;
      } catch (err) {
        leadLinks[wsId] = { error: err instanceof Error ? err.message : String(err) };
      }
    }
  } catch (err) {
    console.error("[cron/post-sync] lead link failed:", err instanceof Error ? err.message : err);
  }

  // Drain pending AI scores so no lead stays unscored (also retries failures).
  const connections = await db()
    .select({ workspaceId: schema.connections.workspaceId })
    .from(schema.connections)
    .where(eq(schema.connections.status, "active"));
  const workspaceIds = [...new Set(connections.map((c) => c.workspaceId))];
  const scored: Record<
    string,
    { scored: number; remaining: number } | { error: string }
  > = {};
  for (const wsId of workspaceIds) {
    try {
      scored[wsId] = await scorePendingLeads(wsId, 100);
    } catch (err) {
      // Non-fatal, but named in the logs and the response — a dead API key or
      // empty credit balance must not hide as "scored: 0".
      const message = err instanceof Error ? err.message : String(err);
      console.error(`[cron/post-sync] scoring failed for workspace ${wsId}:`, message);
      scored[wsId] = { error: message };
    }
  }

  return NextResponse.json({ alexyah, leadLinks, scored });
}

export const POST = GET;
