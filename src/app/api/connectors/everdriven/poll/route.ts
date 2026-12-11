import { NextRequest, NextResponse } from "next/server";
import { connectionFromRequest, pollConnector } from "@/lib/dispatch/connector";

/**
 * POST /api/connectors/everdriven/poll — the connector's heartbeat, every few
 * seconds. Body (JSON, optional): { state, error, version }. Answers with the
 * fetch to run now, if any: { job: { id, trigger } | null, pollSeconds }.
 */
export async function POST(req: NextRequest) {
  const conn = await connectionFromRequest(req);
  if (!conn) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const body = (await req.json().catch(() => ({}))) as { state?: string; error?: string; version?: string };
  const { job } = await pollConnector(conn, body);
  return NextResponse.json({ job, pollSeconds: 20 });
}
