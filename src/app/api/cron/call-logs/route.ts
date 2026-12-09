import { NextRequest, NextResponse } from "next/server";
import { cronAuthorized } from "@/lib/cron-auth";
import { syncAllCallLogs } from "@/lib/call-log-sync";

export const maxDuration = 300;

/**
 * Mirrors the RingCentral call log for every connected user so agent talk
 * time on the Agent Activity report stays a day fresh at most.
 *
 *   curl /api/cron/call-logs -H "Authorization: Bearer $CRON_SECRET"
 */
export async function GET(req: NextRequest) {
  if (!cronAuthorized(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    return NextResponse.json({ callLog: await syncAllCallLogs() });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[cron/call-logs] failed:", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export const POST = GET;
