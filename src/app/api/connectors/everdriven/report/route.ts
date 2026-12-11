import { NextRequest, NextResponse } from "next/server";
import { connectionFromRequest, reportFailure } from "@/lib/dispatch/connector";

/**
 * POST /api/connectors/everdriven/report — the connector couldn't fetch.
 * Body (JSON): { syncId?, state: login_required | portal_changed | error, error }.
 */
export async function POST(req: NextRequest) {
  const conn = await connectionFromRequest(req);
  if (!conn) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const body = (await req.json().catch(() => ({}))) as { syncId?: string; state?: string; error?: string };
  await reportFailure(conn, body.syncId || null, body.state ?? "error", String(body.error ?? ""));
  return NextResponse.json({ ok: true });
}
