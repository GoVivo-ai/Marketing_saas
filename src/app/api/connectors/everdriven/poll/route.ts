import { NextRequest, NextResponse } from "next/server";
import { connectionFromRequest, pollConnector } from "@/lib/dispatch/connector";
import { dueDatasets } from "@/lib/dispatch/portal-data";

/**
 * POST /api/connectors/everdriven/poll — the connector's heartbeat, every few
 * seconds. Body (JSON, optional): { state, error, version }. Answers with the
 * fetch to run now, if any: { job: { id, trigger } | null, data: string[], pollSeconds }.
 * `data` lists the portal datasets to read when there's no download to do
 * (connectors before v2.1 ignore it).
 */
export async function POST(req: NextRequest) {
  const conn = await connectionFromRequest(req);
  if (!conn) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const body = (await req.json().catch(() => ({}))) as { state?: string; error?: string; version?: string };
  const { job } = await pollConnector(conn, body);
  // Re-read: the poll just updated the reported state (a sign-in may be needed).
  const fresh = job ? null : await connectionFromRequest(req);
  const data = fresh ? await dueDatasets(fresh) : [];
  return NextResponse.json({ job, data, pollSeconds: 20 });
}
